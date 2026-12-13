// 固定收支：每次開啟 App 時，把到今天為止該入帳、還沒入帳的自動補上
import { db, txRecord } from './db.js';
import { ymd, parseYmd, addDays } from './util.js';

export const FREQS = { monthly: '每月', weekly: '每週', yearly: '每年' };

// 往後找下一期時最多試幾期（每週約 38 年），避免規則資料異常時無窮迴圈
const MAX_PERIODS = 2000;
// 每次開 App 單一規則最多補記幾期（每週約 7 年），避免一次寫入大量紀錄
const MAX_CATCH_UP = 400;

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
  for (let n = 0; n < MAX_PERIODS; n++) {
    const d = ymd(nth(rule, n));
    if (!after || d > after) return d;
  }
  return null;
}

// 今天以前（不含今天）的最後一期；沒有就回傳原本的 lastRun。
// 重新啟用時用來跳過停用期間，今天到期的那一期仍會照常記
export function lastBefore(rule, today = ymd()) {
  let last = rule.lastRun || null;
  for (let d = nextDate(rule, last), guard = 0; d && d < today && guard < MAX_PERIODS; d = nextDate(rule, last), guard++) last = d;
  return last;
}

// 補記一期：交易和規則的 lastRun 在同一個 transaction 裡寫入，
// 而且寫入前重新讀一次規則，若別的執行（其他分頁、重複觸發）已補過這一期就跳過，
// 所以中途被關掉或同時執行都不會重複入帳。回傳 { added, rule }（rule 為最新的規則）
function addOccurrence(ruleId, date) {
  return db.transact(['recurring', 'transactions'], (t, out) => {
    const rs = t.objectStore('recurring');
    rs.get(ruleId).onsuccess = e => {
      const rule = e.target.result;
      out.rule = rule;
      if (!rule || !rule.active || (rule.lastRun && rule.lastRun >= date)) return;
      t.objectStore('transactions').add(txRecord({
        type: rule.type, amount: rule.amount, categoryId: rule.categoryId, date,
        note: rule.note || '', store: rule.store || '', source: 'recurring', recurringId: rule.id,
        accountId: rule.accountId, channelId: rule.type === 'expense' ? rule.channelId : undefined,
      }));
      rule.lastRun = date;
      rs.put(rule);
      out.added = true;
    };
  });
}

async function run(today) {
  let added = 0;
  for (let rule of await db.all('recurring')) {
    for (let guard = 0; rule?.active && guard < MAX_CATCH_UP; guard++) {
      const d = nextDate(rule);
      if (!d || d > today) break;
      const out = await addOccurrence(rule.id, d);
      if (out.added) added++;
      rule = out.rule;
    }
  }
  return added;
}

// 回傳這次自動新增了幾筆。多次呼叫（啟動、切回 App、儲存固定收支）會排隊依序執行，
// 不會同時補記；每一期的寫入本身也會檢查是否已補過（見 addOccurrence）
let queue = Promise.resolve();
export function runRecurring(today = ymd()) {
  const job = queue.then(() => run(today));
  queue = job.catch(() => {});
  return job;
}
