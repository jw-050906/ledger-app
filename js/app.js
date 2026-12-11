import { $, $$, money, levelOf, toast } from './util.js';
import { runRecurring } from './recurring.js';
import { getCategories } from './categories.js';
import { monthUsage, barHtml } from './budget-calc.js';
import { renderAdd } from './views/add.js';
import { renderList } from './views/list.js';
import { renderStats } from './views/stats.js';
import { renderBudget } from './views/budget.js';
import { renderSettings } from './views/settings.js';

const ROUTES = {
  add: ['記帳', renderAdd],
  list: ['明細', renderList],
  stats: ['統計', renderStats],
  budget: ['預算', renderBudget],
  settings: ['設定', renderSettings],
};

function current() {
  const name = location.hash.replace(/^#\//, '') || 'add';
  return ROUTES[name] ? name : 'add';
}

let lastRoute = '';
async function route() {
  const name = current();
  if (name !== lastRoute) { window.scrollTo(0, 0); lastRoute = name; }
  const [title, render] = ROUTES[name];
  $('#page-title').textContent = title;
  $$('.tabbar a').forEach(a => a.classList.toggle('active', a.dataset.tab === name));
  await render($('#view'));
  await renderStrip();
}

// 頂部常駐：本月總預算進度
async function renderStrip() {
  const el = $('#budget-strip');
  const u = await monthUsage();
  const total = u.budgets.total;
  if (!total) {
    el.hidden = false;
    el.innerHTML = `本月支出 ${money(u.spent)}・<a href="#/budget" style="color:var(--primary)">設定預算</a>`;
    return;
  }
  const r = u.spent / total;
  el.hidden = false;
  el.innerHTML = `<div class="row between" style="margin-bottom:4px">
      <span>本月預算 <strong class="txt-${levelOf(r)}">${Math.round(r * 100)}%</strong></span>
      <span>${money(u.spent)} / ${money(total)}</span></div>${barHtml(u.spent, total)}`;
}

window.addEventListener('hashchange', route);
window.addEventListener('ledger:changed', () => {
  renderStrip();
  if (current() !== 'add') route();
});
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') e.currentTarget.hidden = true; });

await getCategories(); // 第一次開啟時寫入預設分類

// 固定收支：開啟時、以及從背景回到 App 時，補記到期的項目
async function catchUpRecurring() {
  const n = await runRecurring();
  if (n) { toast(`🔁 已自動記入 ${n} 筆固定收支`); window.dispatchEvent(new Event('ledger:changed')); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) catchUpRecurring(); });
await catchUpRecurring();
route();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
