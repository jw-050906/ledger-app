// 投資資料層：買賣紀錄的存取（含超賣檢查）、收盤價快取與補抓
import { db } from './db.js';
import { ymd, addDays, parseYmd, roundMoney } from './util.js';
import { DEFAULT_FEES, runFifo, oversellText, guessKind, holdingOf, RECENT_TRADE_DAYS } from './invest-calc.js';
import { fetchPrices, fetchInfo, fetchSplits, FinMindError } from './finmind.js';

export async function getFeeConfig() {
  const [feeRate, feeDiscount, minFee] = await Promise.all([
    db.getSetting('feeRate', DEFAULT_FEES.feeRate), db.getSetting('feeDiscount', DEFAULT_FEES.feeDiscount), db.getSetting('minFee', DEFAULT_FEES.minFee),
  ]);
  return { feeRate, feeDiscount, minFee };
}

// 整理成要存的紀錄格式
// 股利紀錄沒用到的欄位一律存 0，讓欄位齊全。
// 注意：舊版程式不認得股利紀錄，合併發佈時要更新 version.js，讓開著的舊頁面重新載入。
// 現金股利另外記實收金額 amount；股利都可以記試算用的除息（除權）日 exDate、每股配息（配股）perShare，
// 現金股利再記匯費 transferFee（選填，只供編輯時重算與查看）。
export function tradeRecord(t) {
  const div = t.side === 'cashDiv' || t.side === 'stockDiv';
  const rec = {
    date: t.date, stockId: t.stockId, side: t.side,
    shares: t.side === 'cashDiv' ? 0 : t.shares, price: div ? 0 : t.price,
    fee: div ? 0 : roundMoney(t.fee), tax: div ? 0 : roundMoney(t.tax),
    note: String(t.note || '').trim(), createdAt: t.createdAt || Date.now(),
  };
  if (div) {
    if (t.exDate) rec.exDate = t.exDate;
    if (Number.isFinite(t.perShare) && t.perShare > 0) rec.perShare = t.perShare;
  }
  if (t.side === 'cashDiv') {
    rec.amount = roundMoney(t.amount);
    if (Number.isFinite(t.transferFee) && t.transferFee >= 0) rec.transferFee = roundMoney(t.transferFee);
  }
  if (t.id) rec.id = t.id;
  return rec;
}

// 在同一個 transaction 裡讀出全部紀錄、套用變更、檢查有沒有超賣，沒問題才寫入。
// change(list) 回傳變更後的清單；只檢查這次碰到的代號（ids），其他股票的舊問題不會擋住這次的寫入。
// 只擋「這次變更新造成的超賣」：原本就超賣的那幾筆（舊資料）不擋，才能一筆一筆修正。
// 新造成超賣就整筆取消並丟出說明。
function writeChecked(ids, change, write, prefix = '') {
  let problem = '';
  return db.transact(['investTrades'], (t, out) => {
    const s = t.objectStore('investTrades');
    s.getAll().onsuccess = e => {
      const list = e.target.result;
      const touched = new Set([...ids, ...ids.flatMap(id => list.filter(x => x.id === id).map(x => x.stockId))].filter(v => typeof v === 'string'));
      const { errors } = runFifo(change(list).filter(x => touched.has(x.stockId)));
      if (errors.length) {
        // 用「編號＋代號」認舊問題：超賣的紀錄改成別檔代號，對那檔來說是新的超賣，要擋
        const key = e => `${e.trade.id}|${e.trade.stockId}`;
        const old = new Set(runFifo(list.filter(x => touched.has(x.stockId))).errors.map(key));
        const added = errors.find(e => e.trade.id === undefined || !old.has(key(e)));
        if (added) { problem = prefix + oversellText(added); t.abort(); return; }
      }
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
  // 查分割只送第一筆交易那年的 1 月 1 日，不送確切的交易日期
  const firstYear = new Map();
  for (const t of trades) { const y = t.date.slice(0, 4); if (!firstYear.has(t.stockId) || y < firstYear.get(t.stockId)) firstYear.set(t.stockId, y); }
  // 目前有持股、以及最近幾天有買賣的代號（剛全部賣掉的也要有收盤價算今日損益）
  const recentFrom = ymd(addDays(parseYmd(today), -RECENT_TRADE_DAYS));
  const ids = [...stocks.keys()].filter(id => holdingOf(stocks.get(id)).shares > 0
    || trades.some(t => t.stockId === id && t.side !== 'cashDiv' && t.date >= recentFrom));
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
        // 畫面只用到最後兩天的收盤價：沒有快取時只抓最近 10 天（夠找到前一個交易日），不送交易日期
        const tenDaysAgo = ymd(addDays(parseYmd(today), -10));
        const start = last && last > tenDaysAgo ? ymd(addDays(parseYmd(last), 1)) : tenDaysAgo;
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
        const r = await fetchSplits(id, `${firstYear.get(id)}-01-01`, token);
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
