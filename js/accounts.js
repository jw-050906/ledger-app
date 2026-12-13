// 帳戶（錢實際從哪裡扣、存在哪裡）與支付工具（用哪個 App 付，例如 LINE Pay、街口）
//
// 一筆支出可以同時有：accountId（付款帳戶）＋ channelId（支付工具，可省略）。
// 例如用 LINE Pay 綁中信卡買咖啡：accountId = 中信卡、channelId = LINE Pay。
// 轉帳（type: 'transfer'）：accountId 轉出 → toAccountId 轉入，例如繳卡費、儲值、提款。
// 沒有 accountId 的舊紀錄就是「未指定」，不計入任何帳戶。
import { db } from './db.js';
import { esc, roundMoney } from './util.js';

export const KINDS = {
  cash: { label: '現金', short: '現金', icon: '💵', order: 1 },
  bank: { label: '銀行', short: '銀行', icon: '🏦', order: 2 },
  card: { label: '信用卡', short: '信用卡', icon: '💳', order: 3 },
  wallet: { label: '電子錢包餘額', short: '電子錢包', icon: '👛', order: 4 },
};
export const KIND_IDS = Object.keys(KINDS);

export const DEFAULT_ACCOUNTS = [{ id: 'cash', name: '現金', kind: 'cash', icon: '💵', opening: 0, order: 1 }];
// 新增支付工具時可以直接點的常見名稱
export const COMMON_CHANNELS = ['LINE Pay', '街口支付', 'Apple Pay', 'Google Pay', '全支付', '悠遊付', 'icash Pay', 'Pi 錢包'];

const byOrder = (a, b) => (KINDS[a.kind]?.order ?? 9) - (KINDS[b.kind]?.order ?? 9) || (a.order ?? 0) - (b.order ?? 0);

let accCache = null, chCache = null;
// 預設只回傳使用中的；all: true 連停用的一起（顯示舊紀錄、帳戶頁用）
export async function getAccounts({ all = false } = {}) {
  if (!accCache) {
    let list = await db.all('accounts');
    if (!list.length) {
      for (const a of DEFAULT_ACCOUNTS) await db.put('accounts', a, { silent: true });
      list = DEFAULT_ACCOUNTS.map(a => ({ ...a }));
    }
    accCache = list.sort(byOrder);
  }
  return all ? accCache : accCache.filter(a => !a.archived);
}
export async function getChannels({ all = false } = {}) {
  if (!chCache) chCache = (await db.all('channels')).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return all ? chCache : chCache.filter(c => !c.archived);
}
export function invalidateAccounts() { accCache = null; chCache = null; }

export async function accMap() { return Object.fromEntries((await getAccounts({ all: true })).map(a => [a.id, a])); }
export async function chMap() { return Object.fromEntries((await getChannels({ all: true })).map(c => [c.id, c])); }

export const newId = prefix => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

// 各帳戶目前的金額（純函式，方便測試）。回傳 { balances: { id: 金額 }, unassigned: 沒指定帳戶的支出／收入筆數,
//   orphan: 指到找不到的帳戶的筆數（不計入金額，但要讓使用者知道） }
// 金額 ＝ 期初 ＋ 收入 − 支出 − 轉出 ＋ 轉入。信用卡是負數，代表欠款。
// 找不到的帳戶（例如資料不完整）不計入，也不會讓計算出錯。
export function accountBalances(accounts, txs) {
  const bal = {};
  for (const a of accounts) bal[a.id] = Number(a.opening) || 0;
  const add = (id, v) => { if (id && Object.hasOwn(bal, id)) bal[id] += v; };
  let unassigned = 0, orphan = 0;
  const known = id => id && Object.hasOwn(bal, id);
  for (const t of txs) {
    const amt = Number(t.amount) || 0;
    if (t.type === 'transfer') {
      if (!known(t.accountId) || !known(t.toAccountId)) orphan++;
      add(t.accountId, -amt); add(t.toAccountId, amt);
      continue;
    }
    if (!t.accountId) { unassigned++; continue; }
    if (!known(t.accountId)) orphan++;
    add(t.accountId, t.type === 'income' ? amt : -amt);
  }
  for (const k in bal) bal[k] = roundMoney(bal[k]);
  return { balances: bal, unassigned, orphan };
}

// 信用卡顯示「欠款」（正數），其他帳戶顯示金額
export const isCard = a => a?.kind === 'card';

// 帳戶的圖示（彩色圓底，和分類圖示同樣的外觀）
export function accIcon(a, cls = '') {
  return `<span class="ci acc-${esc(a?.kind || 'none')} ${cls}">${esc(a?.icon || KINDS[a?.kind]?.icon || '❔')}</span>`;
}

// 一筆紀錄的付款說明：「LINE Pay → 中信卡」「中信卡」「台新 → 中信卡」（轉帳）或 ''（未指定）
export function payLabel(t, accs, chs) {
  const an = id => accs[id]?.name || '已刪除的帳戶';
  if (t.type === 'transfer') return `${t.accountId ? an(t.accountId) : '?'} → ${t.toAccountId ? an(t.toAccountId) : '?'}`;
  if (!t.accountId) return '';
  const ch = t.channelId && chs[t.channelId];
  return ch ? `${ch.name} → ${an(t.accountId)}` : an(t.accountId);
}

// ---- 記住上次用的付款方式（依類型分開記：支出、收入、轉帳） ----
export async function lastPay(type) {
  const all = await db.getSetting('lastPay', {});
  const p = { ...(all?.[type] || {}) };
  const accs = await getAccounts();
  const ok = id => accs.some(a => a.id === id);
  const chs = await getChannels();
  if (p.channelId && !chs.some(c => c.id === p.channelId)) delete p.channelId;
  if (!ok(p.accountId)) {
    delete p.accountId;
    // 第一次記帳（或上次的帳戶已停用）：支出預設現金（沒有就第一個帳戶），收入與轉帳讓使用者自己選
    if (type === 'expense') p.accountId = accs.find(a => a.kind === 'cash')?.id || accs[0]?.id;
  }
  if (p.toAccountId && (!ok(p.toAccountId) || p.toAccountId === p.accountId)) delete p.toAccountId;
  return p;
}

// 存檔後呼叫：記住這次的付款方式；用支付工具但改了帳戶時，把這個工具綁定的帳戶改成這次的
export async function rememberPay(tx) {
  if (!['expense', 'income', 'transfer'].includes(tx.type)) return;
  const all = { ...(await db.getSetting('lastPay', {})) };
  all[tx.type] = tx.type === 'transfer' ? { accountId: tx.accountId, toAccountId: tx.toAccountId }
    : { accountId: tx.accountId, channelId: tx.channelId };
  await db.setSetting('lastPay', all);
  if (tx.channelId && tx.accountId) {
    const ch = await db.get('channels', tx.channelId);
    if (ch && ch.accountId !== tx.accountId) {
      await db.put('channels', { ...ch, accountId: tx.accountId });
      invalidateAccounts();
    }
  }
}

// 有沒有任何資料用到這個帳戶（用到就不能刪，只能停用）
export async function accountInUse(id) {
  const txs = await db.all('transactions');
  if (txs.some(t => t.accountId === id || t.toAccountId === id)) return true;
  for (const s of ['recurring', 'quick', 'channels']) if ((await db.all(s)).some(r => r.accountId === id)) return true;
  return false;
}
export async function channelInUse(id) {
  for (const s of ['transactions', 'recurring', 'quick']) if ((await db.all(s)).some(r => r.channelId === id)) return true;
  return false;
}

// 支出的備註或店家看起來像「繳卡費」：刷卡時已經記過支出，繳卡費再記一次支出會重複計算
export const looksLikeCardPayment = t => t.type === 'expense' && /卡費|繳卡|信用卡款/.test(`${t.note || ''} ${t.store || ''}`);
export const CARD_PAYMENT_HINT = '這筆看起來是繳信用卡費。刷卡時已經記過支出，再記成支出會重複計算，建議改用「轉帳」（從銀行轉到信用卡）。\n\n仍要記成支出嗎？';

// 統一整理一筆紀錄的付款欄位：轉帳不留分類、支付工具、發票號碼與品項；收入不留支付工具；空值刪掉
export function normalizePay(rec) {
  const r = { ...rec };
  if (r.type === 'transfer') { delete r.categoryId; delete r.channelId; delete r.invoiceNo; r.items = []; }
  else { delete r.toAccountId; if (r.type === 'income') delete r.channelId; }
  for (const k of ['accountId', 'channelId', 'toAccountId']) if (!r[k]) delete r[k];
  return r;
}
