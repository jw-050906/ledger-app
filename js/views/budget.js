import { getCategories, catIcon } from '../categories.js';
import { $, $$, esc, money, levelOf, toast, openModal, closeModal, BUDGET_WARN_RATIO } from '../util.js';
import { monthUsage, setBudget, barHtml } from '../budget-calc.js';
import { renderAccounts } from './accounts.js';

// 「帳戶」分頁：上方切換帳戶與預算（預設帳戶）
let sub = 'accounts';
export async function renderMoney(root) {
  root.innerHTML = `<div class="seg" style="margin-bottom:12px">
      <button data-sub="accounts" class="${sub === 'accounts' ? 'on' : ''}">帳戶</button>
      <button data-sub="budget" class="${sub === 'budget' ? 'on' : ''}">預算</button>
    </div><div id="money-body"></div>`;
  $$('[data-sub]', root).forEach(b => b.onclick = () => { sub = b.dataset.sub; renderMoney(root); });
  const body = $('#money-body', root);
  const rerender = () => renderMoney(root);
  if (sub === 'accounts') await renderAccounts(body, rerender);
  else await renderBudget(body, rerender);
}

const WARN_PCT = Math.round(BUDGET_WARN_RATIO * 100);

async function renderBudget(root, rerender) {
  const u = await monthUsage();
  const cats = await getCategories('expense');
  const total = u.budgets.total;
  const ratio = total ? u.spent / total : 0;
  const lv = levelOf(ratio);
  const remain = total - u.spent;
  const perDay = total && u.daysLeft ? Math.max(0, remain) / u.daysLeft : 0;
  const now = new Date();
  // 依時間進度推估：到月底照目前速度會花多少
  const pace = u.spent / now.getDate() * u.daysInMonth;

  root.innerHTML = `
    <div class="card">
      <div class="row between"><h2>${now.getMonth() + 1} 月總預算</h2>
        <button class="btn sm" data-edit="total">${total ? '修改' : '設定'}</button></div>
      ${total ? `
        <div class="row between" style="margin-bottom:6px">
          <span style="font-size:1.6rem;font-weight:700" class="txt-${lv}">${Math.round(ratio * 100)}%</span>
          <span class="muted small">${money(u.spent)} / ${money(total)}</span>
        </div>
        ${barHtml(u.spent, total)}
        <div class="kpis" style="margin:12px 0 0">
          <div class="kpi"><div class="l">${remain >= 0 ? '剩餘' : '超支'}</div><div class="v txt-${lv}">${money(Math.abs(remain))}</div></div>
          <div class="kpi"><div class="l">剩 ${u.daysLeft} 天・每日可花</div><div class="v">${money(Math.round(perDay))}</div></div>
          <div class="kpi"><div class="l">照目前速度月底</div><div class="v ${pace > total ? 'txt-over' : ''}">${money(Math.round(pace))}</div></div>
        </div>` : `<p class="muted small">尚未設定總預算。本月已支出 ${money(u.spent)}。</p>`}
    </div>

    <div class="card">
      <h2>分類預算</h2>
      ${cats.map(c => {
        const spent = u.spentByCat[c.id] || 0;
        const limit = u.budgets.byCat[c.id] || 0;
        const r = limit ? spent / limit : 0;
        return `<div style="padding:8px 0;border-bottom:1px solid var(--line)">
          <div class="row between">
            <span class="row">${catIcon(c, 'sm')} ${esc(c.name)}</span>
            <span class="small ${limit ? 'txt-' + levelOf(r) : 'muted'}">${money(spent)}${limit ? ' / ' + money(limit) : ''}
              <button class="btn sm" data-edit="cat:${esc(c.id)}" style="margin-left:6px">${limit ? '改' : '設定'}</button></span>
          </div>
          ${limit ? `<div style="margin-top:6px">${barHtml(spent, limit)}</div>` : ''}
        </div>`;
      }).join('')}
    </div>
    <p class="small muted">進度條顏色：綠色 &lt;${WARN_PCT}%、黃色 ${WARN_PCT}–100%、紅色 超支。超過 ${WARN_PCT}% 或 100% 時記帳會跳提醒。</p>
  `;

  $$('[data-edit]', root).forEach(b => b.onclick = () => {
    const key = b.dataset.edit;
    const label = key === 'total' ? '每月總預算' : cats.find(c => 'cat:' + c.id === key)?.name + ' 每月預算';
    const cur = key === 'total' ? total : u.budgets.byCat[key.slice(4)] || '';
    const box = openModal(`
      <h2 style="font-size:1.1rem">${esc(label)}</h2>
      <div class="field"><input id="b-amt" type="number" inputmode="numeric" min="0" value="${cur}" placeholder="輸入金額，0 為取消"></div>
      <div class="row"><button class="btn grow" id="b-cancel">取消</button><button class="btn primary grow" id="b-save">儲存</button></div>
    `);
    $('#b-amt', box).focus();
    $('#b-cancel', box).onclick = closeModal;
    $('#b-save', box).onclick = async () => {
      await setBudget(key, $('#b-amt', box).value);
      closeModal(); toast('預算已更新');
      window.dispatchEvent(new Event('ledger:changed'));
      rerender();
    };
  });
}
