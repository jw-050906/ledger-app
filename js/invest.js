// 投資資料層：買賣紀錄的存取（含超賣檢查）、收盤價快取與補抓
import { db } from './db.js';
import { ymd, addDays, parseYmd, roundMoney } from './util.js';
import { DEFAULT_FEES, runFifo, oversellText, guessKind, holdingOf } from './invest-calc.js';
import { fetchPrices, fetchInfo, fetchSplits, FinMindError } from './finmind.js';

export async function getFeeConfig() {
  const [feeRate, feeDiscount, minFee] = await Promise.all([
    db.getSetting('feeRate', DEFAULT_FEES.feeRate), db.getSetting('feeDiscount', DEFAULT_FEES.feeDiscount), db.getSetting('minFee', DEFAULT_FEES.minFee),
  ]);
  return { feeRate, feeDiscount, minFee };
}

// 整理成要存的紀錄格式
export function tradeRecord(t) {
  const rec = {
    date: t.date, stockId: t.stockId, side: t.side, shares: t.shares, price: t.price,
    fee: roundMoney(t.fee), tax: roundMoney(t.tax), note: String(t.note || '').trim(), createdAt: t.createdAt || Date.now(),
  };
  if (t.id) rec.id = t.id;
  return rec;
}

// 在同一個 transaction 裡讀出全部紀錄、套用變更、檢查有沒有超賣，沒問題才寫入。
// change(list) 回傳變更後的清單；只檢查這次碰到的代號（ids），其他股票的舊問題不會擋住這次的寫入。
// 超賣就整筆取消並丟出說明。
function writeChecked(ids, change, write, prefix = '') {
  let problem = '';
  return db.transact(['investTrades'], (t, out) => {
    const s = t.objectStore('investTrades');
    s.getAll().onsuccess = e => {
      const list = e.target.result;
      const touched = new Set([...ids, ...ids.flatMap(id => list.filter(x => x.id === id).map(x => x.stockId))].filter(v => typeof v === 'string'));
      const { error } = runFifo(change(list).filter(x => touched.has(x.stockId)));
      if (error) { problem = prefix + oversellText(error); t.abort(); return; }
      write(s, out);
    };
  }).catch(err => { throw problem ? new Error(problem) : err; });
}

export async function saveTrade(input) {
  const rec = tradeRecord(input);
  const out = await writeChecked(
    [rec.stockId, rec.id],
    list => [...list.filter(x => x.id !== rec.id), rec],
    (s, o) => { s.put(rec).onsuccess = e => { o.id = e.target.result; }; },
  );
  return out.id;
}

export function deleteTrade(id) {
  return writeChecked([id], list => list.filter(x => x.id !== id), s => s.delete(id), '刪掉這筆後，');
}

// 股票基本資料：沒有就先用猜的類別建一筆（名稱之後補抓）
// silent：App 自己補抓的資料，不算使用者的變動（不觸發備份提醒）
export async function ensureSecurity(stockId, info, { silent = false } = {}) {
  const cur = await db.get('securities', stockId);
  const rec = { stockId, name: '', kind: guessKind(stockId), ...cur };
  if (info) { rec.name = info.name || rec.name; rec.kind = info.kind; rec.infoOk = true; }
  if (!cur || info) await db.put('securities', rec, { silent });
  return rec;
}

// 依日期由舊到新的收盤價
export const pricesOf = stockId => db.range('prices', [stockId, ''], [stockId, '￿']);

// 限制同時進行的請求數
async function pool(items, limit, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

const REFRESH_GAP = 10 * 60 * 1000; // 10 分鐘內抓過就不重抓（force 除外）

// 補抓收盤價（打開投資頁時呼叫）。任何錯誤都不會清掉已快取的價格。
// 回傳 { error（FinMindError 的 kind，沒有就是 ''）, tokenRejected, notFound: Set(代號), failed: Set(代號), changed }
export async function refreshPrices({ force = false, today = ymd() } = {}) {
  const trades = await db.all('investTrades');
  const { stocks } = runFifo(trades);
  const firstDate = new Map();
  for (const t of trades) if (!firstDate.has(t.stockId) || t.date < firstDate.get(t.stockId)) firstDate.set(t.stockId, t.date);
  // 目前有持股、以及今天有交易的代號
  const ids = [...stocks.keys()].filter(id => holdingOf(stocks.get(id)).shares > 0 || trades.some(t => t.stockId === id && t.date === today));
  let token = await db.getSetting('finmindToken', '');
  const res = { error: '', tokenRejected: false, notFound: new Set(), failed: new Set(), changed: false };
  const note = r => { if (r.tokenRejected && token) { res.tokenRejected = true; token = ''; } }; // 之後的請求就不帶 token

  await pool(ids, 3, async id => {
    let sec = await ensureSecurity(id, null, { silent: true });
    try {
      if (!force && sec.lastFetched && Date.now() - sec.lastFetched < REFRESH_GAP) return;
      const cached = await pricesOf(id);
      const last = cached.at(-1)?.date;
      if (last !== today) {
        // 沒有快取：從第一筆交易日抓起（至少往前抓 10 天，才有前一交易日的收盤價算今日損益）
        const tenDaysAgo = ymd(addDays(new Date(), -10));
        const start = last ? ymd(addDays(parseYmd(last), 1)) : [firstDate.get(id), tenDaysAgo].sort()[0];
        const r = await fetchPrices(id, start, today, token);
        note(r);
        if (r.rows.length) {
          await db.transact(['prices'], t => { for (const p of r.rows) t.objectStore('prices').put({ stockId: id, ...p }); });
          res.changed = true;
        } else if (!cached.length) res.notFound.add(id);
      }
      if (!sec.infoOk) {
        const r = await fetchInfo(id, token);
        note(r);
        if (r.info) { sec = await ensureSecurity(id, r.info, { silent: true }); res.changed = true; }
      }
      if (sec.splitsCheckedOn !== today) {
        const r = await fetchSplits(id, firstDate.get(id), token);
        note(r);
        sec = { ...sec, splits: r.rows, splitsCheckedOn: today };
        res.changed = true;
      }
      await db.put('securities', { ...sec, lastFetched: Date.now() }, { silent: true });
    } catch (e) {
      res.failed.add(id);
      if (!res.error) res.error = e instanceof FinMindError ? e.kind : 'server';
    }
  });
  return res;
}

// 新增交易時查名稱（失敗就算了，回傳 null）
export async function lookupSecurity(stockId) {
  const cur = await db.get('securities', stockId);
  if (cur?.infoOk) return cur;
  try {
    const r = await fetchInfo(stockId, await db.getSetting('finmindToken', ''));
    return r.info ? await ensureSecurity(stockId, r.info) : { notFound: true };
  } catch { return null; }
}
