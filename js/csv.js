// CSV 匯出與匯入（純函式，不碰畫面與資料庫，方便測試）
//
// 格式：
//   第 1 版（舊）：日期,類型,分類,金額,店家,備註,發票號碼,品項,來源
//                 品項寫成「名稱x數量@單價」並以「; 」串接（品名有「; 」時無法完整還原）
//   第 2 版（新）：第 1 版的 9 欄＋最後一欄「分類代碼」
//                 品項改成 JSON（[{"name":…,"qty":…,"price":…}]），任何品名都能完整還原
// 匯入時依標題列判斷是哪一版；兩版都能匯入，標題列對不上就整份拒絕。
import { txRecord } from './db.js';
import { isValidYmd } from './util.js';
import { invoicePeriod } from './invoice-qr.js';

export const HEADER_V1 = ['日期', '類型', '分類', '金額', '店家', '備註', '發票號碼', '品項', '來源'];
export const HEADER_V2 = [...HEADER_V1, '分類代碼'];

// ---- 讀檔：先試 UTF-8，不合法就用 Big5（Windows 繁中版 Excel 另存 CSV 的預設編碼） ----
export function decodeCsvBytes(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(u8); }
  catch { text = new TextDecoder('big5').decode(u8); }
  return text.replace(/^﻿/, '');
}

export function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

// 標題列 → 1、2，或 null（不是記帳本匯出的格式）。Excel 可能在後面多存幾個空欄，先去掉
export function detectFormat(header) {
  const h = (header || []).map(c => String(c).replace(/^﻿/, '').trim());
  while (h.length && !h[h.length - 1]) h.pop();
  const same = ref => h.length === ref.length && ref.every((c, i) => h[i] === c);
  return same(HEADER_V2) ? 2 : same(HEADER_V1) ? 1 : null;
}

// ---- 匯出 ----
// 文字欄位若以 = + - @ 或 Tab/換行開頭，Excel 會當成公式執行，所以前面加 ' 讓它保持文字（數字欄位不受影響）；
// 原本就以 ' 開頭的也加，匯入時才能分辨並完整還原
function cell(v) {
  let s = String(v ?? '');
  if (typeof v !== 'number' && /^[=+\-@\t\r']/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}
const unquote = s => (s || '').replace(/^'(?=[=+\-@\t\r'])/, '');

// cats：{ id: 分類 }。回傳含 BOM 的 CSV 字串（第 2 版格式）
export function buildCsv(txs, cats) {
  const rows = [HEADER_V2];
  for (const t of [...txs].sort((a, b) => a.date.localeCompare(b.date))) {
    const items = (t.items || []).map(i => ({ name: i.name, qty: i.qty, price: i.price }));
    rows.push([t.date, t.type === 'expense' ? '支出' : '收入', cats[t.categoryId]?.name || t.categoryId || '',
      t.amount, t.store, t.note, t.invoiceNo, items.length ? JSON.stringify(items) : '', t.source, t.categoryId || '']);
  }
  return '﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n');
}

// ---- 匯入 ----
const isItem = i => i && typeof i === 'object' && typeof i.name === 'string' && Number.isFinite(i.qty) && Number.isFinite(i.price);

// 第 1 版的品項：「名稱x數量@單價」以「; 」串接；讀不出來的品項略過（回傳 lost 筆數）
function parseItemsV1(s) {
  let lost = 0;
  const items = (s || '').split('; ').filter(Boolean).map(p => {
    const m = p.match(/^(.*)x(-?[\d.]+)@(-?[\d.]+)$/);
    const it = m && { name: m[1], qty: Number(m[2]), price: Number(m[3]) };
    if (!it || !isItem(it)) { lost++; return null; }
    return it;
  }).filter(Boolean);
  return { items, lost };
}

// 第 2 版的品項：JSON；格式不對回傳 null（整列算格式錯誤，不默默丟掉）
function parseItemsV2(s) {
  if (!s || !s.trim()) return [];
  try {
    const v = JSON.parse(s);
    if (Array.isArray(v) && v.every(isItem)) return v.map(i => ({ name: i.name, qty: i.qty, price: i.price }));
  } catch {}
  return null;
}

// 重複判斷用的 key：有發票號碼看「號碼＋同一期」（號碼在不同期可能重複出現），
// 沒有就看日期、類型、金額、分類、店家、備註
export const dupKey = t => t.invoiceNo ? `inv|${t.invoiceNo}|${invoicePeriod(t.date) || t.date}`
  : ['sig', t.date, t.type, Number(t.amount), t.categoryId || '', t.store || '', t.note || ''].join('|');

// text：已解碼的 CSV 文字；cats：分類陣列；existing：資料庫現有的紀錄。
// 回傳 { toAdd, badRows: [{ line, reason }], dupCount, itemLostRows: [行號], format }。
// 標題列對不上就丟出錯誤（整份不匯入）。
export function planCsvImport(text, cats, existing) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const format = detectFormat(rows[0]);
  if (!format) throw new Error(`第一列不是記帳本匯出的標題（應為「${HEADER_V2.join(',')}」或舊版的前 9 欄）`);

  const byName = {};
  for (const c of cats) byName[c.name + '|' + c.type] ??= c.id; // 同名時用排序在前的
  const byId = Object.fromEntries(cats.map(c => [c.id, c]));
  // 去重用「出現次數」比較：資料庫已有 2 筆相同的，檔案裡第 3 筆才匯入。
  // 這樣同一個檔案匯兩次會全部略過，但同一天合法的兩筆相同紀錄（例如兩次早餐）都會保留
  const have = new Map();
  for (const t of existing) have.set(dupKey(t), (have.get(dupKey(t)) || 0) + 1);
  const inFile = new Map();
  const toAdd = [], badRows = [], itemLostRows = [];
  let dupCount = 0;

  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    if (!r.some(c => c && c.trim())) return; // 空白列
    const bad = reason => badRows.push({ line, reason });
    const [dateR, typeL, catR, amountStr, storeR, noteR, invR, itemsR, sourceR, catIdR] = r.map(unquote);
    // Excel 另存時常把日期改成 2026/1/5，統一成 2026-01-05
    const dm = String(dateR || '').trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    const date = dm ? `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}` : '';
    if (!isValidYmd(date)) return bad('日期錯誤');
    const typeT = (typeL || '').trim();
    const type = typeT === '支出' ? 'expense' : typeT === '收入' ? 'income' : null;
    if (!type) return bad('類型不是「支出」或「收入」');
    const amount = Number(String(amountStr || '').replace(/[,\s$＄]/g, ''));
    if (!Number.isFinite(amount) || !(amount > 0)) return bad('金額錯誤');

    let items;
    if (format === 2) {
      items = parseItemsV2(itemsR);
      if (!items) return bad('品項格式錯誤');
    } else {
      const p = parseItemsV1(itemsR);
      items = p.items;
      if (p.lost) itemLostRows.push(line);
    }
    // 分類：新版優先用分類代碼（分類改名、同名都不會對錯），其次用名稱，都找不到就放「其他」
    const cid = (catIdR || '').trim();
    const categoryId = (cid && byId[cid]?.type === type ? cid : null)
      || byName[(catR || '').trim() + '|' + type] || (type === 'income' ? 'income-other' : 'other');

    const tx = txRecord({ date, type, amount, categoryId, store: storeR || '', note: noteR || '',
      invoiceNo: (invR || '').trim() || undefined, items, source: (sourceR || '').trim() || 'manual' });
    const k = dupKey(tx), nth = (inFile.get(k) || 0) + 1;
    inFile.set(k, nth);
    if (nth <= (have.get(k) || 0)) { dupCount++; return; }
    toAdd.push(tx);
  });
  return { toAdd, badRows, dupCount, itemLostRows, format };
}
