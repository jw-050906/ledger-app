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

// 紀錄種類：買進、賣出、現金股利（實收金額記在 amount）、股票股利（配發股數記在 shares，成本 0）
export const SIDES = ['buy', 'sell', 'cashDiv', 'stockDiv'];
export const SIDE_TEXT = { buy: '買進', sell: '賣出', cashDiv: '現金股利', stockDiv: '股票股利' };
export const MAX_SHARES = 1e9;     // 股數上限（擋掉打錯的天文數字）
export const MAX_PRICE = 1e7;      // 單價上限
export const MAX_AMOUNT = 1e12;    // 股利金額上限

// 「最近有買賣」的天數：剛全部賣出的股票，這幾天內仍會抓價、算今日損益
export const RECENT_TRADE_DAYS = 3;

// 輸入框的數字：只接受一般寫法（可有小數點、正確的千分位，全形數字會轉半形），
// 不接受 1e3、0x10、1,2,3 這類寫法；.5、5. 可以。空白或格式不對回傳 NaN
export const parseNum = s => {
  const v = String(s ?? '').trim().replace(/[０-９．，]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  if (/^(\d+\.?\d*|\.\d+)$/.test(v)) return Number(v);
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(v)) return Number(v.replace(/,/g, ''));
  return NaN;
};

// 現金股利試算的預設值：二代健保補充保費（單筆滿 2 萬元扣 2.11%）、匯費
export const DIV_DEFAULTS = { nhiRate: 0.0211, nhiMin: 20000, transferFee: 10 };

// 除息（除權）日前持有的股數：除息日「之前」成交的買賣、配股都算。
// 除息日當天或之後才買的不能領；除息日當天或之後才賣的照樣能領。
export function sharesBefore(trades, stockId, exDate) {
  let n = 0;
  for (const t of trades) {
    if (t.stockId !== stockId || !(t.date < exDate)) continue;
    n += t.side === 'buy' || t.side === 'stockDiv' ? t.shares : t.side === 'sell' ? -t.shares : 0;
  }
  return Math.max(n, 0);
}

// 現金股利試算：股利 = 股數 × 每股配息（元以下捨去）；滿 2 萬元扣補充保費（四捨五入）；再扣匯費
export function dividendEstimate(shares, perShare, { nhiRate, nhiMin, transferFee } = DIV_DEFAULTS) {
  const gross = shares > 0 && perShare > 0 ? floorYuan(shares * perShare) : 0;
  // 先把費率換成萬分之幾的整數再算，避免 25000 × 0.0211 這類剛好 .5 的情況因浮點誤差少算 1 元
  const nhi = gross >= nhiMin ? Math.round(gross * Math.round(nhiRate * 10000) / 10000) : 0;
  const fee = gross > 0 ? transferFee : 0;
  return { gross, nhi, fee, net: Math.max(gross - nhi - fee, 0) };
}

// 股票股利試算：每股配股（元）÷ 面額 10 元 = 每股配幾股。配發股數取整數，
// 不足 1 股的零頭（fraction）一般由公司按面額折發現金（cash，元以下捨去）
export const PAR_VALUE = 10;
export function stockDivEstimate(shares, perShare) {
  if (!(shares > 0 && perShare > 0)) return { shares: 0, fraction: 0, cash: 0 };
  const raw = Number((shares * perShare / PAR_VALUE).toFixed(6));
  const whole = Math.floor(raw);
  const fraction = Number((raw - whole).toFixed(6));
  return { shares: whole, fraction, cash: floorYuan(fraction * PAR_VALUE) };
}

// 新增或編輯時的欄位檢查。回傳第一個問題（中文），沒問題回傳空字串
export function tradeProblem(t, today) {
  if (!isValidYmd(t.date)) return '日期不正確';
  if (t.date > today) return '日期不能晚於今天';
  if (!isStockId(t.stockId)) return '股票代號格式不正確（4～6 碼英數字）';
  if (!SIDES.includes(t.side)) return '請選擇買進、賣出或股利';
  if (t.side === 'cashDiv' || t.side === 'stockDiv') {
    const ex = t.side === 'cashDiv' ? '除息日' : '除權日', day = t.side === 'cashDiv' ? '入帳日' : '配股日';
    if (t.exDate != null && t.exDate !== '') {
      if (!isValidYmd(t.exDate)) return `${ex}不正確`;
      if (t.exDate > t.date) return `${ex}不能晚於${day}`;
    }
    if (t.perShare != null && !(Number.isFinite(t.perShare) && t.perShare > 0 && t.perShare < MAX_PRICE)) return t.side === 'cashDiv' ? '每股配息格式不正確' : '每股配股格式不正確';
    if (t.transferFee != null && !(Number.isFinite(t.transferFee) && t.transferFee >= 0 && t.transferFee < MAX_PRICE)) return '匯費格式不正確';
  }
  if (t.side === 'cashDiv') {
    if (!(Number.isFinite(t.amount) && t.amount >= 1)) return '實收金額至少 1 元';
    if (t.amount > MAX_AMOUNT) return '實收金額太大，請確認';
    return '';
  }
  if (!(Number.isSafeInteger(t.shares) && t.shares > 0)) return '股數必須是正整數（單位是「股」，1 張 = 1000 股）';
  if (t.shares > MAX_SHARES) return '股數太大，請確認單位是「股」';
  if (t.side === 'stockDiv') return '';
  if (!(Number.isFinite(t.price) && t.price > 0)) return '成交價必須大於 0';
  if (t.price > MAX_PRICE) return '成交價太大，請確認';
  if (!Number.isFinite(t.fee)) return '請填手續費（數字）';
  if (t.fee < 0) return '手續費不能是負數';
  if (!Number.isFinite(t.tax)) return '請填證交稅（數字）';
  if (t.tax < 0) return '證交稅不能是負數';
  return '';
}

// 依交易日期排序；同一天先買進後賣出（使用者沒辦法調整同日順序，這樣補登買進才不會被當成超賣），
// 同一邊再依編號（還沒有編號的新紀錄排在最後）。FIFO 一律先扣最舊的批次，所以不影響原本就合法的損益。
// 股票股利、現金股利和買進一樣排在同一天的賣出前面。
export function sortTrades(trades) {
  const idOf = t => t.id ?? Infinity;
  const rank = t => t.side === 'sell' ? 1 : 0;
  return [...trades].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : rank(a) - rank(b) || idOf(a) - idOf(b));
}

// 先進先出（FIFO）。回傳：
//   stocks：Map(代號 → { lots, realized, dividends, invested })
//     lots：每筆買進（或股票股利）一個批次 { tradeId, date, shares, left（剩餘股數）, price, cost（含手續費；股票股利為 0）, div }
//     realized：每筆賣出 { tradeId, date, shares, proceeds（扣費稅後）, cost（扣用批次的分攤成本）, pnl }
//     dividends：每筆現金股利 { tradeId, date, amount }
//     invested：累計買進成本（含手續費），算報酬率的分母
//   errors：所有超賣的賣出 [{ trade, held }]；error 是第一筆（沒有就是 null）
//   超賣時不會中斷：那筆賣出略過，其他紀錄照常計算（畫面上另外警告）
export function runFifo(trades) {
  const stocks = new Map();
  const errors = [];
  const of = id => {
    if (!stocks.has(id)) stocks.set(id, { lots: [], realized: [], dividends: [], invested: 0 });
    return stocks.get(id);
  };
  for (const t of sortTrades(trades)) {
    const st = of(t.stockId);
    if (t.side === 'buy') {
      const cost = t.shares * t.price + t.fee;
      st.lots.push({ tradeId: t.id, date: t.date, shares: t.shares, left: t.shares, price: t.price, cost });
      st.invested += cost;
      continue;
    }
    if (t.side === 'stockDiv') {
      st.lots.push({ tradeId: t.id, date: t.date, shares: t.shares, left: t.shares, price: 0, cost: 0, div: true });
      continue;
    }
    if (t.side === 'cashDiv') {
      st.dividends.push({ tradeId: t.id, date: t.date, amount: t.amount });
      continue;
    }
    const held = st.lots.reduce((s, l) => s + l.left, 0);
    if (t.shares > held) { errors.push({ trade: t, held }); continue; }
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
  return { stocks, errors, error: errors[0] || null };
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

// 一筆紀錄讓股數增加多少（賣出為負；現金股利不影響股數）
const shareDelta = t => t.side === 'buy' || t.side === 'stockDiv' ? t.shares : t.side === 'sell' ? -t.shares : 0;

// 最近一個交易日（最新收盤日）的損益。prices 依日期由舊到新，至少要兩筆。
// 先把最新收盤日之後的紀錄扣回去，得到那天收盤時的股數（今天的收盤價還沒出來時，今天的買賣不能算進去）。
// 沒有當天交易：股數 ×（最新收盤 − 前一交易日收盤）。
// 當天有買賣：收盤市值 − 前一日收盤市值 − 當天買進金額 + 當天賣出金額（不含手續費與稅；股票股利當天配入不算錢）
// 股票股利視為前一天就持有（配股的價值在除權日已反映在股價，入帳當天不算獲利）。
// 前後兩個收盤日相隔太久（快取斷掉）就不算，避免把一個月的漲跌當成一天。
export const DAY_GAP_MAX = 12;
export function dayChange(shares, prices, trades = []) {
  if (prices.length < 2) return null;
  const [prev, last] = prices.slice(-2);
  if (daysBetween(prev.date, last.date) > DAY_GAP_MAX) return null;
  let end = shares;
  for (const t of trades) if (t.date > last.date) end -= shareDelta(t);
  let start = end, flow = 0;
  for (const t of trades) {
    if (t.date !== last.date) continue;
    if (t.side !== 'stockDiv') start -= shareDelta(t);
    if (t.side === 'buy') flow += t.shares * t.price;
    else if (t.side === 'sell') flow -= t.shares * t.price;
  }
  return { change: end * last.close - start * prev.close - flow, date: last.date, prevDate: prev.date };
}

// 整體的今日損益。items：每檔 { shares（目前股數）, day（dayChange 的結果或 null） }
// 基準日以「有持股」的股票最新收盤日為準（持股的漲跌才是重點）；沒有持股時才看剛賣光的股票。
// 剛賣光的股票只在收盤日和基準日相同時才算進去，也不算進「另有幾檔收盤日不同」（other）。
export function daySummary(items) {
  const dates = list => list.map(x => x.day?.date).filter(Boolean).sort();
  const date = dates(items.filter(x => x.shares > 0)).at(-1) || dates(items).at(-1) || '';
  const used = items.filter(x => x.day && x.day.date === date);
  return {
    date, change: used.reduce((s, x) => s + x.day.change, 0), count: used.length,
    other: items.filter(x => x.shares > 0 && x.day && x.day.date !== date).length,
  };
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

// 現金股利加總（year 給定時只算那一年）
export function dividendSum(stocks, year) {
  let sum = 0;
  for (const st of stocks.values()) for (const d of st.dividends) if (!year || d.date.startsWith(year)) sum += d.amount;
  return sum;
}

// 單一個股從第一筆到現在的總報酬。unrealized 是目前持股的未實現損益（沒有持股傳 0，有持股但查無價格傳 null）
//   price：已實現 + 未實現（不含息）；withDiv：再加現金股利（含息）
//   報酬率 = 報酬 ÷ 累計買進成本（含手續費）
//   查無價格時報酬未知：price、withDiv 與報酬率都是 null（不能當成 0，否則看起來像沒賺沒賠）
export function totalReturn(st, unrealized) {
  const realized = st.realized.reduce((s, r) => s + r.pnl, 0);
  const dividends = st.dividends.reduce((s, d) => s + d.amount, 0);
  const known = unrealized != null;
  const price = known ? realized + unrealized : null;
  const withDiv = known ? price + dividends : null;
  const rate = v => known && st.invested > 0 ? v / st.invested : null;
  return { realized, dividends, invested: st.invested, known, price, withDiv, priceRate: rate(price), withDivRate: rate(withDiv) };
}

// 分割警示的起算日：目前還有剩股數的最舊批次（以前出清過的舊持股不算）
export const oldestLotDate = st => st.lots.filter(l => l.left > 0).map(l => l.date).sort()[0] || '';
