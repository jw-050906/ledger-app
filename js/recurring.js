// 固定收支：每次開啟 App 時，把到今天為止該入帳、還沒入帳的自動補上
import { db } from './db.js';
import { ymd, parseYmd, addDays } from './util.js';

export const FREQS = { monthly: '每月', weekly: '每週', yearly: '每年' };

// 第 n 次（從 0 開始）的發生日
function nth(rule, n) {
  const s = parseYmd(rule.startDate);
  if (rule.freq === 'weekly') return addDays(s, 7 * n);
  if (rule.freq === 'yearly') {
    const y = s.getFullYear() + n;
    const last = new Date(y, s.getMonth() + 1, 0).getDate();
    return new Date(y, s.getMonth(), Math.min(s.getDate(), last));
  }
  // 每月：31 號遇到小月就用月底
  const m = new Date(s.getFullYear(), s.getMonth() + n, 1);
  const last = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  return new Date(m.getFullYear(), m.getMonth(), Math.min(s.getDate(), last));
}

export function nextDate(rule, after = rule.lastRun) {
  for (let n = 0; n < 2000; n++) {
    const d = ymd(nth(rule, n));
    if (!after || d > after) return d;
  }
  return null;
}

// 回傳這次自動新增了幾筆
export async function runRecurring(today = ymd()) {
  let added = 0;
  for (const rule of await db.all('recurring')) {
    if (!rule.active) continue;
    let d = nextDate(rule);
    let guard = 0;
    while (d && d <= today && guard++ < 400) {
      await db.addTx({
        type: rule.type, amount: rule.amount, categoryId: rule.categoryId, date: d,
        note: rule.note || '', store: rule.store || '', source: 'recurring', recurringId: rule.id,
      });
      rule.lastRun = d;
      added++;
      d = nextDate(rule);
    }
    if (guard) await db.put('recurring', rule);
  }
  return added;
}
