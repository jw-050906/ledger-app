// 「投資」分頁：總覽、持股、交易紀錄。價格來自 FinMind 每日收盤價（不是盤中即時價）
import { db } from '../db.js';
import { $, $$, esc, money, toast, ymd, openModal, closeModal, setBackdropGuard } from '../util.js';
import {
  runFifo, holdingOf, valuation, dayChange, isStale, splitsAfter, realizedSum, calcFee, calcTax,
  guessKind, normStockId, tradeProblem, oversellText, STALE_DAYS,
} from '../invest-calc.js';
import { getFeeConfig, saveTrade, deleteTrade, ensureSecurity, pricesOf, refreshPrices, lookupSecurity } from '../invest.js';
import { ERROR_TEXT } from '../finmind.js';

// 金額顯示四捨五入到整數元（正負對稱）
const yuan = v => money(Math.sign(v) * Math.round(Math.abs(v)));
// 台股慣例：紅漲綠跌
const rnd = v => Math.sign(v) * Math.round(Math.abs(v));
const plCls = v => rnd(v) > 0 ? 'pl-up' : rnd(v) < 0 ? 'pl-down' : '';
const signed = v => `<span class="${plCls(v)}">${rnd(v) > 0 ? '+' : ''}${yuan(v)}</span>`;
const pct = (v, base) => base > 0 ? `<span class="${plCls(v)}">${v > 0 ? '+' : ''}${(v / base * 100).toFixed(2)}%</span>` : '';
const shareText = n => `${n.toLocaleString()} 股`;

let lastRefresh = null;  // 這次開啟投資頁的抓價結果（錯誤提示用）
let refreshing = false;
let tab = 'hold';        // 'hold' 總覽與持股、'trades' 交易紀錄
let onlyStock = '';      // 交易紀錄只看這個代號（空字串 = 全部）

// 組出畫面要的資料：每檔持股的成本、市值、損益與警示
async function loadPortfolio(today) {
  const [trades, cfg, secList] = await Promise.all([db.all('investTrades'), getFeeConfig(), db.all('securities')]);
  const secs = new Map(secList.map(s => [s.stockId, s]));
  const { stocks, error } = runFifo(trades);
  const firstDate = new Map();
  for (const t of trades) if (!firstDate.has(t.stockId) || t.date < firstDate.get(t.stockId)) firstDate.set(t.stockId, t.date);
  const rows = [];
  for (const [id, st] of stocks) {
    const h = holdingOf(st);
    const sec = secs.get(id) || { stockId: id, name: '', kind: guessKind(id) };
    const row = { id, sec, st, ...h, splits: splitsAfter(sec.splits, firstDate.get(id)) };
    if (h.shares > 0) {
      const prices = await pricesOf(id);
      row.last = prices.at(-1) || null;
      if (row.last) {
        row.stale = isStale(row.last.date, today);
        row.val = valuation(h, row.last.close, sec.kind, cfg);
        row.day = row.stale ? null : dayChange(h.shares, prices, trades.filter(t => t.stockId === id));
      }
    }
    rows.push(row);
  }
  const held = rows.filter(r => r.shares > 0);
  const priced = held.filter(r => r.val);
  const sum = f => priced.reduce((s, r) => s + f(r), 0);
  const totals = {
    value: sum(r => r.val.value), pricedCost: sum(r => r.cost), unrealized: sum(r => r.val.unrealized), unrealizedGross: sum(r => r.val.unrealizedGross),
    cost: held.reduce((s, r) => s + r.cost, 0), missing: held.length - priced.length,
    realizedYear: realizedSum(stocks, today.slice(0, 4)), realizedAll: realizedSum(stocks),
    day: held.reduce((s, r) => s + (r.day?.change || 0), 0), dayCount: held.filter(r => r.day).length,
    priceDate: priced.map(r => r.last.date).sort().at(-1) || '',
    dayDate: held.map(r => r.day?.date).filter(Boolean).sort().at(-1) || '',
  };
  return { trades, rows, held, totals, error, cfg };
}

export async function renderInvest(root, { skipRefresh = false } = {}) {
  const today = ymd();
  const p = await loadPortfolio(today);
  const token = await db.getSetting('finmindToken', '');
  const t = p.totals;
  const notes = [];
  if (p.error) notes.push(`<p class="small txt-over">⚠️ 紀錄有超賣：${esc(oversellText(p.error))}。請修正這筆紀錄，損益暫不可信。</p>`);
  if (lastRefresh?.error) notes.push(`<p class="small txt-warn">⚠️ ${esc(ERROR_TEXT[lastRefresh.error] || ERROR_TEXT.server)}</p>`);
  if (lastRefresh?.tokenRejected) notes.push(`<p class="small txt-warn">⚠️ ${esc(ERROR_TEXT.token)}（這次先用未登入的額度抓價）</p>`);
  if (refreshing) notes.push('<p class="small muted">更新收盤價中…</p>');

  const tabs = `<div class="seg" style="margin-bottom:12px">
      <button data-tab="hold" class="${tab === 'hold' ? 'on' : ''}">總覽與持股</button>
      <button data-tab="trades" class="${tab === 'trades' ? 'on' : ''}">交易紀錄${p.trades.length ? `（${p.trades.length}）` : ''}</button>
    </div>`;
  root.innerHTML = tab === 'trades' ? tabs + tradesHtml(p, p.error ? notes.slice(0, 1) : [])
    : tab === 'realized' ? tabs + realizedHtml(p) : `
    ${tabs}
    <div class="card">
      <div class="row between"><h2>📈 投資總覽</h2><button class="btn sm" id="iv-refresh" ${refreshing ? 'disabled' : ''}>更新價格</button></div>
      ${notes.join('')}
      ${p.held.length ? `
        <div class="kpis iv-kpis">
          <div class="kpi"><div class="l">總市值</div><div class="v">${yuan(t.value)}</div></div>
          <div class="kpi"><div class="l">總成本</div><div class="v">${yuan(t.cost)}</div></div>
          <div class="kpi"><div class="l">${!t.dayDate || t.dayDate === today ? '今日損益' : `最近交易日損益（${esc(t.dayDate.slice(5))}）`}</div><div class="v">${t.dayCount ? signed(t.day) : '—'}</div></div>
        </div>
        <div class="row between"><span class="small muted">未實現損益（扣預估賣出費稅）</span>
          <span><strong>${signed(t.unrealized)}</strong> <span class="small">${pct(t.unrealized, t.pricedCost)}</span></span></div>
        <div class="row between"><span class="small muted">未扣費稅（對照券商 App）</span><span class="small">${signed(t.unrealizedGross)}</span></div>
        ${t.missing ? `<p class="small txt-warn">有 ${t.missing} 檔查無價格，沒有算進市值與未實現損益</p>` : ''}
      ` : '<p class="small muted">還沒有持股。按「＋ 新增交易」輸入買進紀錄。</p>'}
      <div class="row between" style="margin-top:6px"><span class="small muted">今年已實現損益</span><span>${signed(t.realizedYear)}</span></div>
      <div class="row between"><span class="small muted">累計已實現損益</span><span>${signed(t.realizedAll)}</span></div>
      <p class="small muted" style="margin-top:6px">價格為每日收盤價${t.priceDate ? `，資料日期 ${esc(t.priceDate)}` : ''}。${token ? '' : '未設定 FinMind token，查詢額度較少（可到設定填入）。'}</p>
    </div>

    <div class="card">
      <div class="row between"><h2>持股</h2><button class="btn sm primary" id="iv-add">＋ 新增交易</button></div>
      ${p.held.map(r => `<button class="list-row iv-hold" data-stock="${esc(r.id)}">
        <div class="grow" style="text-align:left">
          <div><strong>${esc(r.id)}</strong> ${esc(r.sec.name)} ${r.splits.length || r.stale || !r.last ? '⚠️' : ''}</div>
          <div class="small muted">${shareText(r.shares)}・均價 ${(r.cost / r.shares).toFixed(2)}（僅供參考）</div>
          <div class="small muted">${r.last ? `市價 <strong>${r.last.close}</strong>（${esc(r.last.date)} 收盤${r.stale ? '，<span class="txt-warn">可能過期</span>' : ''}）` : '<span class="txt-warn">查無價格</span>'}</div>
          ${r.splits.length ? '<div class="small txt-warn">股數可能需調整，損益暫不可信</div>' : ''}
        </div>
        <div style="text-align:right">
          <div>${r.val ? yuan(r.val.value) : '—'}</div>
          <div class="small">${r.val ? signed(r.val.unrealized) : ''}</div>
          <div class="small">${r.val ? pct(r.val.unrealized, r.cost) : ''}</div>
        </div></button>`).join('')}
    </div>
    <p class="small muted" style="text-align:center">已實現損益採先進先出（FIFO）。股利、分割與減資 v1 尚未自動處理。</p>
  `;

  const rerender = opts => renderInvest(root, opts);
  const add = $('#iv-add', root);
  if (add) add.onclick = () => editTrade(null, p, rerender);
  $$('.iv-trade', root).forEach(b => b.onclick = () => editTrade(p.trades.find(x => x.id === Number(b.dataset.id)), p, rerender));
  $$('.iv-hold', root).forEach(b => b.onclick = () => showHolding(p.rows.find(r => r.id === b.dataset.stock), p, rerender));
  $$('[data-tab]', root).forEach(b => b.onclick = () => { tab = b.dataset.tab; onlyStock = ''; rerender({ skipRefresh: true }); scrollTo(0, 0); });
  const all = $('#iv-all-trades', root);
  if (all) all.onclick = () => { onlyStock = ''; rerender({ skipRefresh: true }); };
  const back = $('#iv-back-hold', root);
  if (back) back.onclick = () => { tab = 'hold'; onlyStock = ''; rerender({ skipRefresh: true }); scrollTo(0, 0); };
  const rf = $('#iv-refresh', root);
  if (rf) rf.onclick = () => doRefresh(root, true).catch(e => console.warn('更新收盤價失敗', e?.message));

  if (!skipRefresh && !refreshing) doRefresh(root, false).catch(e => console.warn('更新收盤價失敗', e?.message));
}

// 交易日期新的在上；同一天後輸入的在上
const byDateDesc = (a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id;

function tradeRow(x, name) {
  return `<button class="list-row iv-trade" data-id="${x.id}">
    <div class="grow" style="text-align:left">
      <div><span class="iv-side ${x.side}">${x.side === 'buy' ? '買' : '賣'}</span> <strong>${esc(x.stockId)}</strong> ${esc(name || '')}</div>
      <div class="small muted">${esc(x.date)}・${shareText(x.shares)} @ ${x.price}${x.note ? `・${esc(x.note)}` : ''}</div>
    </div>
    <div class="small" style="text-align:right">${yuan(x.shares * x.price)}<div class="muted">費 ${yuan(x.fee)}${x.side === 'sell' ? `・稅 ${yuan(x.tax)}` : ''}</div></div>
  </button>`;
}

// 「交易紀錄」分頁：依月份分組，新的在上
function tradesHtml(p, notes) {
  const nameOf = id => p.rows.find(r => r.id === id)?.sec.name;
  const list = onlyStock ? p.trades.filter(x => x.stockId === onlyStock) : p.trades;
  const groups = {};
  for (const x of [...list].sort(byDateDesc)) (groups[x.date.slice(0, 7)] ||= []).push(x);
  return `
    ${onlyStock ? `<div class="card row between" style="margin-bottom:8px">
      <div><strong>${esc(onlyStock)} ${esc(nameOf(onlyStock) || '')}</strong><div class="small muted">買賣明細，共 ${list.length} 筆</div></div>
      <button class="btn sm" style="white-space:nowrap" id="iv-all-trades">看全部個股</button></div>` : ''}
    <div class="row between" style="margin-bottom:4px"><span class="small muted">點一筆可以編輯或刪除</span>
      <button class="btn sm primary" id="iv-add">＋ 新增交易</button></div>
    ${notes.join('')}
    ${list.length ? Object.entries(groups).map(([m, list]) => {
      const buy = list.filter(x => x.side === 'buy').length, sell = list.length - buy;
      return `<div class="day-group"><h3><span>${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月</span><span>${[buy && `買 ${buy} 筆`, sell && `賣 ${sell} 筆`].filter(Boolean).join('・')}</span></h3>
        <div class="card iv-month">${list.map(x => tradeRow(x, nameOf(x.stockId))).join('')}</div></div>`;
    }).join('') : '<p class="small muted">還沒有交易紀錄。</p>'}`;
}

// 單一個股的已實現損益明細（每一筆賣出一行），依月份分組，新的在上
function realizedHtml(p) {
  const row = p.rows.find(r => r.id === onlyStock);
  const list = [...(row?.st.realized || [])].sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : b.tradeId - a.tradeId);
  const total = list.reduce((s, x) => s + x.pnl, 0);
  const groups = {};
  for (const x of list) (groups[x.date.slice(0, 7)] ||= []).push(x);
  return `
    <div class="card row between" style="margin-bottom:8px">
      <div><strong>${esc(onlyStock)} ${esc(row?.sec.name || '')}</strong>
        <div class="small muted">已實現損益明細，共 ${list.length} 筆，合計 ${signed(total)}</div></div>
      <button class="btn sm" style="white-space:nowrap" id="iv-back-hold">回到持股</button></div>
    <p class="small muted" style="margin:0 4px 4px">每一筆賣出：賣出淨收（扣手續費、證交稅）減掉這些股數的買進成本（先進先出）。點一筆可以編輯那筆賣出。</p>
    ${list.length ? Object.entries(groups).map(([m, items]) => {
      const sum = items.reduce((s, x) => s + x.pnl, 0);
      return `<div class="day-group"><h3><span>${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月</span><span>${signed(sum)}</span></h3>
        <div class="card iv-month">${items.map(x => {
          const t = p.trades.find(y => y.id === x.tradeId);
          return `<button class="list-row iv-trade" data-id="${x.tradeId}">
            <div class="grow" style="text-align:left">
              <div>${esc(x.date)} 賣 ${shareText(x.shares)}${t ? ` @ ${t.price}` : ''}</div>
              <div class="small muted">淨收 ${yuan(x.proceeds)}・成本 ${yuan(x.cost)}</div>
            </div>
            <div style="text-align:right">${signed(x.pnl)}<div class="small">${pct(x.pnl, x.cost)}</div></div>
          </button>`;
        }).join('')}</div></div>`;
    }).join('') : '<p class="small muted">這檔還沒有賣出紀錄。</p>'}`;
}

async function doRefresh(root, force) {
  refreshing = true;
  if (force) await renderInvest(root, { skipRefresh: true });
  let res;
  try { res = await refreshPrices({ force }); }
  catch (e) { res = { error: 'server', changed: false }; }
  finally { refreshing = false; }
  lastRefresh = res;
  if (force && !res.error && !res.tokenRejected) toast(res.changed ? '已更新收盤價' : '沒有新的收盤價');
  // 使用者已經切到別的分頁就不重畫
  if (location.hash === '#/invest' && root.isConnected) await renderInvest(root, { skipRefresh: true });
}

// 單一持股的 FIFO 批次明細與已實現紀錄
function showHolding(r, p, rerender) {
  const lots = r.st.lots.filter(l => l.left > 0);
  openModal(`
    <h2 style="font-size:1.1rem">${esc(r.id)} ${esc(r.sec.name)}</h2>
    ${r.splits.length ? `<p class="small txt-warn">⚠️ 第一筆交易後有${r.splits.map(s => `${esc(s.date)}「${esc(s.type)}」`).join('、')}，股數可能需調整，損益暫不可信。</p>` : ''}
    ${r.last ? '' : '<p class="small txt-warn">查無價格：代號可能不正確，或 FinMind 還沒有資料。</p>'}
    ${r.stale ? `<p class="small txt-warn">最新收盤價是 ${esc(r.last.date)}，超過 ${STALE_DAYS} 天沒有更新。</p>` : ''}
    ${r.val ? `<table class="items-table">
      <tr><td>目前市價（${esc(r.last.date)} 收盤）</td><td><strong>${r.last.close}</strong></td></tr>
      <tr><td>持有股數</td><td>${r.shares.toLocaleString()} 股</td></tr>
      <tr><td>平均成本（含買進手續費）</td><td>${(r.cost / r.shares).toFixed(2)}</td></tr>
      <tr><td>市值（市價 × 股數）</td><td>${yuan(r.val.value)}</td></tr>
      <tr><td>預估賣出手續費</td><td>${yuan(r.val.estFee)}</td></tr>
      <tr><td>預估證交稅</td><td>${yuan(r.val.estTax)}</td></tr>
      <tr><td>剩餘成本</td><td>${yuan(r.cost)}</td></tr>
      <tr><td>未實現損益</td><td>${signed(r.val.unrealized)}</td></tr>
      ${r.day ? `<tr><td>單日損益（${esc(r.day.prevDate)} → ${esc(r.day.date)}）</td><td>${signed(r.day.change)}</td></tr>` : ''}
    </table>` : ''}
    <h3 style="font-size:.95rem;margin:14px 0 4px">剩餘批次（先進先出）</h3>
    <table class="items-table">${lots.map(l => `<tr><td>${esc(l.date)} @ ${l.price}</td><td>${l.left.toLocaleString()} / ${l.shares.toLocaleString()} 股・成本 ${yuan(l.cost * l.left / l.shares)}</td></tr>`).join('')}</table>
    ${r.st.realized.length ? `<button class="btn block" style="margin-top:14px" id="iv-stock-realized">已實現損益明細（${r.st.realized.length} 筆，合計 ${signed(r.st.realized.reduce((s, x) => s + x.pnl, 0))}）›</button>` : ''}
    <button class="btn block" style="margin-top:8px" id="iv-stock-trades">買賣明細（${p.trades.filter(x => x.stockId === r.id).length} 筆）›</button>
    <button class="btn block" style="margin-top:8px" id="iv-close">關閉</button>
  `);
  $('#iv-close').onclick = closeModal;
  // 另開一頁看這檔的全部買賣
  $('#iv-stock-trades').onclick = () => { closeModal(); tab = 'trades'; onlyStock = r.id; rerender({ skipRefresh: true }); scrollTo(0, 0); };
  const rz = $('#iv-stock-realized');
  if (rz) rz.onclick = () => { closeModal(); tab = 'realized'; onlyStock = r.id; rerender({ skipRefresh: true }); scrollTo(0, 0); };
}

// 新增或編輯一筆交易
function editTrade(tr, p, rerender) {
  const today = ymd();
  const box = openModal(`
    <h2 style="font-size:1.1rem">${tr ? '編輯交易' : '新增交易'}</h2>
    <div class="seg" style="margin-bottom:10px"><button data-side="buy">買進</button><button data-side="sell">賣出</button></div>
    <div class="row">
      <div class="field grow"><label>日期</label><input id="t-date" type="date" max="${today}" value="${esc(tr?.date || today)}"></div>
      <div class="field grow"><label>股票代號</label><input id="t-stock" autocapitalize="characters" autocomplete="off" maxlength="6" placeholder="2330" value="${esc(tr?.stockId || '')}"></div>
    </div>
    <p class="small muted" id="t-name" style="margin:-6px 0 8px"></p>
    <div class="row">
      <div class="field grow"><label>股數（1 張 = 1000 股）</label><input id="t-shares" inputmode="numeric" value="${tr ? tr.shares : ''}"></div>
      <div class="field grow"><label>成交價</label><input id="t-price" inputmode="decimal" value="${tr ? tr.price : ''}"></div>
    </div>
    <div class="row">
      <div class="field grow"><label>手續費</label><input id="t-fee" inputmode="decimal" value="${tr ? tr.fee : ''}"></div>
      <div class="field grow" id="t-tax-f"><label>證交稅</label><input id="t-tax" inputmode="decimal" value="${tr ? tr.tax : ''}"></div>
    </div>
    <p class="small muted" style="margin:-6px 0 8px">手續費、稅會自動試算（不含當沖稅率、債券 ETF 免稅），可依券商對帳單修改。<button class="linkish" id="t-recalc">重新試算</button></p>
    <div class="field"><label>備註</label><input id="t-note" maxlength="40" value="${esc(tr?.note || '')}"></div>
    <div class="row"><button class="btn grow" id="t-cancel">取消</button><button class="btn primary grow" id="t-save">儲存</button></div>
    ${tr ? '<button class="btn danger block" style="margin-top:8px" id="t-del">刪除這筆</button>' : ''}
  `);
  let side = tr?.side || 'buy';
  let kind = guessKind(normStockId(tr?.stockId));
  // 編輯舊紀錄時保留原本的費用；使用者手改過就不再自動覆蓋
  let feeDirty = !!tr, taxDirty = !!tr;
  const num = id => { const v = $(id, box).value.trim(); return v === '' ? NaN : Number(v); };
  const recalc = (force = false) => {
    const amount = num('#t-shares') * num('#t-price');
    if (!(amount > 0)) return;
    if (force || !feeDirty) $('#t-fee', box).value = calcFee(amount, p.cfg);
    if (force || !taxDirty) $('#t-tax', box).value = side === 'sell' ? calcTax(amount, kind) : 0;
  };
  const setSide = s => {
    side = s;
    $$('[data-side]', box).forEach(b => b.classList.toggle('on', b.dataset.side === s));
    $('#t-tax-f', box).style.visibility = s === 'sell' ? '' : 'hidden';
    if (s === 'buy') { $('#t-tax', box).value = 0; taxDirty = false; }
    recalc();
  };
  $$('[data-side]', box).forEach(b => b.onclick = () => setSide(b.dataset.side));
  setSide(side);
  $('#t-fee', box).oninput = () => { feeDirty = true; };
  $('#t-tax', box).oninput = () => { taxDirty = true; };
  $('#t-shares', box).oninput = $('#t-price', box).oninput = () => recalc();
  $('#t-recalc', box).onclick = () => { feeDirty = taxDirty = false; recalc(true); };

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
  $('#t-stock', box).onchange = lookup;
  if (tr) lookup();

  setBackdropGuard(() => confirm('放棄這筆交易的輸入？'));
  $('#t-cancel', box).onclick = closeModal;
  $('#t-save', box).onclick = async () => {
    const rec = {
      ...(tr || {}), date: $('#t-date', box).value, stockId: normStockId($('#t-stock', box).value), side,
      shares: num('#t-shares'), price: num('#t-price'), fee: num('#t-fee'), tax: side === 'sell' ? num('#t-tax') : 0, note: $('#t-note', box).value,
    };
    const why = tradeProblem(rec, today);
    if (why) return toast(why, 'warn');
    try { await saveTrade(rec); }
    catch (err) { return alert(`沒有存檔：${err.message || err.name}`); }
    await ensureSecurity(rec.stockId).catch(() => {}); // 失敗也沒關係，打開投資頁補抓時會再建
    closeModal();
    toast('已儲存');
    rerender();
  };
  const del = $('#t-del', box);
  if (del) del.onclick = async () => {
    if (!confirm(`刪除 ${tr.date} ${tr.side === 'buy' ? '買進' : '賣出'} ${tr.stockId} ${tr.shares.toLocaleString()} 股？`)) return;
    try { await deleteTrade(tr.id); }
    catch (err) { return alert(`沒有刪除：${err.message || err.name}`); }
    closeModal();
    toast('已刪除');
    rerender();
  };
}
