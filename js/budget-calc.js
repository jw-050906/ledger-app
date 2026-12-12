import { db } from './db.js';
import { monthRange, money, levelOf, BUDGET_WARN_RATIO, roundMoney } from './util.js';
import { catMap } from './categories.js';

export async function getBudgets() {
  const list = await db.all('budgets');
  const total = list.find(b => b.key === 'total')?.amount || 0;
  const byCat = {};
  for (const b of list) if (b.key.startsWith('cat:') && b.amount > 0) byCat[b.key.slice(4)] = b.amount;
  return { total, byCat };
}

export async function setBudget(key, amount) {
  const v = Math.max(0, Math.round(Number(amount) || 0));
  if (!v) return db.del('budgets', key);
  return db.put('budgets', { key, amount: v });
}

// 本月預算使用狀況
export async function monthUsage(date = new Date()) {
  const { from, to } = monthRange(date);
  const txs = (await db.txBetween(from, to)).filter(t => t.type === 'expense');
  // 加總後四捨五入到小數兩位，避免 0.1+0.2 這類浮點誤差影響和預算的比較
  const spent = roundMoney(txs.reduce((s, t) => s + t.amount, 0));
  const spentByCat = {};
  for (const t of txs) spentByCat[t.categoryId] = (spentByCat[t.categoryId] || 0) + t.amount;
  for (const k in spentByCat) spentByCat[k] = roundMoney(spentByCat[k]);
  const budgets = await getBudgets();

  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0);
  const isThisMonth = date.getFullYear() === new Date().getFullYear() && date.getMonth() === new Date().getMonth();
  const daysLeft = isThisMonth ? end.getDate() - new Date().getDate() + 1 : 0;
  return { from, to, spent, spentByCat, budgets, daysLeft, daysInMonth: end.getDate() };
}

// 從 prev 變成 now 時，有沒有跨過預算 limit 的門檻：'over'（超過 100%）、'warn'（到提醒比例）或 null。
// 金額與門檻都先四捨五入到小數兩位再比較（333 × 0.8 = 266.40000000000003 不能讓 266.4 判成沒到）
export function budgetCross(prev, now, limit) {
  if (!limit) return null;
  const p = roundMoney(prev), n = roundMoney(now), warnAt = roundMoney(limit * BUDGET_WARN_RATIO);
  if (p <= limit && n > limit) return 'over';
  if (p < warnAt && n >= warnAt) return 'warn';
  return null;
}

// 記帳後檢查是否跨過提醒門檻（BUDGET_WARN_RATIO）或 100%；有跨過就回傳 { msg, level }，由呼叫端和「已記錄」合併顯示
export async function checkBudgetAlert(tx, before) {
  if (tx.type !== 'expense') return null;
  const after = await monthUsage();
  const cats = await catMap();
  const msgs = [];
  let level = '';
  const cross = (prev, now, limit, label) => {
    const hit = budgetCross(prev, now, limit);
    if (hit === 'over') { msgs.push(`${label}已超支 ${money(now - limit)}`); level = 'over'; }
    else if (hit === 'warn') { msgs.push(`${label}已用 ${Math.round(now / limit * 100)}%`); if (!level) level = 'warn'; }
  };
  cross(before.spent, after.spent, after.budgets.total, '本月總預算');
  const cid = tx.categoryId;
  cross(before.spentByCat[cid] || 0, after.spentByCat[cid] || 0, after.budgets.byCat[cid], `「${cats[cid]?.name || cid}」預算`);
  return msgs.length ? { msg: '⚠️ ' + msgs.join('，'), level } : null;
}

export function barHtml(spent, limit) {
  const ratio = limit ? spent / limit : 0;
  const lv = levelOf(ratio);
  return `<div class="progress"><div class="lv-${lv}" style="width:${Math.min(100, ratio * 100)}%"></div></div>`;
}
