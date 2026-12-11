import { db } from '../db.js';
import { catMap } from '../categories.js';
import { $, esc, money, monthRange, dayLabel } from '../util.js';
import { openTxEditor } from './tx-form.js';

const state = { month: new Date(), q: '', categoryId: '' };

// 從統計頁下鑽用
export function setListFilter({ month, categoryId }) {
  if (month) state.month = month;
  state.categoryId = categoryId || '';
}

export async function renderList(root) {
  const { from, to } = monthRange(state.month);
  const cats = await catMap();
  let txs = await db.txBetween(from, to);
  const q = state.q.trim().toLowerCase();
  if (q) txs = txs.filter(t => [t.note, t.store, cats[t.categoryId]?.name, ...(t.items || []).map(i => i.name)]
    .join(' ').toLowerCase().includes(q));
  if (state.categoryId) txs = txs.filter(t => t.categoryId === state.categoryId);
  txs.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);

  const groups = {};
  for (const t of txs) (groups[t.date] ||= []).push(t);
  const exp = txs.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
  const inc = txs.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
  const m = state.month;

  root.innerHTML = `
    <div class="row between" style="margin-bottom:10px">
      <button class="btn sm" id="prev">‹</button>
      <strong>${m.getFullYear()} 年 ${m.getMonth() + 1} 月</strong>
      <button class="btn sm" id="next">›</button>
    </div>
    <input class="inp" id="q" placeholder="🔍 搜尋備註、店家、品項" value="${esc(state.q)}">
    ${state.categoryId ? `<p class="small">篩選：${esc(cats[state.categoryId]?.icon)} ${esc(cats[state.categoryId]?.name)}
      <button class="btn sm" id="clear-cat">清除</button></p>` : ''}
    <div class="kpis" style="margin-top:10px">
      <div class="kpi"><div class="l">支出</div><div class="v" style="color:var(--expense)">${money(exp)}</div></div>
      <div class="kpi"><div class="l">收入</div><div class="v" style="color:var(--income)">${money(inc)}</div></div>
      <div class="kpi"><div class="l">結餘</div><div class="v">${money(inc - exp)}</div></div>
    </div>
    ${txs.length ? Object.entries(groups).map(([d, list]) => {
      const dayExp = list.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
      return `<div class="day-group"><h3><span>${dayLabel(d)}</span><span>${dayExp ? '支出 ' + money(dayExp) : ''}</span></h3>
        <div>${list.map(t => {
          const c = cats[t.categoryId] || { icon: '❓', name: '未分類' };
          const sub = [t.store, t.note].filter(Boolean).join('・') || (t.items?.map(i => i.name).join('、') ?? '');
          const badge = ({ qr: '<span class="badge">發票</span>', ai: '<span class="badge">AI</span>',
            recurring: '<span class="badge">固定</span>' }[t.source] || '') + (t.photoCount ? ` <span class="small">📎${esc(t.photoCount)}</span>` : '');
          return `<div class="tx" data-id="${esc(t.id)}">
            <div class="ic">${esc(c.icon)}</div>
            <div class="main"><div class="t">${esc(c.name)}${badge}</div><div class="s">${esc(sub)}</div></div>
            <div class="amt ${t.type}">${t.type === 'expense' ? '-' : '+'}${money(t.amount).slice(1)}</div>
          </div>`;
        }).join('')}</div></div>`;
    }).join('') : '<div class="empty">這個月還沒有紀錄</div>'}
  `;

  $('#prev', root).onclick = () => { state.month = new Date(m.getFullYear(), m.getMonth() - 1, 1); renderList(root); };
  $('#next', root).onclick = () => { state.month = new Date(m.getFullYear(), m.getMonth() + 1, 1); renderList(root); };
  const qEl = $('#q', root);
  let timer;
  qEl.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { state.q = qEl.value; renderList(root).then(() => {
    const n = $('#q', root); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 250); };
  const cc = $('#clear-cat', root);
  if (cc) cc.onclick = () => { state.categoryId = ''; renderList(root); };
  root.querySelectorAll('.tx').forEach(el => el.onclick = async () => {
    const t = await db.get('transactions', Number(el.dataset.id));
    openTxEditor(t, { title: '編輯紀錄', onSaved: () => renderList(root) });
  });
}
