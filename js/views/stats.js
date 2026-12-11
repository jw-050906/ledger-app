import { db } from '../db.js';
import { catMap } from '../categories.js';
import { $, $$, esc, money, ymd, parseYmd, addDays, monthRange, weekRange, yearRange } from '../util.js';
import { setListFilter } from './list.js';

const PALETTE = ['#2f6f5e', '#c4553a', '#d49a1c', '#4a78b5', '#8a5bb0', '#3f9c8f', '#b5687a', '#7a8b3a', '#5f6b75', '#c27c2c', '#9a9a9a'];
const state = { period: 'month', from: '', to: '', type: 'expense' };
let charts = [];

function rangeFor(p) {
  const now = new Date();
  if (p === 'week') return weekRange(now);
  if (p === 'month') return monthRange(now);
  if (p === 'lastmonth') return monthRange(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  if (p === 'year') return yearRange(now);
  return { from: state.from, to: state.to };
}

export async function renderStats(root) {
  if (!state.from) Object.assign(state, monthRange());
  if (state.period !== 'custom') Object.assign(state, rangeFor(state.period));
  const cats = await catMap();
  const txs = await db.txBetween(state.from, state.to);
  const exp = txs.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
  const inc = txs.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
  const sel = txs.filter(t => t.type === state.type);
  const selTotal = sel.reduce((s, t) => s + t.amount, 0);

  const byCat = {};
  for (const t of sel) byCat[t.categoryId] = (byCat[t.categoryId] || 0) + t.amount;
  const ranked = Object.entries(byCat).sort((a, b) => b[1] - a[1]);

  // 趨勢：區間 ≤ 62 天用每日，否則用每月
  const fromD = parseYmd(state.from), toD = parseYmd(state.to);
  const days = Math.round((toD - fromD) / 864e5) + 1;
  const byDay = days <= 62;
  const buckets = new Map();
  if (byDay) for (let d = fromD; d <= toD; d = addDays(d, 1)) buckets.set(ymd(d), 0);
  else for (let d = new Date(fromD.getFullYear(), fromD.getMonth(), 1); d <= toD; d = new Date(d.getFullYear(), d.getMonth() + 1, 1))
    buckets.set(ymd(d).slice(0, 7), 0);
  for (const t of sel) {
    const k = byDay ? t.date : t.date.slice(0, 7);
    if (buckets.has(k)) buckets.set(k, buckets.get(k) + t.amount);
  }
  const avgDay = days ? selTotal / days : 0;

  const P = [['week', '本週'], ['month', '本月'], ['lastmonth', '上月'], ['year', '今年'], ['custom', '自訂']];
  root.innerHTML = `
    <div class="seg" style="margin-bottom:10px">${P.map(([k, l]) => `<button data-p="${k}" class="${state.period === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="row" style="margin-bottom:10px">
      <input class="inp" type="date" id="from" value="${state.from}"> <span>～</span>
      <input class="inp" type="date" id="to" value="${state.to}">
    </div>
    <div class="kpis">
      <div class="kpi"><div class="l">支出</div><div class="v" style="color:var(--expense)">${money(exp)}</div></div>
      <div class="kpi"><div class="l">收入</div><div class="v" style="color:var(--income)">${money(inc)}</div></div>
      <div class="kpi"><div class="l">結餘</div><div class="v">${money(inc - exp)}</div></div>
    </div>
    <div class="seg" style="margin-bottom:10px">
      <button data-t="expense" class="${state.type === 'expense' ? 'on' : ''}">支出分析</button>
      <button data-t="income" class="${state.type === 'income' ? 'on' : ''}">收入分析</button>
    </div>
    ${sel.length ? `
    <div class="card"><h2>分類占比</h2><div class="chart-box"><canvas id="pie"></canvas></div></div>
    <div class="card"><h2>${byDay ? '每日' : '每月'}趨勢 <span class="small muted">（日均 ${money(Math.round(avgDay))}）</span></h2>
      <div class="chart-box"><canvas id="bar"></canvas></div></div>
    <div class="card"><h2>分類排行</h2>
      ${ranked.map(([cid, v], i) => `<div class="rank-row" data-cat="${esc(cid)}">
        <span class="dot" style="background:${PALETTE[i % PALETTE.length]}"></span>
        <span class="grow">${esc(cats[cid]?.icon || '❓')} ${esc(cats[cid]?.name || '未分類')}</span>
        <span class="small muted">${Math.round(v / selTotal * 100)}%</span>
        <strong style="min-width:84px;text-align:right">${money(v)}</strong> ›
      </div>`).join('')}
    </div>` : '<div class="empty">這段期間沒有紀錄</div>'}
  `;

  $$('[data-p]', root).forEach(b => b.onclick = () => { state.period = b.dataset.p; renderStats(root); });
  $$('[data-t]', root).forEach(b => b.onclick = () => { state.type = b.dataset.t; renderStats(root); });
  const onRange = () => {
    state.period = 'custom';
    state.from = $('#from', root).value || state.from;
    state.to = $('#to', root).value || state.to;
    if (state.from > state.to) [state.from, state.to] = [state.to, state.from];
    renderStats(root);
  };
  $('#from', root).onchange = onRange;
  $('#to', root).onchange = onRange;
  $$('[data-cat]', root).forEach(el => el.onclick = () => {
    setListFilter({ from: state.from, to: state.to, categoryId: el.dataset.cat });
    location.hash = '#/list';
  });

  charts.forEach(c => c.destroy()); charts = [];
  if (!sel.length || !window.Chart) return;
  const textColor = getComputedStyle(document.documentElement).getPropertyValue('--muted').trim();
  Chart.defaults.color = textColor;
  charts.push(new Chart($('#pie', root), {
    type: 'doughnut',
    data: {
      labels: ranked.map(([cid]) => cats[cid]?.name || '未分類'),
      datasets: [{ data: ranked.map(r => r[1]), backgroundColor: ranked.map((_, i) => PALETTE[i % PALETTE.length]), borderWidth: 0 }],
    },
    options: { maintainAspectRatio: false, cutout: '58%', plugins: { legend: { position: 'right' },
      tooltip: { callbacks: { label: c => ` ${c.label} ${money(c.raw)}（${Math.round(c.raw / selTotal * 100)}%）` } } } },
  }));
  const labels = [...buckets.keys()].map(k => byDay ? `${Number(k.slice(5, 7))}/${Number(k.slice(8))}` : `${Number(k.slice(5))}月`);
  charts.push(new Chart($('#bar', root), {
    type: 'bar',
    data: { labels, datasets: [{ data: [...buckets.values()], backgroundColor: state.type === 'expense' ? '#c4553a' : '#2f7a4a', borderRadius: 4 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false },
      tooltip: { callbacks: { label: c => money(c.raw) } } },
      scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { callback: v => money(v) } } } },
  }));
}
