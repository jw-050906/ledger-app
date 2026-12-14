// 「投資」分頁：總覽、持股、交易紀錄。價格來自 FinMind 每日收盤價（不是盤中即時價）
import { db } from '../db.js';
import { $, $$, esc, money, toast, ymd, openModal, closeModal, setBackdropGuard } from '../util.js';
import {
  runFifo, holdingOf, valuation, dayChange, isStale, splitsAfter, realizedSum, dividendSum, totalReturn, oldestLotDate,
  calcFee, calcTax, guessKind, normStockId, tradeProblem, oversellText, parseNum, SIDES, SIDE_TEXT, STALE_DAYS,
  daysBetween, RECENT_TRADE_DAYS, daySummary, sharesBefore, dividendEstimate, stockDivEstimate, DIV_DEFAULTS,
} from '../invest-calc.js';
import { getFeeConfig, saveTrade, deleteTrade, ensureSecurity, pricesOf, refreshPrices, lookupSecurity } from '../invest.js';
import { ERROR_TEXT } from '../finmind.js';

// 金額顯示四捨五入到整數元（正負對稱）
const rnd = v => Math.sign(v) * Math.round(Math.abs(v));
const yuan = v => money(rnd(v));
// 台股慣例：紅漲綠跌。正負號、顏色都依「顯示出來的數字」判斷，0.4 元不會顯示成 +0
const plCls = v => rnd(v) > 0 ? 'pl-up' : rnd(v) < 0 ? 'pl-down' : '';
const signed = v => `<span class="${plCls(v)}">${rnd(v) > 0 ? '+' : ''}${yuan(v)}</span>`;
const rateText = r => {
  if (r == null || !Number.isFinite(r)) return '';
  const s = (r * 100).toFixed(2);
  const n = Number(s);
  return `<span class="${n > 0 ? 'pl-up' : n < 0 ? 'pl-down' : ''}">${n > 0 ? '+' : ''}${n === 0 ? '0.00' : s}%</span>`;
};
const pct = (v, base) => base > 0 ? rateText(v / base) : '';
const shareText = n => `${n.toLocaleString()} 股`;
const monthText = m => `${esc(m.slice(0, 4))} 年 ${Number(m.slice(5))} 月`;
const BADGE = { buy: '買', sell: '賣', cashDiv: '息', stockDiv: '配' };

let lastRefresh = null;  // 這次開啟投資頁的抓價結果（錯誤提示用）
let refreshing = false;
let pendingRefresh = false; // 抓價進行中又新增了紀錄：抓完再補抓一次
let tab = 'hold';        // 'hold' 總覽與持股、'trades' 交易紀錄、'realized' 單一個股的已實現明細
let onlyStock = '';      // 交易紀錄／已實現明細只看這個代號（空字串 = 全部）

// 組出畫面要的資料：每檔持股的成本、市值、損益、股利與警示
async function loadPortfolio(today) {
  const [trades, cfg, secList] = await Promise.all([db.all('investTrades'), getFeeConfig(), db.all('securities')]);
  const secs = new Map(secList.map(s => [s.stockId, s]));
  const { stocks, error, errors } = runFifo(trades);
  const oversoldIds = new Set(errors.map(e => e.trade.stockId));
  const rows = [];
  for (const [id, st] of stocks) {
    const h = holdingOf(st);
    const sec = secs.get(id) || { stockId: id, name: '', kind: guessKind(id) };
    const row = { id, sec, st, ...h, splits: h.shares > 0 ? splitsAfter(sec.splits, oldestLotDate(st)) : [] };
    const mine = trades.filter(t => t.stockId === id);
    // 最近幾天有買賣的股票（包括剛全部賣掉的）也要算今日損益；天數和抓價時一致
    const recent = mine.some(t => t.side !== 'cashDiv' && daysBetween(t.date, today) <= RECENT_TRADE_DAYS);
    if (h.shares > 0 || recent) {
      const prices = await pricesOf(id);
      const last = prices.at(-1) || null;
      if (h.shares > 0) row.last = last;
      if (last) {
        const stale = isStale(last.date, today);
        if (h.shares > 0) { row.stale = stale; row.val = valuation(h, last.close, sec.kind, cfg); }
        // 這檔有超賣時股數對不上，不算單日損益
        const oversold = oversoldIds.has(id);
        row.day = stale || oversold ? null : dayChange(h.shares, prices, mine);
        if (row.day && h.shares === 0 && row.day.change === 0) row.day = null;
      }
    }
    // 有持股卻查不到價格時，報酬未知（null），不能當成 0
    row.ret = totalReturn(st, h.shares > 0 ? row.val?.unrealized ?? null : 0);
    rows.push(row);
  }
  const held = rows.filter(r => r.shares > 0);
  const closed = rows.filter(r => r.shares === 0 && (r.st.realized.length || r.st.dividends.length));
  const priced = held.filter(r => r.val);
  const sum = (list, f) => list.reduce((s, r) => s + f(r), 0);
  const day = daySummary(rows);
  // 總報酬只算報酬已知的股票（查無價格的那檔，成本也不放進分母）
  const retRows = rows.filter(r => r.ret.known);
  const invested = sum(retRows, r => r.st.invested);
  const retPrice = sum(retRows, r => r.ret.price), retWithDiv = sum(retRows, r => r.ret.withDiv);
  const totals = {
    value: sum(priced, r => r.val.value), pricedCost: sum(priced, r => r.cost),
    unrealized: sum(priced, r => r.val.unrealized), unrealizedGross: sum(priced, r => r.val.unrealizedGross),
    cost: sum(held, r => r.cost), missing: held.length - priced.length,
    realizedYear: realizedSum(stocks, today.slice(0, 4)), realizedAll: realizedSum(stocks),
    divYear: dividendSum(stocks, today.slice(0, 4)), divAll: dividendSum(stocks),
    invested, retPrice, retWithDiv,
    day: day.change, dayCount: day.count, dayOther: day.other, dayDate: day.date,
    priceDate: priced.map(r => r.last.date).sort().at(-1) || '',
  };
  return { trades, rows, held, closed, totals, error, errors, cfg, secs };
}

export async function renderInvest(root, { skipRefresh = false } = {}) {
  const today = ymd();
  const p = await loadPortfolio(today);
  // 只看某一檔時，那檔已經沒有任何紀錄（被刪光、還原了別的備份）就回到預設畫面
  if (onlyStock && !p.rows.some(r => r.id === onlyStock)) onlyStock = '';
  if (tab === 'realized' && !onlyStock) tab = 'hold';
  const token = await db.getSetting('finmindToken', '');
  const t = p.totals;
  const errNote = p.error ? `<p class="small txt-over">⚠️ 紀錄有超賣：${esc(oversellText(p.error))}${p.errors.length > 1 ? `（另有 ${p.errors.length - 1} 筆超賣）` : ""}。請修正這筆紀錄，損益暫不可信。</p>` : '';
  const notes = [errNote];
  if (lastRefresh?.error) notes.push(`<p class="small txt-warn">⚠️ ${esc(ERROR_TEXT[lastRefresh.error] || ERROR_TEXT.server)}</p>`);
  if (lastRefresh?.tokenRejected) notes.push(`<p class="small txt-warn">⚠️ ${esc(ERROR_TEXT.token)}（這次先用未登入的額度抓價）</p>`);
  if (refreshing) notes.push('<p class="small muted">更新收盤價中…</p>');

  const tabs = `<div class="seg" style="margin-bottom:12px">
      <button data-tab="hold" class="${tab !== 'trades' ? 'on' : ''}">總覽與持股</button>
      <button data-tab="trades" class="${tab === 'trades' ? 'on' : ''}">交易紀錄${p.trades.length ? `（${p.trades.length}）` : ''}</button>
    </div>`;
  const dayLabel = !t.dayDate || t.dayDate === today ? '今日損益' : `最近交易日損益（${t.dayDate.slice(5)}）`; // 純文字，插入 HTML 時再 esc
  // 資料還在讀的時候使用者已經切到別頁：不要蓋掉別頁的內容
  if (location.hash !== '#/invest') return;
  root.innerHTML = tab === 'trades' ? tabs + tradesHtml(p, errNote)
    : tab === 'realized' ? tabs + realizedHtml(p, errNote) : `
    ${tabs}
    <div class="card">
      <div class="row between"><h2>📈 投資總覽</h2><button class="btn sm" id="iv-refresh" ${refreshing ? 'disabled' : ''}>更新價格</button></div>
      <p class="small muted" style="margin:-4px 0 8px">${t.priceDate ? `收盤價 ${esc(t.priceDate)}` : '每日收盤價'}${token ? '' : '・未設定 token'}</p>
      ${notes.join('')}
      ${p.held.length || t.invested > 0 ? `
        <div class="kpis iv-kpis3">
          <div class="kpi"><div class="l">總市值</div><div class="v">${p.held.length ? yuan(t.value) : '—'}</div><div class="s muted">${p.held.length ? `${p.held.length} 檔持股` : '沒有持股'}</div></div>
          <div class="kpi"><div class="l">未實現損益</div><div class="v">${p.held.length ? signed(t.unrealized) : '—'}</div><div class="s">${pct(t.unrealized, t.pricedCost)}</div></div>
          <div class="kpi"><div class="l">已實現＋股利</div><div class="v">${signed(t.realizedAll + t.divAll)}</div><div class="s muted">累計</div></div>
        </div>
        ${t.dayOther ? `<p class="small muted">另有 ${t.dayOther} 檔的最新收盤日不同，沒有算進${esc(dayLabel)}</p>` : ''}
        ${t.missing ? `<p class="small txt-warn">有 ${t.missing} 檔查無價格，沒有算進市值、未實現損益與總報酬</p>` : ''}
        <details class="iv-more">
          <summary>詳細數字</summary>
          ${p.held.length ? `<div class="row between"><span class="muted">總成本</span><span>${yuan(t.cost)}</span></div>
          <div class="row between"><span class="muted">未實現（扣預估賣出費稅）</span><span>${signed(t.unrealized)} ${pct(t.unrealized, t.pricedCost)}</span></div>
          <div class="row between"><span class="muted">未實現（未扣費稅，對照券商 App）</span><span>${signed(t.unrealizedGross)}</span></div>` : ''}
          <div class="row between"><span class="muted">今年已實現損益</span><span>${signed(t.realizedYear)}</span></div>
          <div class="row between"><span class="muted">累計已實現損益</span><span>${signed(t.realizedAll)}</span></div>
          <div class="row between"><span class="muted">今年現金股利</span><span>${signed(t.divYear)}</span></div>
          <div class="row between"><span class="muted">累計現金股利</span><span>${signed(t.divAll)}</span></div>
          ${t.invested > 0 ? `<div class="row between"><span class="muted">總報酬（不含息）</span><span>${signed(t.retPrice)} ${pct(t.retPrice, t.invested)}</span></div>
          <div class="row between"><span class="muted">總報酬（含息）</span><span>${signed(t.retWithDiv)} ${pct(t.retWithDiv, t.invested)}</span></div>
          <p class="small muted">總報酬＝已實現＋未實現（含息再加現金股利），報酬率＝總報酬 ÷ 累計買進成本 ${yuan(t.invested)}。</p>` : ''}
        </details>
      ` : '<p class="small muted">還沒有持股。按「＋ 新增交易」輸入買進紀錄。</p>'}
    </div>

    <div class="card">
      <div class="row between"><h2>持股</h2><button class="btn sm primary" id="iv-add">＋ 新增交易</button></div>
      ${p.held.map(r => `<button class="list-row iv-hold" data-stock="${esc(r.id)}">
        <div class="grow" style="text-align:left">
          <div class="iv-name"><strong>${esc(r.id)}</strong> ${esc(r.sec.name)} ${r.splits.length || r.stale || !r.last ? '⚠️' : ''}</div>
          <div class="small muted">${shareText(r.shares)}・均價 ${(r.cost / r.shares).toFixed(2)}</div>
          <div class="small muted">${r.last ? `市價 <strong>${esc(String(r.last.close))}</strong>${r.stale ? '・<span class="txt-warn">可能過期</span>' : ''}` : '<span class="txt-warn">查無價格</span>'}</div>
          ${r.splits.length ? '<div class="small txt-warn">股數可能需調整，損益暫不可信</div>' : ''}
        </div>
        <div class="iv-pl">
          <div class="iv-pl-v">${r.val ? signed(r.val.unrealized) : '—'}</div>
          <div>${r.val ? pct(r.val.unrealized, r.cost) : ''}</div>
          <div class="small muted">市值 ${r.val ? yuan(r.val.value) : '—'}</div>
        </div></button>`).join('')}
      ${p.held.length ? '<p class="small muted" style="margin:6px 0 0">損益已扣預估賣出手續費與證交稅；均價僅供參考。</p>' : ''}
    </div>

    ${p.closed.length ? `<div class="card">
      <h2>已出清</h2>
      <p class="small muted">目前沒有持股、但有賣出或股利紀錄的股票。右邊是含息總報酬。</p>
      ${p.closed.map(r => `<button class="list-row iv-hold" data-stock="${esc(r.id)}">
        <div class="grow" style="text-align:left"><div><strong>${esc(r.id)}</strong> ${esc(r.sec.name)}</div>
          <div class="small muted">已實現 ${yuan(r.ret.realized)}・股利 ${yuan(r.ret.dividends)}</div></div>
        <div style="text-align:right">${signed(r.ret.withDiv)}<div class="small">${rateText(r.ret.withDivRate)}</div></div>
      </button>`).join('')}
    </div>` : ''}
    <p class="small muted" style="text-align:center">已實現損益採先進先出（FIFO）。分割與減資 v1 不會自動調整，只會警示。</p>
  `;

  renderHero(t, dayLabel, p.trades.length);

  const rerender = opts => renderInvest(root, opts).catch(e => toast(`畫面更新失敗：${e?.message || e}`, 'over'));
  const go = (newTab, stock = '') => { tab = newTab; onlyStock = stock; rerender({ skipRefresh: true }); scrollTo(0, 0); };
  const add = $('#iv-add', root);
  if (add) add.onclick = () => editTrade(null, p, rerender);
  $$('.iv-trade', root).forEach(b => b.onclick = () => {
    const x = p.trades.find(y => y.id === Number(b.dataset.id));
    if (!x) return toast('找不到這筆紀錄，請重新整理', 'warn');
    editTrade(x, p, rerender);
  });
  $$('.iv-hold', root).forEach(b => b.onclick = () => showHolding(p.rows.find(r => r.id === b.dataset.stock), p, go));
  $$('[data-tab]', root).forEach(b => b.onclick = () => go(b.dataset.tab));
  const all = $('#iv-all-trades', root);
  if (all) all.onclick = () => go('trades');
  const back = $('#iv-back-hold', root);
  if (back) back.onclick = () => go('hold');
  const rf = $('#iv-refresh', root);
  if (rf) rf.onclick = () => doRefresh(root, true).catch(e => console.warn('更新收盤價失敗', e?.message));

  if (!skipRefresh && !refreshing) doRefresh(root, false).catch(e => console.warn('更新收盤價失敗', e?.message));
}

// 頂部深色區：投資頁改顯示總報酬（含息）與今日損益。離開投資頁後由 app.js 換回本月支出
function renderHero(t, dayLabel, tradeCount) {
  if (location.hash !== '#/invest') return; // 抓價完成時使用者可能已經切到別頁
  const el = $('#budget-strip'), mini = $('#mini-bar');
  if (!el || !mini) return;
  const has = t.invested > 0;
  const day = t.dayCount ? `${esc(dayLabel)} ${signed(t.day)}` : '';
  // 有紀錄但算不出報酬：價格還沒抓到或查無價格，不能說「還沒有投資紀錄」
  const sub = has ? `報酬率 ${pct(t.retWithDiv, t.invested)}${t.missing ? `（${t.missing} 檔查無價格，未計入）` : ''}`
    : tradeCount ? '查無價格，暫時無法計算' : '還沒有投資紀錄';
  el.hidden = false;
  el.innerHTML = `<div class="hero iv-hero"><div>
      <div class="hero-l">總報酬（含息）</div>
      <div class="hero-v">${has ? signed(t.retWithDiv) : '—'}</div>
      <div class="hero-s"><span>${sub}</span>${day ? `<span class="iv-hero-day">${day}</span>` : ''}</div>
    </div></div>`;
  mini.innerHTML = `<span class="mini-t">投資</span><span class="mini-v iv-hero">${has ? `總報酬 ${signed(t.retWithDiv)}` : ''}</span>`;
}

// 交易日期新的在上；同一天後輸入的在上
const byDateDesc = (a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id;

function tradeRow(x, name) {
  const side = SIDES.includes(x.side) ? x.side : '';
  const detail = side === 'cashDiv' ? `現金股利${x.perShare ? ` 每股 ${esc(String(x.perShare))} 元` : ''}${x.exDate ? `（除息 ${esc(x.exDate.slice(5))}）` : ''}`
    : side === 'stockDiv' ? `股票股利 配 ${shareText(x.shares)}${x.perShare ? ` 每股 ${esc(String(x.perShare))} 元` : ''}${x.exDate ? `（除權 ${esc(x.exDate.slice(5))}）` : ''}`
    : `${shareText(x.shares)} @ ${esc(String(x.price))}`;
  const right = side === 'cashDiv' ? `${signed(x.amount)}<div class="muted">實收</div>`
    : side === 'stockDiv' ? `+${shareText(x.shares)}<div class="muted">成本 0</div>`
    : `${yuan(x.shares * x.price)}<div class="muted">費 ${yuan(x.fee)}${side === 'sell' ? `・稅 ${yuan(x.tax)}` : ''}</div>`;
  return `<button class="list-row iv-trade" data-id="${Number(x.id)}">
    <div class="grow" style="text-align:left">
      <div><span class="iv-side ${side}">${BADGE[side] || '?'}</span> <strong>${esc(x.stockId)}</strong> ${esc(name || '')}</div>
      <div class="small muted">${esc(x.date)}・${detail}${x.note ? `・${esc(x.note)}` : ''}</div>
    </div>
    <div class="small" style="text-align:right">${right}</div>
  </button>`;
}

// 「交易紀錄」分頁：依月份分組，新的在上
function tradesHtml(p, errNote) {
  const nameOf = id => p.secs.get(id)?.name || '';
  const list = onlyStock ? p.trades.filter(x => x.stockId === onlyStock) : p.trades;
  const groups = {};
  for (const x of [...list].sort(byDateDesc)) (groups[x.date.slice(0, 7)] ||= []).push(x);
  return `
    ${onlyStock ? `<div class="card row between" style="margin-bottom:8px">
      <div><strong>${esc(onlyStock)} ${esc(nameOf(onlyStock))}</strong><div class="small muted">交易明細（含股利），共 ${list.length} 筆</div></div>
      <button class="btn sm" style="white-space:nowrap" id="iv-all-trades">看全部個股</button></div>` : ''}
    <div class="row between" style="margin-bottom:4px"><span class="small muted">點一筆可以編輯或刪除</span>
      <button class="btn sm primary" id="iv-add">＋ 新增交易</button></div>
    ${errNote}
    ${list.length ? Object.entries(groups).map(([m, items]) => {
      const counts = SIDES.map(s => [s, items.filter(x => x.side === s).length]).filter(([, n]) => n)
        .map(([s, n]) => `${{ buy: '買', sell: '賣', cashDiv: '股息', stockDiv: '配股' }[s]} ${n} 筆`).join('・');
      return `<div class="day-group"><h3><span>${monthText(m)}</span><span>${counts}</span></h3>
        <div class="card iv-month">${items.map(x => tradeRow(x, nameOf(x.stockId))).join('')}</div></div>`;
    }).join('') : '<p class="small muted">還沒有交易紀錄。</p>'}`;
}

// 單一個股的已實現損益明細（每一筆賣出一行），依月份分組，新的在上
function realizedHtml(p, errNote) {
  const row = p.rows.find(r => r.id === onlyStock);
  const list = [...(row?.st.realized || [])].sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : b.tradeId - a.tradeId);
  const total = list.reduce((s, x) => s + x.pnl, 0);
  const groups = {};
  for (const x of list) (groups[x.date.slice(0, 7)] ||= []).push(x);
  return `
    <div class="card row between" style="margin-bottom:8px">
      <div><strong>${esc(onlyStock)} ${esc(row?.sec.name || '')}</strong>
        <div class="small muted">已實現損益明細，共 ${list.length} 筆，合計 ${signed(total)}</div>
        ${row?.ret.dividends ? `<div class="small muted">現金股利另計：${signed(row.ret.dividends)}</div>` : ''}</div>
      <button class="btn sm" style="white-space:nowrap" id="iv-back-hold">回到持股</button></div>
    ${errNote}
    <p class="small muted" style="margin:0 4px 4px">每一筆賣出：賣出淨收（扣手續費、證交稅）減掉這些股數的買進成本（先進先出）。點一筆可以編輯那筆賣出。</p>
    ${list.length ? Object.entries(groups).map(([m, items]) => {
      const sum = items.reduce((s, x) => s + x.pnl, 0);
      return `<div class="day-group"><h3><span>${monthText(m)}</span><span>${signed(sum)}</span></h3>
        <div class="card iv-month">${items.map(x => {
          const t = p.trades.find(y => y.id === x.tradeId);
          return `<button class="list-row iv-trade" data-id="${Number(x.tradeId)}">
            <div class="grow" style="text-align:left">
              <div>${esc(x.date)} 賣 ${shareText(x.shares)}${t ? ` @ ${esc(String(t.price))}` : ''}</div>
              <div class="small muted">淨收 ${yuan(x.proceeds)}・成本 ${yuan(x.cost)}</div>
            </div>
            <div style="text-align:right">${signed(x.pnl)}<div class="small">${pct(x.pnl, x.cost)}</div></div>
          </button>`;
        }).join('')}</div></div>`;
    }).join('') : '<p class="small muted">這檔還沒有賣出紀錄。</p>'}`;
}

async function doRefresh(root, force) {
  // 已經在抓了：手動按的話等這次抓完再補抓一次，不同時跑兩個
  if (refreshing) { if (force) pendingRefresh = true; return; }
  refreshing = true;
  pendingRefresh = false;
  let res;
  try {
    await renderInvest(root, { skipRefresh: true }); // 先重畫：停用「更新價格」、顯示抓價中
    res = await refreshPrices({ force });
  } catch (e) {
    res = { error: 'server', changed: false };
  } finally {
    refreshing = false;
  }
  lastRefresh = res;
  if (force && !res.error && !res.tokenRejected) toast(res.changed ? '已更新收盤價' : '沒有新的收盤價');
  // 使用者已經切到別的分頁就不重畫
  if (location.hash === '#/invest' && root.isConnected) await renderInvest(root, { skipRefresh: true }).catch(e => console.warn('畫面更新失敗', e?.message));
  // 抓價期間新增了股票：再補抓一次（10 分鐘內抓過的會自動略過）
  if (pendingRefresh && location.hash === '#/invest' && root.isConnected) await doRefresh(root, false);
}

// 單一個股的明細：市價、成本、報酬、剩餘批次，以及另開一頁的已實現與交易明細
function showHolding(r, p, go) {
  if (!r) return;
  const lots = r.st.lots.filter(l => l.left > 0);
  const ret = r.ret;
  const nTrades = p.trades.filter(x => x.stockId === r.id).length;
  openModal(`
    <h2 style="font-size:1.1rem">${esc(r.id)} ${esc(r.sec.name)}</h2>
    ${r.shares === 0 ? `<p class="small muted">${r.st.realized.length ? '已經全部賣出。' : '目前沒有持股。'}</p>` : ''}
    ${r.splits.length ? `<p class="small txt-warn">⚠️ 目前持股買進後有${r.splits.map(s => `${esc(s.date)}「${esc(s.type)}」`).join('、')}，股數可能需調整，損益暫不可信。</p>` : ''}
    ${r.shares > 0 && !r.last ? '<p class="small txt-warn">查無價格：代號可能不正確，或 FinMind 還沒有資料。</p>' : ''}
    ${r.stale ? `<p class="small txt-warn">最新收盤價是 ${esc(r.last.date)}，超過 ${STALE_DAYS} 天沒有更新。</p>` : ''}
    ${r.val ? `<table class="items-table">
      <tr><td>目前市價（${esc(r.last.date)} 收盤）</td><td><strong>${esc(String(r.last.close))}</strong></td></tr>
      <tr><td>持有股數</td><td>${r.shares.toLocaleString()} 股</td></tr>
      <tr><td>平均成本（含買進手續費）</td><td>${(r.cost / r.shares).toFixed(2)}</td></tr>
      <tr><td>市值（市價 × 股數）</td><td>${yuan(r.val.value)}</td></tr>
      <tr><td>預估賣出手續費</td><td>${yuan(r.val.estFee)}</td></tr>
      <tr><td>預估證交稅</td><td>${yuan(r.val.estTax)}</td></tr>
      <tr><td>剩餘成本</td><td>${yuan(r.cost)}</td></tr>
      <tr><td>未實現損益</td><td>${signed(r.val.unrealized)}</td></tr>
      ${r.day ? `<tr><td>單日損益（${esc(r.day.prevDate)} → ${esc(r.day.date)}）</td><td>${signed(r.day.change)}</td></tr>` : ''}
    </table>` : ''}
    <h3 style="font-size:.95rem;margin:14px 0 4px">總報酬</h3>
    <table class="items-table">
      <tr><td>累計買進成本（含手續費）</td><td>${yuan(ret.invested)}</td></tr>
      <tr><td>已實現損益</td><td>${signed(ret.realized)}</td></tr>
      ${r.shares > 0 ? `<tr><td>未實現損益</td><td>${r.val ? signed(r.val.unrealized) : '查無價格，未計入'}</td></tr>` : ''}
      <tr><td>現金股利</td><td>${signed(ret.dividends)}</td></tr>
      <tr><td>總報酬（不含息）</td><td>${ret.known ? `${signed(ret.price)} ${rateText(ret.priceRate)}` : '—（查無價格）'}</td></tr>
      <tr><td><strong>總報酬（含息）</strong></td><td>${ret.known ? `<strong>${signed(ret.withDiv)}</strong> ${rateText(ret.withDivRate)}` : '—（查無價格）'}</td></tr>
    </table>
    ${lots.length ? `<h3 style="font-size:.95rem;margin:14px 0 4px">剩餘批次（先進先出）</h3>
      <table class="items-table">${lots.map(l => `<tr><td>${esc(l.date)} ${l.div ? '股票股利' : `@ ${esc(String(l.price))}`}</td><td>${l.left.toLocaleString()} / ${l.shares.toLocaleString()} 股・成本 ${yuan(l.cost * l.left / l.shares)}</td></tr>`).join('')}</table>` : ''}
    ${r.st.realized.length ? `<button class="btn block" style="margin-top:14px" id="iv-stock-realized">已實現損益明細（${r.st.realized.length} 筆，合計 ${signed(ret.realized)}）›</button>` : ''}
    <button class="btn block" style="margin-top:8px" id="iv-stock-trades">交易明細（含股利，${nTrades} 筆）›</button>
    <button class="btn block" style="margin-top:8px" id="iv-close">關閉</button>
  `);
  $('#iv-close').onclick = closeModal;
  // 另開一頁看這檔的全部紀錄
  $('#iv-stock-trades').onclick = () => { closeModal(); go('trades', r.id); };
  const rz = $('#iv-stock-realized');
  if (rz) rz.onclick = () => { closeModal(); go('realized', r.id); };
}

// 新增或編輯一筆紀錄（買進、賣出、現金股利、股票股利）
const isDiv = tr => tr?.side === 'cashDiv' || tr?.side === 'stockDiv';

function editTrade(tr, p, rerender) {
  const today = ymd();
  const v = x => x == null ? '' : esc(String(x));
  const box = openModal(`
    <h2 style="font-size:1.1rem">${tr ? '編輯紀錄' : '新增交易或股利'}</h2>
    <div class="seg" id="t-sides" style="margin-bottom:10px">${SIDES.map(s => `<button data-side="${s}">${SIDE_TEXT[s]}</button>`).join('')}</div>
    <div class="row iv-pair">
      <div class="field grow"><label id="t-date-l">日期</label><input id="t-date" type="date" max="${today}" value="${v(tr?.date || today)}"></div>
      <div class="field grow"><label>股票代號</label><input id="t-stock" autocapitalize="characters" autocomplete="off" maxlength="6" placeholder="2330" value="${v(tr?.stockId)}"></div>
    </div>
    <p class="small muted" id="t-name" style="margin:-6px 0 8px"></p>
    <div id="g-div">
      <div class="row iv-pair">
        <div class="field grow"><label id="t-exdate-l">除息日</label><input id="t-exdate" type="date" max="${today}" value="${isDiv(tr) ? v(tr.exDate) : ''}"></div>
        <div class="field grow"><label id="t-pershare-l">每股配息（元）</label><input id="t-pershare" inputmode="decimal" value="${isDiv(tr) ? v(tr.perShare) : ''}"></div>
      </div>
      <p class="small muted" id="t-divcalc" style="margin:-6px 0 8px"></p>
    </div>
    <div class="row iv-pair" id="g-shares">
      <div class="field grow"><label id="t-shares-l">股數（1 張 = 1000 股）</label><input id="t-shares" inputmode="numeric" value="${tr && tr.side !== 'cashDiv' ? v(tr.shares) : ''}"></div>
      <div class="field grow" id="t-price-f"><label>成交價</label><input id="t-price" inputmode="decimal" value="${tr && (tr.side === 'buy' || tr.side === 'sell') ? v(tr.price) : ''}"></div>
    </div>
    <div id="g-fees">
      <div class="row iv-pair">
        <div class="field grow"><label>手續費</label><input id="t-fee" inputmode="decimal" value="${tr && (tr.side === 'buy' || tr.side === 'sell') ? v(tr.fee) : ''}"></div>
        <div class="field grow" id="t-tax-f"><label>證交稅</label><input id="t-tax" inputmode="decimal" value="${tr && tr.side === 'sell' ? v(tr.tax) : ''}"></div>
      </div>
      <p class="small muted" style="margin:-6px 0 8px">手續費、稅會自動試算（不含當沖稅率、債券 ETF 免稅），可依券商對帳單修改。<button class="linkish" id="t-recalc">重新試算</button></p>
    </div>
    <div id="g-amount">
      <div class="row iv-pair">
        <div class="field grow"><label>匯費</label><input id="t-divfee" inputmode="numeric" value="${tr?.side === 'cashDiv' ? v(tr.transferFee) : DIV_DEFAULTS.transferFee}"></div>
        <div class="field grow"><label>實收金額</label><input id="t-amount" inputmode="decimal" value="${tr?.side === 'cashDiv' ? v(tr.amount) : ''}"></div>
      </div>
      <p class="small muted" style="margin:-6px 0 8px">實收金額會自動試算，請對照存摺或券商通知修改；報酬率以實收金額計算。同時配股時補充保費可能不同，以實際入帳為準。<button class="linkish" id="t-divrecalc">重新試算</button></p>
    </div>
    <p class="small muted" id="g-stockdiv-hint" style="margin:-6px 0 8px">配發股數會自動試算，請對照集保或券商通知修改。配股的成本算 0，會拉低平均成本；之後賣出時一樣依先進先出扣用。<button class="linkish" id="t-sdrecalc">重新試算</button></p>
    <div class="field"><label>備註</label><input id="t-note" maxlength="40" value="${v(tr?.note)}"></div>
    <div class="row"><button class="btn grow" id="t-cancel">取消</button><button class="btn primary grow" id="t-save">儲存</button></div>
    ${tr ? '<button class="btn danger block" style="margin-top:8px" id="t-del">刪除這筆</button>' : ''}
  `);
  let side = SIDES.includes(tr?.side) ? tr.side : 'buy';
  let kind = guessKind(normStockId(tr?.stockId));
  // 編輯舊的買賣紀錄時保留原本的費用；使用者手改過就不再自動覆蓋。
  // 原本是股利、改成買賣時欄位是空的，要自動試算。
  let feeDirty = tr?.side === 'buy' || tr?.side === 'sell', taxDirty = tr?.side === 'sell';
  // 編輯舊的股利時保留原本的實收金額／配發股數；使用者手改過也不再自動覆蓋
  let amountDirty = tr?.side === 'cashDiv', sharesDirty = tr?.side === 'stockDiv';
  let savedTax = null; // 從賣出切到其他種類時暫存原本的證交稅，切回賣出時還原
  const memo = {};     // 各種類填過的股數、每股金額（切換種類時暫存）
  const num = id => parseNum($(id, box).value);
  // 股利試算。現金：除息日前的持股 × 每股配息 − 補充保費 − 匯費；股票：除權日前的持股 × 每股配股 ÷ 面額 10 元
  // 試算不出來（欄位不完整、除息前沒有持股）時，把之前自動填的結果清掉，免得存成錯的數字
  const divCalc = (force = false) => {
    if (side !== 'cashDiv' && side !== 'stockDiv') return;
    const cash = side === 'cashDiv';
    const out = $('#t-divcalc', box);
    const target = $(cash ? '#t-amount' : '#t-shares', box);
    const fill = val => {
      if (!force && (cash ? amountDirty : sharesDirty)) return;
      target.value = val || '';
      if (cash) amountDirty = false; else sharesDirty = false;
    };
    const ex = cash ? '除息' : '除權';
    const id = normStockId($('#t-stock', box).value), exDate = $('#t-exdate', box).value, ps = num('#t-pershare');
    if (!/^[0-9A-Z]{4,6}$/.test(id) || !exDate || !(ps > 0)) {
      out.textContent = cash ? '填股票代號、除息日與每股配息，會自動試算實收金額。' : '填股票代號、除權日與每股配股（元），會自動試算配發股數。';
      return fill('');
    }
    const shares = sharesBefore(p.trades.filter(x => x.id !== tr?.id), id, exDate);
    if (!shares) {
      out.textContent = `${ex}日前沒有這檔的持股紀錄（${ex}日當天或之後才買的不能領），請確認日期或先補輸入買進紀錄。`;
      return fill('');
    }
    if (cash) {
      const fee = num('#t-divfee');
      const est = dividendEstimate(shares, ps, { ...DIV_DEFAULTS, transferFee: Number.isFinite(fee) ? fee : 0 });
      out.textContent = `除息前持有 ${shares.toLocaleString()} 股 × ${ps} 元 = 股利 ${money(est.gross)}`
        + `${est.nhi ? `，補充保費 −${money(est.nhi)}` : '（未滿 2 萬元不扣補充保費）'}${est.fee ? `，匯費 −${money(est.fee)}` : ''}，試算實收 ${money(est.net)}`;
      return fill(est.net);
    }
    const est = stockDivEstimate(shares, ps);
    out.textContent = `除權前持有 ${shares.toLocaleString()} 股 × ${ps} 元 ÷ 面額 10 元 = 配股 ${est.shares.toLocaleString()} 股`
      + (est.fraction ? `（另有 ${est.fraction} 股零股，一般按面額折發現金${est.cash ? `約 ${money(est.cash)}` : '（不到 1 元）'}，不另外記）` : '');
    fill(est.shares);
  };
  const recalc = (force = false) => {
    if (side !== 'buy' && side !== 'sell') return;
    const amount = num('#t-shares') * num('#t-price');
    if (!(amount > 0)) return;
    if (force || !feeDirty) $('#t-fee', box).value = calcFee(amount, p.cfg);
    if (force || !taxDirty) $('#t-tax', box).value = side === 'sell' ? calcTax(amount, kind) : 0;
  };
  const setSide = s => {
    const prev = side;
    side = s;
    const trade = s === 'buy' || s === 'sell';
    const div = s === 'cashDiv' || s === 'stockDiv';
    // 每種紀錄各自記住填過的股數與每股金額：誤點別的種類再點回來，原本填的不會不見
    if (prev !== s) {
      const ps = $('#t-pershare', box), sh = $('#t-shares', box);
      memo[prev] = { ps: ps.value, sh: sh.value, shDirty: sharesDirty };
      const m = memo[s];
      if (m) { ps.value = m.ps; sh.value = m.sh; sharesDirty = m.shDirty; }
      // 現金股利和股票股利的「每股」意思不同（配息 vs 配股），第一次切過去時清掉
      else if (div && (prev === 'cashDiv' || prev === 'stockDiv')) ps.value = '';
    }
    if (prev === 'sell' && s !== 'sell') savedTax = { value: $('#t-tax', box).value, dirty: taxDirty };
    if (s === 'sell' && prev !== 'sell' && savedTax) { $('#t-tax', box).value = savedTax.value; taxDirty = savedTax.dirty; }
    $$('[data-side]', box).forEach(b => b.classList.toggle('on', b.dataset.side === s));
    $('#g-div', box).hidden = !div;
    $('#t-exdate-l', box).textContent = s === 'stockDiv' ? '除權日' : '除息日';
    $('#t-pershare-l', box).textContent = s === 'stockDiv' ? '每股配股（元）' : '每股配息（元）';
    $('#g-shares', box).hidden = s === 'cashDiv';
    $('#t-price-f', box).style.visibility = trade ? '' : 'hidden';
    $('#g-fees', box).hidden = !trade;
    $('#g-amount', box).hidden = s !== 'cashDiv';
    $('#g-stockdiv-hint', box).hidden = s !== 'stockDiv';
    $('#t-shares-l', box).textContent = s === 'stockDiv' ? '配發股數（股）' : '股數（1 張 = 1000 股）';
    $('#t-date-l', box).textContent = { buy: '成交日', sell: '成交日', cashDiv: '入帳日', stockDiv: '配股日' }[s];
    $('#t-tax-f', box).style.visibility = s === 'sell' ? '' : 'hidden';
    if (s === 'buy') $('#t-tax', box).value = 0;
    recalc();
    divCalc();
  };
  $$('[data-side]', box).forEach(b => b.onclick = () => setSide(b.dataset.side));
  setSide(side);
  $('#t-fee', box).oninput = () => { feeDirty = true; };
  $('#t-tax', box).oninput = () => { taxDirty = true; };
  $('#t-shares', box).oninput = () => { if (side === 'stockDiv') sharesDirty = true; recalc(); };
  $('#t-price', box).oninput = () => recalc();
  $('#t-recalc', box).onclick = () => { feeDirty = taxDirty = false; recalc(true); };
  $('#t-exdate', box).onchange = $('#t-pershare', box).oninput = $('#t-divfee', box).oninput = () => divCalc();
  $('#t-amount', box).oninput = () => { amountDirty = true; };
  $('#t-divrecalc', box).onclick = $('#t-sdrecalc', box).onclick = () => divCalc(true);

  let lookupSeq = 0;
  const lookup = async () => {
    const id = normStockId($('#t-stock', box).value);
    const nameEl = $('#t-name', box);
    if (!/^[0-9A-Z]{4,6}$/.test(id)) { nameEl.textContent = ''; return; }
    kind = guessKind(id); // 查不到時不能沿用上一個代號的類別
    const seq = ++lookupSeq;
    nameEl.textContent = '查詢名稱中…';
    recalc();
    const sec = await lookupSecurity(id).catch(() => null);
    if (seq !== lookupSeq) return;
    if (sec?.notFound) nameEl.textContent = 'FinMind 查無這個代號，請確認是否輸入正確';
    else if (sec) { nameEl.textContent = `${sec.name}（${sec.kind === 'etf' ? 'ETF，證交稅 0.1%' : '股票，證交稅 0.3%'}）`; kind = sec.kind; recalc(); }
    else nameEl.textContent = `暫時查不到名稱（${kind === 'etf' ? '先當作 ETF' : '先當作股票'}計算證交稅）`;
  };
  $('#t-stock', box).onchange = () => { lookup(); divCalc(); };
  if (tr) lookup();

  setBackdropGuard(() => confirm('放棄這筆紀錄的輸入？'));
  $('#t-cancel', box).onclick = closeModal;
  const saveBtn = $('#t-save', box);
  saveBtn.onclick = async () => {
    if (saveBtn.disabled) return;
    const base = { ...(tr || {}), date: $('#t-date', box).value, stockId: normStockId($('#t-stock', box).value), side, note: $('#t-note', box).value };
    for (const k of ['amount', 'exDate', 'perShare', 'transferFee']) delete base[k];
    // 選填欄位：空白就不存；有填但格式不對會被 tradeProblem 擋下
    const opt = id => $(id, box).value.trim() ? num(id) : undefined;
    const divInfo = { exDate: $('#t-exdate', box).value || undefined, perShare: opt('#t-pershare') };
    const rec = side === 'cashDiv' ? { ...base, ...divInfo, amount: num('#t-amount'), transferFee: opt('#t-divfee') }
      : side === 'stockDiv' ? { ...base, ...divInfo, shares: num('#t-shares') }
      : { ...base, shares: num('#t-shares'), price: num('#t-price'), fee: num('#t-fee'), tax: side === 'sell' ? num('#t-tax') : 0 };
    const why = tradeProblem(rec, today);
    if (why) return toast(why, 'warn');
    // 存檔期間停用按鈕：連點兩下不會存成兩筆
    saveBtn.disabled = true;
    try { await saveTrade(rec); }
    catch (err) { saveBtn.disabled = false; return alert(`沒有存檔：${err.message || err.name}`); }
    await ensureSecurity(rec.stockId).catch(() => {}); // 失敗也沒關係，打開投資頁補抓時會再建
    if (refreshing) pendingRefresh = true;
    closeModal();
    toast('已儲存');
    rerender();
  };
  const del = $('#t-del', box);
  if (del) del.onclick = async () => {
    if (del.disabled) return;
    const what = tr.side === 'cashDiv' ? `現金股利 ${yuan(tr.amount)}` : `${SIDE_TEXT[tr.side] || ''} ${tr.shares.toLocaleString()} 股`;
    if (!confirm(`刪除 ${tr.date} ${tr.stockId} ${what}？`)) return;
    del.disabled = true;
    try { await deleteTrade(tr.id); }
    catch (err) { del.disabled = false; return alert(`沒有刪除：${err.message || err.name}`); }
    closeModal();
    toast('已刪除');
    rerender();
  };
}
