import { $, $$, esc, money, levelOf, toast, closeByBackdrop } from './util.js';
import { runRecurring } from './recurring.js';
import { getCategories } from './categories.js';
import { getAccounts, invalidateAccounts } from './accounts.js';
import { monthUsage } from './budget-calc.js';
import { renderAdd } from './views/add.js';
import { renderList, resetListFilter } from './views/list.js';
import { renderStats } from './views/stats.js';
import { renderMoney } from './views/budget.js';
import { renderSettings } from './views/settings.js';
import { renderInvest } from './views/invest.js';
import { requestPersistentStorage } from './backup.js';
import { watchForUpdates } from './update.js';

const ROUTES = {
  add: ['記帳', renderAdd],
  list: ['明細', renderList],
  stats: ['統計', renderStats],
  budget: ['帳戶', renderMoney],
  invest: ['投資', renderInvest],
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

// 預算圓圈：r 為已用比例（超過 1 也只畫滿一圈，中間顯示實際百分比）
function ringHtml(r) {
  const C = 2 * Math.PI * 26;
  const dash = Math.min(Math.max(r, 0), 1) * C;
  return `<svg class="ring lv-ring-${levelOf(r)}" viewBox="0 0 64 64" role="img" aria-label="預算已用 ${Math.round(r * 100)}%">
    <circle cx="32" cy="32" r="26" class="ring-bg"/>
    <circle cx="32" cy="32" r="26" class="ring-fg" stroke-dasharray="${dash.toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 32 32)"/>
    <text x="32" y="36.5" text-anchor="middle">${Math.round(r * 100)}%</text></svg>`;
}

// 頂部常駐：本月支出與總預算進度
async function renderStrip() {
  if (current() === 'invest') return; // 投資頁的頂部改顯示投資摘要，由投資頁自己畫
  const el = $('#budget-strip');
  const u = await monthUsage();
  if (current() === 'invest') return; // 讀資料期間切到了投資頁：不要蓋掉投資摘要
  const total = u.budgets.total;
  let sub = '<a href="#/budget">設定本月預算 ›</a>';
  if (total) {
    const left = total - u.spent;
    sub = left >= 0 ? `預算 ${money(total)}・剩 ${money(left)}` : `預算 ${money(total)}・<strong>超支 ${money(-left)}</strong>`;
  }
  const mini = $('#mini-bar');
  mini.innerHTML = `<span class="mini-t">${esc($('#page-title').textContent)}</span>
    <span class="mini-v">本月 ${money(u.spent)}</span>
    ${total ? `<span class="mini-p lv-ring-${levelOf(u.spent / total)}">${Math.round(u.spent / total * 100)}%</span>` : ''}`;
  el.hidden = false;
  el.innerHTML = `<div class="hero">
      <div><div class="hero-l">本月支出</div><div class="hero-v">${money(u.spent)}</div><div class="hero-s">${sub}</div></div>
      ${total ? ringHtml(u.spent / total) : ''}
    </div>`;
}

// 出錯時顯示原因，而不是一片空白。資料庫的錯誤（DOMException）才提私密模式、空間等原因
function showFatal(err) {
  console.error(err);
  const dbErr = err instanceof DOMException || /資料庫/.test(err?.message || '');
  $('#budget-strip').hidden = true;
  $('#mini-bar').innerHTML = ''; // 不要留著上一頁（例如投資總報酬）的內容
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

watchForUpdates();

// 固定收支：開啟時、以及從背景回到 App 時，補記到期的項目
async function catchUpRecurring() {
  const n = await runRecurring();
  if (n) { toast(`🔁 已自動記入 ${n} 筆固定收支`); window.dispatchEvent(new Event('ledger:changed')); }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  invalidateAccounts(); // 其他分頁可能新增、停用或刪除了帳戶
  catchUpRecurring().catch(() => {});
});

try {
  await getCategories(); // 第一次開啟時寫入預設分類
  await getAccounts(); // 第一次開啟時建立「現金」帳戶
  // 固定收支補記失敗（例如空間不足）不能擋住整個 App，否則連刪資料騰空間都做不到
  try { await catchUpRecurring(); } catch (e) { console.warn(e); toast('固定收支補記失敗，下次開啟時會再試', 'warn'); }
  await route();
  requestPersistentStorage();
} catch (err) {
  showFatal(err);
}

// 分類按鈕的選取狀態也告訴螢幕閱讀器（各畫面只切換 .on 樣式，這裡統一同步 aria-pressed）
function syncPressed(el) {
  if (el.matches?.('.cat-grid [data-cat]')) el.setAttribute('aria-pressed', el.classList.contains('on'));
  el.querySelectorAll?.('.cat-grid [data-cat]').forEach(b => b.setAttribute('aria-pressed', b.classList.contains('on')));
}
new MutationObserver(list => {
  for (const m of list) {
    if (m.type === 'attributes') syncPressed(m.target);
    else m.addedNodes.forEach(n => n.nodeType === 1 && syncPressed(n));
  }
}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
syncPressed(document.body);

// 頂端概況捲出畫面後，在最上方顯示細條（用 IntersectionObserver，不會因為版面變動而閃爍）
new IntersectionObserver(([e]) => { $('#mini-bar').classList.toggle('show', !e.isIntersecting); },
  { rootMargin: '-40px 0px 0px 0px' }).observe($('.topbar'));
