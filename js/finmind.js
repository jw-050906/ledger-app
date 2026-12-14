// FinMind 台股資料（https://finmindtrade.com）。
// 送出持有（或最近有買賣）的股票代號、查詢日期範圍（收盤價只查最近 10 天、分割從第一筆交易那年 1 月 1 日起）與 token，
// 不送出股數、成交價、金額或確切的交易日期。FinMind 因此看得到持有哪些代號、大約從哪一年開始持有。
// token 用網址參數傳：帶 Authorization 標頭會觸發預檢（OPTIONS），FinMind 回 400，瀏覽器會擋下請求。
// 注意：錯誤訊息裡不能放網址（網址裡有 token），也不要把 token 寫進 console。
const BASE = 'https://api.finmindtrade.com/api/v4/data';

// kind：offline（手機沒網路）、network（連不上，可能是網路或額度用完）、token（token 錯誤）、quota（額度用完）、server（其他錯誤）
export class FinMindError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

export const ERROR_TEXT = {
  offline: '手機目前沒有網路，先顯示上次抓到的價格',
  network: '連不到 FinMind（網路不穩，或今天的查詢額度已用完），先顯示上次抓到的價格',
  token: 'FinMind token 可能無效，請到設定確認',
  quota: 'FinMind 查詢額度已用完，先顯示上次抓到的價格，稍後再試',
  server: 'FinMind 回應錯誤，先顯示上次抓到的價格',
};

async function get(params, token) {
  const q = new URLSearchParams(params);
  if (token) q.set('token', token);
  let res;
  try {
    res = await fetch(`${BASE}?${q}`, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch {
    throw new FinMindError(navigator.onLine === false ? 'offline' : 'network', '連線失敗');
  }
  let body = null;
  try { body = await res.json(); } catch {}
  const msg = String(body?.msg || '');
  if (res.status === 402 || /upper limit/i.test(msg)) throw new FinMindError('quota', '額度已用完');
  if (/token/i.test(msg) || res.status === 401 || res.status === 403) throw new FinMindError('token', 'token 無效');
  if (!res.ok || body?.status !== 200 || !Array.isArray(body.data)) throw new FinMindError('server', `回應錯誤（${res.status}）`);
  return body.data;
}

// 回傳 { data, tokenRejected }。
// 錯誤的 token 會回 400 而且沒有 CORS 標頭，瀏覽器只看得到「連線失敗」：
// 所以帶 token 失敗時，先帶 token 再試一次（排除網路瞬斷），還是失敗才不帶 token 試；
// 不帶 token 成功就表示 token 可能有問題（tokenRejected = true）。
export async function finmind(params, token) {
  try {
    return { data: await get(params, token), tokenRejected: false };
  } catch (e) {
    if (!token || e.kind !== 'network') throw e;
    await new Promise(r => setTimeout(r, 800));
    try { return { data: await get(params, token), tokenRejected: false }; } catch (e2) { if (e2.kind !== 'network') throw e2; }
    let data;
    try { data = await get(params, ''); } catch { throw e; }
    return { data, tokenRejected: true };
  }
}

// 每日收盤價（未還原），依日期由舊到新：[{ date, close }]。代號錯誤時 FinMind 回空陣列，這裡也回空陣列（不能當成 0 元）
export async function fetchPrices(stockId, start, end, token) {
  const r = await finmind({ dataset: 'TaiwanStockPrice', data_id: stockId, start_date: start, end_date: end }, token);
  const rows = r.data
    .filter(d => d && d.stock_id === stockId && /^\d{4}-\d{2}-\d{2}$/.test(d.date) && Number.isFinite(d.close) && d.close > 0)
    .map(d => ({ date: d.date, close: d.close }))
    .sort((a, b) => a.date < b.date ? -1 : 1);
  return { rows, tokenRejected: r.tokenRejected };
}

// 名稱與類別：industry_category 是 ETF 就算 ETF。查無代號回傳 info = null
export async function fetchInfo(stockId, token) {
  const r = await finmind({ dataset: 'TaiwanStockInfo', data_id: stockId }, token);
  const row = r.data.find(d => d && d.stock_id === stockId);
  const info = row ? { name: String(row.stock_name || ''), kind: row.industry_category === 'ETF' ? 'etf' : 'stock' } : null;
  return { info, tokenRejected: r.tokenRejected };
}

// 分割、反分割、面額變更：[{ date, type }]
export async function fetchSplits(stockId, start, token) {
  const r = await finmind({ dataset: 'TaiwanStockSplitPrice', data_id: stockId, start_date: start }, token);
  const rows = r.data.filter(d => d && /^\d{4}-\d{2}-\d{2}$/.test(d.date)).map(d => ({ date: d.date, type: String(d.type || '') }));
  return { rows, tokenRejected: r.tokenRejected };
}
