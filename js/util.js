export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function money(n) {
  const v = Math.round(Number(n) || 0);
  return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('zh-TW');
}

const pad = n => String(n).padStart(2, '0');
export function ymd(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
// 格式正確而且是真的存在的日子（排除 2026-02-31、2026-13-01 等）
export function isValidYmd(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || '') && ymd(parseYmd(s)) === s; }
export function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }

export function monthRange(d = new Date()) {
  const from = new Date(d.getFullYear(), d.getMonth(), 1);
  const to = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return { from: ymd(from), to: ymd(to) };
}
export function weekRange(d = new Date()) {
  const day = (d.getDay() + 6) % 7; // 週一為一週起點
  const from = addDays(d, -day);
  return { from: ymd(from), to: ymd(addDays(from, 6)) };
}
export function yearRange(d = new Date()) {
  return { from: `${d.getFullYear()}-01-01`, to: `${d.getFullYear()}-12-31` };
}

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
export function dayLabel(s) {
  const d = parseYmd(s);
  const today = ymd();
  if (s === today) return `今天 ${d.getMonth() + 1}/${d.getDate()}`;
  if (s === ymd(addDays(new Date(), -1))) return `昨天 ${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEK[d.getDay()]}）`;
}

let toastTimer;
export function toast(msg, level = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast ' + level;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, level ? 4000 : 2200);
}

export function openModal(html) {
  $('#modal-box').innerHTML = html;
  $('#modal').hidden = false;
  return $('#modal-box');
}
export function closeModal() {
  $('#modal').hidden = true;
  $('#modal-box').innerHTML = '';
}

export function levelOf(ratio) {
  if (ratio > 1) return 'over';
  if (ratio >= 0.7) return 'warn';
  return 'ok';
}
