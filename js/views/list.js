import { db } from '../db.js';
import { catMap, catIcon } from '../categories.js';
import { $, esc, money, monthRange, parseYmd, dayLabel } from '../util.js';
import { openTxEditor } from './tx-form.js';
import { accMap, chMap, payLabel } from '../accounts.js';

// range：從統計頁點進來時的日期區間（例如「今年」），null 表示一般的單月檢視
const state = { month: new Date(), range: null, q: '', categoryId: '', accountId: '' };

// 從統計頁下鑽用：顯示跟統計頁相同的日期區間，金額才對得起來
// accountId：從帳戶頁點進來時，只看這個帳戶的紀錄（含轉入、轉出）
export function setListFilter({ from, to, categoryId, accountId }) {
  state.month = parseYmd(from);
  const m = monthRange(state.month);
  state.range = m.from === from && m.to === to ? null : { from, to }; // 剛好整個月就用單月檢視
  state.categoryId = categoryId || '';
  state.accountId = accountId || '';
}

// 從底部分頁點「明細」時回到一般的單月檢視（統計頁帶來的區間與分類篩選不保留）
export function resetListFilter() {
  if (state.range) state.month = parseYmd(state.range.to);
  state.range = null;
  state.categoryId = '';
  state.accountId = '';
}

const shortDate = s => `${Number(s.slice(0, 4))}/${Number(s.slice(5, 7))}/${Number(s.slice(8))}`;

export async function renderList(root) {
  const { from, to } = state.range || monthRange(state.month);
  const cats = await catMap();
  const accs = await accMap(), chs = await chMap();
  let txs = await db.txBetween(from, to);
  const q = state.q.trim().toLowerCase();
  if (q) txs = txs.filter(t => [t.note, t.store, t.type === 'transfer' ? '轉帳' : cats[t.categoryId]?.name, payLabel(t, accs, chs),
    ...(t.items || []).map(i => i.name)].join(' ').toLowerCase().includes(q));
  if (state.categoryId) txs = txs.filter(t => t.categoryId === state.categoryId && t.type !== 'transfer');
  const acc = state.accountId;
  if (acc) txs = txs.filter(t => t.accountId === acc || t.toAccountId === acc);
  txs.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);

  const groups = {};
  for (const t of txs) (groups[t.date] ||= []).push(t);
  const exp = txs.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
  const inc = txs.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
  const m = state.month;

  root.innerHTML = `
    ${state.range ? `<div class="row between" style="margin-bottom:10px">
      <strong>${shortDate(from)} ～ ${shortDate(to)}</strong>
      <button class="btn sm" id="month-view">改看單月</button>
    </div>` : `<div class="row between" style="margin-bottom:10px">
      <button class="btn sm" id="prev">‹</button>
      <strong>${m.getFullYear()} 年 ${m.getMonth() + 1} 月</strong>
      <button class="btn sm" id="next">›</button>
    </div>`}
    <input class="inp" id="q" placeholder="🔍 搜尋備註、店家、品項、付款方式" value="${esc(state.q)}">
    ${acc ? `<p class="small">帳戶：${esc(accs[acc]?.name || '已刪除的帳戶')}（含轉入、轉出）
      <button class="btn sm" id="clear-acc">清除</button></p>` : ''}
    ${state.categoryId ? `<p class="small">篩選：${esc(cats[state.categoryId]?.name || '未分類')}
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
          const tf = t.type === 'transfer';
          const c = tf ? { icon: '🔄', name: '轉帳', id: 'transfer' } : cats[t.categoryId] || { name: '未分類' };
          const pay = payLabel(t, accs, chs);
          const sub = [t.store, t.note].filter(Boolean).join('・') || (t.items?.map(i => i.name).join('、') ?? '');
          // 只看一個帳戶時，轉帳依方向顯示 + 或 -
          const sign = tf ? (acc ? (t.toAccountId === acc ? '+' : '-') : '') : t.type === 'expense' ? '-' : '+';
          const badge = ({ qr: '<span class="badge">發票</span>', ai: '<span class="badge">AI</span>',
            recurring: '<span class="badge">固定</span>' }[t.source] || '') + (t.photoCount ? ` <span class="small">📎${esc(t.photoCount)}</span>` : '');
          return `<div class="tx" data-id="${esc(t.id)}">
            ${tf ? '<span class="ci hue-gray">🔄</span>' : catIcon(c)}
            <div class="main"><div class="t">${esc(c.name)}${badge}</div><div class="s">${esc([tf ? pay : '', sub].filter(Boolean).join('・'))}</div>
              ${!tf && pay ? `<div class="s pay-s">${esc(pay)}</div>` : ''}</div>
            <div class="amt ${t.type}">${sign}${money(t.amount).slice(1)}</div>
          </div>`;
        }).join('')}</div></div>`;
    }).join('') : `<div class="empty">${state.range ? '這段期間沒有紀錄' : '這個月還沒有紀錄'}</div>`}
  `;

  const go = n => () => { state.month = new Date(m.getFullYear(), m.getMonth() + n, 1); renderList(root); };
  if (state.range) $('#month-view', root).onclick = () => { state.month = parseYmd(to); state.range = null; renderList(root); };
  else { $('#prev', root).onclick = go(-1); $('#next', root).onclick = go(1); }
  const qEl = $('#q', root);
  let timer;
  qEl.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { state.q = qEl.value; renderList(root).then(() => {
    const n = $('#q', root); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 250); };
  const cc = $('#clear-cat', root);
  if (cc) cc.onclick = () => { state.categoryId = ''; renderList(root); };
  const ca = $('#clear-acc', root);
  if (ca) ca.onclick = () => { state.accountId = ''; renderList(root); };
  root.querySelectorAll('.tx').forEach(el => el.onclick = async () => {
    const t = await db.get('transactions', Number(el.dataset.id));
    openTxEditor(t, { title: '編輯紀錄', onSaved: () => renderList(root) });
  });
}
