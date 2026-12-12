import { $, $$, esc, money, levelOf, toast, closeByBackdrop } from './util.js';
import { runRecurring } from './recurring.js';
import { getCategories } from './categories.js';
import { monthUsage, barHtml } from './budget-calc.js';
import { renderAdd } from './views/add.js';
import { renderList, resetListFilter } from './views/list.js';
import { renderStats } from './views/stats.js';
import { renderBudget } from './views/budget.js';
import { renderSettings } from './views/settings.js';
import { requestPersistentStorage } from './backup.js';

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

// 出錯時顯示原因，而不是一片空白。資料庫的錯誤（DOMException）才提私密模式、空間等原因
function showFatal(err) {
  console.error(err);
  const dbErr = err instanceof DOMException || /資料庫/.test(err?.message || '');
  $('#budget-strip').hidden = true;
  $('#view').innerHTML = `<div class="card">
    <h2>⚠️ ${dbErr ? '無法讀取記帳資料' : '這個畫面發生錯誤'}</h2>
    <p class="small">${dbErr ? `這個 App 把資料存在手機本機的瀏覽器資料庫，但現在打不開。
      常見原因：使用私密瀏覽模式、瀏覽器停用了網站資料，或手機儲存空間已滿。`
      : '你的資料沒有受到影響。可以按「重試」，或切到其他分頁。'}</p>
    <p class="small muted">錯誤訊息：${esc(err?.message || err)}</p>
    <button class="btn primary block" id="fatal-retry">重試</button>
  </div>`;
  $('#fatal-retry').onclick = () => location.reload();
}

window.addEventListener('hashchange', () => route().catch(showFatal));
// 有紀錄後，請瀏覽器不要在空間不足時自動清除資料（每次開啟 App 最多申請一次）
window.addEventListener('ledger:changed', () => { requestPersistentStorage(); });
window.addEventListener('ledger:changed', () => {
  renderStrip().catch(() => {});
  if (current() !== 'add') route().catch(showFatal);
});
// 點底部的「明細」分頁時清掉從統計頁帶來的篩選（統計頁點分類排行時不會經過這裡）
$('.tabbar a[data-tab=list]').addEventListener('click', () => {
  resetListFilter();
  if (current() === 'list') route().catch(showFatal); // 已在明細頁時 hash 不會變，要自己重畫
});
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeByBackdrop(); });

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// 固定收支：開啟時、以及從背景回到 App 時，補記到期的項目
async function catchUpRecurring() {
  const n = await runRecurring();
  if (n) { toast(`🔁 已自動記入 ${n} 筆固定收支`); window.dispatchEvent(new Event('ledger:changed')); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) catchUpRecurring().catch(() => {}); });

try {
  await getCategories(); // 第一次開啟時寫入預設分類
  // 固定收支補記失敗（例如空間不足）不能擋住整個 App，否則連刪資料騰空間都做不到
  try { await catchUpRecurring(); } catch (e) { console.warn(e); toast('固定收支補記失敗，下次開啟時會再試', 'warn'); }
  await route();
  requestPersistentStorage();
} catch (err) {
  showFatal(err);
}
