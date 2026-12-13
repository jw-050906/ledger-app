// 投資損益計算（純函式，不碰資料庫與畫面，方便測試）
// 持股、成本、損益一律從買賣紀錄即時推算；改了任何一筆紀錄就全部重算，不會不一致。
import { isValidYmd, parseYmd } from './util.js';

export const DEFAULT_FEES = { feeRate: 0.001425, feeDiscount: 1, minFee: 20 };
// 證交稅率（只有賣出要繳）：股票 0.3%、ETF 0.1%
export const TAX_RATE = { stock: 0.003, etf: 0.001 };
// 最新收盤價距今超過幾個日曆天就提醒「價格可能過期」
export const STALE_DAYS = 5;

// 無條件捨去到整數元。先 toFixed 去掉浮點誤差（100000 × 0.001425 可能算成 142.4999…）
const floorYuan = x => Math.floor(Number(x.toFixed(6)));

// 手續費 = max(floor(成交金額 × 費率 × 折扣), 最低手續費)
export function calcFee(amount, cfg = DEFAULT_FEES) {
  if (!(amount > 0)) return 0;
  return Math.max(floorYuan(amount * cfg.feeRate * cfg.feeDiscount), cfg.minFee);
}

// 證交稅 = floor(成交金額 × 稅率)
export function calcTax(amount, kind = 'stock') {
  if (!(amount > 0)) return 0;
  return floorYuan(amount * (TAX_RATE[kind] ?? TAX_RATE.stock));
}

// 還沒查到股票資料時的猜測：台股 ETF 代號以 00 開頭
export const guessKind = stockId => /^00/.test(stockId) ? 'etf' : 'stock';

export const normStockId = s => String(s ?? '').trim().toUpperCase();
export const isStockId = s => /^[0-9A-Z]{4,6}$/.test(s);

// 新增或編輯時的欄位檢查。回傳第一個問題（中文），沒問題回傳空字串
export function tradeProblem(t, today) {
  if (!isValidYmd(t.date)) return '日期不正確';
  if (t.date > today) return '日期不能晚於今天';
  if (!isStockId(t.stockId)) return '股票代號格式不正確（4～6 碼英數字）';
  if (t.side !== 'buy' && t.side !== 'sell') return '請選擇買進或賣出';
  if (!(Number.isInteger(t.shares) && t.shares > 0)) return '股數必須是正整數（單位是「股」，1 張 = 1000 股）';
  if (!(Number.isFinite(t.price) && t.price > 0)) return '成交價必須大於 0';
  if (!Number.isFinite(t.fee)) return '請填手續費（數字）';
  if (t.fee < 0) return '手續費不能是負數';
  if (!Number.isFinite(t.tax)) return '請填證交稅（數字）';
  if (t.tax < 0) return '證交稅不能是負數';
  return '';
}

// 依交易日期排序；同一天先買進後賣出（使用者沒辦法調整同日順序，這樣補登買進才不會被當成超賣），
// 同一邊再依編號（還沒有編號的新紀錄排在最後）。FIFO 一律先扣最舊的批次，所以不影響原本就合法的損益。
export function sortTrades(trades) {
  const idOf = t => t.id ?? Infinity;
  const rank = t => t.side === 'buy' ? 0 : 1;
  return [...trades].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : rank(a) - rank(b) || idOf(a) - idOf(b));
}

// 先進先出（FIFO）。回傳：
//   stocks：Map(代號 → { lots, realized })
//     lots：每筆買進一個批次 { tradeId, date, shares, left（剩餘股數）, price, cost（含手續費） }
//     realized：每筆賣出 { tradeId, date, shares, proceeds（扣費稅後）, cost（扣用批次的分攤成本）, pnl }
//   error：第一筆超賣的賣出 { trade, held }；沒有就是 null
export function runFifo(trades) {
  const stocks = new Map();
  const of = id => {
    if (!stocks.has(id)) stocks.set(id, { lots: [], realized: [] });
    return stocks.get(id);
  };
  for (const t of sortTrades(trades)) {
    const st = of(t.stockId);
    if (t.side === 'buy') {
      st.lots.push({ tradeId: t.id, date: t.date, shares: t.shares, left: t.shares, price: t.price, cost: t.shares * t.price + t.fee });
      continue;
    }
    const held = st.lots.reduce((s, l) => s + l.left, 0);
    if (t.shares > held) return { stocks, error: { trade: t, held } };
    let need = t.shares, cost = 0;
    for (const lot of st.lots) {
      if (!need) break;
      if (!lot.left) continue;
      const take = Math.min(lot.left, need);
      cost += lot.cost * take / lot.shares; // 部分扣用時按股數比例分攤買進成本
      lot.left -= take;
      need -= take;
    }
    const proceeds = t.shares * t.price - t.fee - t.tax;
    st.realized.push({ tradeId: t.id, date: t.date, shares: t.shares, proceeds, cost, pnl: proceeds - cost });
  }
  return { stocks, error: null };
}

// 超賣時的說明文字
export function oversellText({ trade, held }) {
  return `${trade.date} 賣出 ${trade.stockId} ${trade.shares.toLocaleString()} 股，但當時只持有 ${held.toLocaleString()} 股`;
}

// 剩餘持股：股數與剩餘成本（未扣用批次的分攤成本）
export function holdingOf(st) {
  let shares = 0, cost = 0;
  for (const l of st.lots) { shares += l.left; cost += l.cost * l.left / l.shares; }
  return { shares, cost };
}

// 市值與未實現損益。unrealized 有扣預估賣出手續費和證交稅；unrealizedGross 沒扣（和券商 App 對照用）
export function valuation({ shares, cost }, close, kind, cfg = DEFAULT_FEES) {
  const value = shares * close;
  const estFee = shares ? calcFee(value, cfg) : 0;
  const estTax = calcTax(value, kind);
  return { value, estFee, estTax, unrealized: value - estFee - estTax - cost, unrealizedGross: value - cost };
}

// 最近一個交易日的損益。prices 依日期由舊到新，至少要兩筆。
// 沒有當天交易：持股 ×（最新收盤 − 前一交易日收盤）。
// 當天有買賣：收盤市值 − 前一日收盤市值 − 當天買進金額 + 當天賣出金額（不含手續費與稅）
export function dayChange(shares, prices, trades = []) {
  if (prices.length < 2) return null;
  const [prev, last] = prices.slice(-2);
  let start = shares, flow = 0;
  for (const t of trades) {
    if (t.date !== last.date) continue;
    if (t.side === 'buy') { start -= t.shares; flow += t.shares * t.price; }
    else { start += t.shares; flow -= t.shares * t.price; }
  }
  return { change: shares * last.close - start * prev.close - flow, date: last.date, prevDate: prev.date };
}

// 兩個 YYYY-MM-DD 相差幾個日曆天
export function daysBetween(a, b) {
  return Math.round((parseYmd(b) - parseYmd(a)) / 86400000);
}
export const isStale = (priceDate, today) => daysBetween(priceDate, today) > STALE_DAYS;

// 第一筆交易日之後的分割、反分割、面額變更（v1 只警示，不自動調整股數）
export const splitsAfter = (splits, firstDate) => Array.isArray(splits) ? splits.filter(s => s && s.date > firstDate) : [];

// 已實現損益加總（year 給定時只算那一年）
export function realizedSum(stocks, year) {
  let sum = 0;
  for (const st of stocks.values()) for (const r of st.realized) if (!year || r.date.startsWith(year)) sum += r.pnl;
  return sum;
}
