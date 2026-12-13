// 從完整備份還原：檢查備份檔、規劃要寫入哪些資料表（純函式，不碰畫面，方便測試）
import { isValidYmd, money } from './util.js';
import { db } from './db.js';
import { base64ToBlob } from './photos.js';
import { BACKUP_STORES } from './backup.js';
import { KIND_IDS } from './accounts.js';
import { runFifo, oversellText, isStockId } from './invest-calc.js';

// 備份檔會帶的資料表（不含照片，照片另外處理）：和完整備份用同一份清單
const RESTORE_STORES = BACKUP_STORES;
export const STORE_NAMES = { transactions: '紀錄', categories: '分類', budgets: '預算', rules: '分類習慣', recurring: '固定收支', quick: '常用項目',
  accounts: '帳戶', channels: '支付工具', investTrades: '投資交易', securities: '股票資料', photos: '照片' };

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string';
const isId = v => v === undefined || (Number.isInteger(v) && v > 0);
const isType = v => v === 'expense' || v === 'income';
// 付款欄位（accountId、channelId、toAccountId）可以沒有；有的話要是文字
const payProblem = r => ['accountId', 'channelId', 'toAccountId'].some(k => r[k] != null && !isStr(r[k])) ? '帳戶格式錯誤' : '';
// 轉帳要有轉出、轉入兩個不同的帳戶
const transferProblem = r => r.type !== 'transfer' ? ''
  : !(r.accountId && r.toAccountId) ? '轉帳缺少轉出或轉入帳戶' : r.accountId === r.toAccountId ? '轉帳的轉出和轉入是同一個帳戶' : '';
const isItem = i => isObj(i) && Number.isFinite(i.qty ?? 0) && Number.isFinite(i.price ?? 0);

// 日期：格式要對，也要是真的存在的日子
const dateProblem = (v, label = '日期') =>
  !isStr(v) || !/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${label}格式錯誤` : !isValidYmd(v) ? `${label}不存在` : '';
// 金額：要是數字而且大於 0
const amountProblem = v => !Number.isFinite(v) ? '金額不是數字' : !(v > 0) ? '金額必須大於 0' : '';

// 每個資料表的檢查：回傳第一個找到的問題（中文），沒問題回傳空字串
const CHECKS = {
  transactions: r => !isId(r.id) ? '編號不正確'
    : dateProblem(r.date) || amountProblem(r.amount)
    || (!isType(r.type) && r.type !== 'transfer' ? '類型不是支出、收入或轉帳' : '')
    || payProblem(r) || transferProblem(r)
    || (r.categoryId != null && !isStr(r.categoryId) ? '分類格式錯誤' : '')
    || (r.items !== undefined && !(Array.isArray(r.items) && r.items.every(isItem)) ? '品項格式錯誤' : '')
    || (r.invoiceNo !== undefined && !isStr(r.invoiceNo) ? '發票號碼格式錯誤' : '')
    || (r.photoCount !== undefined && !(Number.isInteger(r.photoCount) && r.photoCount >= 0) ? '照片數格式錯誤' : ''),
  categories: r => !(isStr(r.id) && r.id) ? '代碼不正確' : !isStr(r.name) ? '名稱格式錯誤' : !isStr(r.icon) ? '圖示格式錯誤'
    : !isType(r.type) ? '類型不是支出或收入' : '',
  budgets: r => !(isStr(r.key) && r.key) ? '代碼不正確' : !(Number.isFinite(r.amount) && r.amount >= 0) ? '金額格式錯誤' : '',
  rules: r => !(isStr(r.key) && r.key) ? '代碼不正確' : !isStr(r.categoryId) ? '分類格式錯誤' : '',
  recurring: r => !isId(r.id) ? '編號不正確'
    : (!isType(r.type) ? '類型不是支出或收入' : '')
    || (!['monthly', 'weekly', 'yearly'].includes(r.freq) ? '頻率格式錯誤' : '')
    || amountProblem(r.amount)
    || (!isStr(r.categoryId) ? '分類格式錯誤' : '')
    || dateProblem(r.startDate, '開始日期')
    || (r.lastRun != null ? dateProblem(r.lastRun, '上次入帳日期') : '')
    || payProblem(r),
  quick: r => !isId(r.id) ? '編號不正確' : !isType(r.type) ? '類型不是支出或收入' : !isStr(r.label) ? '名稱格式錯誤'
    : amountProblem(r.amount) || (!isStr(r.categoryId) ? '分類格式錯誤' : '') || payProblem(r),
  accounts: r => !(isStr(r.id) && r.id) ? '代碼不正確' : !(isStr(r.name) && r.name) ? '名稱格式錯誤'
    : !KIND_IDS.includes(r.kind) ? '帳戶種類不正確'
    : r.opening !== undefined && !Number.isFinite(r.opening) ? '期初金額不是數字' : '',
  channels: r => !(isStr(r.id) && r.id) ? '代碼不正確' : !(isStr(r.name) && r.name) ? '名稱格式錯誤'
    : r.accountId != null && !isStr(r.accountId) ? '綁定帳戶格式錯誤' : '',
  investTrades: r => !(Number.isInteger(r.id) && r.id > 0) ? '編號不正確'
    : dateProblem(r.date)
    || (!(isStr(r.stockId) && isStockId(r.stockId)) ? '股票代號格式錯誤' : '')
    || (r.side !== 'buy' && r.side !== 'sell' ? '不是買進或賣出' : '')
    || (!(Number.isInteger(r.shares) && r.shares > 0) ? '股數必須是正整數' : '')
    || (!(Number.isFinite(r.price) && r.price > 0) ? '成交價必須大於 0' : '')
    || (!(Number.isFinite(r.fee) && r.fee >= 0) ? '手續費格式錯誤' : '')
    || (!(Number.isFinite(r.tax) && r.tax >= 0) ? '證交稅格式錯誤' : ''),
  securities: r => !(isStr(r.stockId) && isStockId(r.stockId)) ? '股票代號格式錯誤' : r.kind !== 'stock' && r.kind !== 'etf' ? '類別不正確'
    : r.name !== undefined && !isStr(r.name) ? '名稱格式錯誤'
    : r.splits !== undefined && !(Array.isArray(r.splits) && r.splits.every(x => isObj(x) && isStr(x.date) && isStr(x.type))) ? '分割資料格式錯誤' : '',
  photos: r => !isId(r.id) ? '編號不正確' : !Number.isInteger(r.txId) ? '對應的紀錄編號不正確' : !isStr(r.data) ? '沒有影像資料' : '',
};

// 錯誤訊息裡用來認出是哪一筆的說明（日期、金額、名稱）
function hintOf(r) {
  const parts = [];
  if (isStr(r.date)) parts.push(r.date);
  if (isStr(r.stockId)) parts.push(r.stockId);
  if (Number.isFinite(r.amount)) parts.push(money(r.amount));
  const name = [r.name, r.label, r.store, r.note].find(v => isStr(v) && v);
  if (name) parts.push(name.length > 12 ? name.slice(0, 12) + '…' : name);
  return parts.join(' ');
}

const MAX_LISTED = 5;

// 備份檔有帳戶表時，紀錄、固定收支、常用項目、支付工具指到的帳戶都要在裡面（支付工具同理），
// 否則還原後那些金額會默默不計入任何帳戶。舊備份沒有帳戶表就不檢查（還原後保留手機上的帳戶）
function refProblems(data, problems) {
  const ids = list => Array.isArray(list) ? new Set(list.map(x => x.id)) : null;
  const accIds = ids(data.accounts), chIds = ids(data.channels);
  const missing = (set, id) => set && id != null && !set.has(id);
  const scan = (s, fields) => (data[s] || []).forEach((r, i) => {
    const bad = fields.filter(([k, set]) => missing(set, r[k]));
    if (bad.length) problems.push(`第 ${i + 1} 筆${STORE_NAMES[s]}${hintOf(r) ? `（${hintOf(r)}）` : ''}：${bad.map(([, , label]) => label).join('、')}在備份檔裡找不到`);
  });
  const accF = [['accountId', accIds, '帳戶'], ['toAccountId', accIds, '轉入帳戶'], ['channelId', chIds, '支付工具']];
  for (const s of ['transactions', 'recurring', 'quick']) scan(s, accF);
  scan('channels', [['accountId', accIds, '綁定的帳戶']]);
}

// 檢查整份備份。找到任何問題就丟出錯誤，訊息列出問題總數與前幾筆（第幾筆、日期金額、原因）。
// 這一步不會動到任何資料。
export function validateBackup(data) {
  if (!isObj(data)) throw new Error('檔案內容不是備份格式');
  if (!Array.isArray(data.transactions)) throw new Error('備份檔裡沒有「紀錄」');
  const problems = [];
  for (const [s, check] of Object.entries(CHECKS)) {
    const list = data[s];
    if (list === undefined) continue;
    if (!Array.isArray(list)) { problems.push(`「${STORE_NAMES[s]}」整個格式不正確`); continue; }
    list.forEach((r, i) => {
      const why = isObj(r) ? check(r) : '不是正確的資料格式';
      if (!why) return;
      const hint = isObj(r) ? hintOf(r) : '';
      problems.push(`第 ${i + 1} 筆${STORE_NAMES[s]}${hint ? `（${hint}）` : ''}：${why}`);
    });
  }
  if (!problems.length) refProblems(data, problems);
  // 投資交易要能依先進先出排得通：不能有賣出超過當時持股的紀錄
  if (!problems.length && Array.isArray(data.investTrades)) {
    const seen = new Set();
    data.investTrades.forEach((r, i) => { if (seen.has(r.id)) problems.push(`第 ${i + 1} 筆投資交易：編號重複`); seen.add(r.id); });
  }
  if (!problems.length && Array.isArray(data.investTrades)) {
    const { error } = runFifo(data.investTrades);
    if (error) problems.push(`投資交易有超賣：${oversellText(error)}`);
  }
  if (!problems.length) return;
  const more = problems.length > MAX_LISTED ? `\n…其餘 ${problems.length - MAX_LISTED} 筆略` : '';
  throw new Error(`共 ${problems.length} 筆資料有問題：\n${problems.slice(0, MAX_LISTED).join('\n')}${more}`);
}

// 規劃還原內容（先呼叫 validateBackup）。照片先轉成 Blob，壞掉的照片在這裡就報錯，還沒動到資料。
// 回傳：
//   stores：備份檔裡有、要整個取代的資料表（含 'photos'，如果檔案有照片）
//   missing：備份檔裡沒有、會保留手機現有資料的資料表
//   photos：轉好的照片紀錄
//   orphanPhotos：照片對應的紀錄編號在備份檔裡找不到的張數
export function planRestore(data) {
  validateBackup(data);
  const stores = RESTORE_STORES.filter(s => Array.isArray(data[s]));
  const missing = RESTORE_STORES.filter(s => !Array.isArray(data[s]));
  let photos = null;
  if (Array.isArray(data.photos)) {
    photos = data.photos.map((p, i) => {
      const { data: b64, type, ...rest } = p;
      try { return { ...rest, blob: base64ToBlob(b64, type) }; } catch { throw new Error(`第 ${i + 1} 張照片內容損壞`); }
    });
    stores.push('photos');
  } else missing.push('photos');
  const txIds = new Set(data.transactions.map(t => t.id).filter(id => id !== undefined));
  const orphanPhotos = photos ? photos.filter(p => !txIds.has(p.txId)).length : 0;
  return { stores, missing, photos, orphanPhotos };
}

// 依照片清單算出每筆紀錄的照片數（沒有影像資料的壞照片不算）
export function countPhotos(photoList) {
  const n = new Map();
  for (const p of photoList) if (p.blob) n.set(p.txId, (n.get(p.txId) || 0) + 1);
  return n;
}

// 寫入還原內容。清空與寫入在同一個 transaction：任何一筆寫不進去就全部取消，原本的資料保持不變。
// 只清空備份檔裡有的資料表；沒有的保留手機上現有的資料。
// 照片都寫好後，依資料庫裡實際的照片重算每筆紀錄的照片數再寫入紀錄。
export function applyRestore(data, plan) {
  return db.transact([...new Set([...plan.stores, 'photos'])], t => {
    for (const s of plan.stores) t.objectStore(s).clear();
    for (const s of plan.stores) if (s !== 'transactions' && s !== 'photos') for (const rec of data[s]) t.objectStore(s).put(rec);
    const photos = t.objectStore('photos');
    for (const p of plan.photos || []) photos.put(p);
    photos.getAll().onsuccess = ev => {
      const counts = countPhotos(ev.target.result);
      const txs = t.objectStore('transactions');
      for (const tx of data.transactions) txs.put({ ...tx, photoCount: counts.get(tx.id) || 0 });
    };
  });
}
