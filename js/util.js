export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 金額四捨五入到小數兩位。先用 toFixed(8) 去掉浮點誤差（1.005*100 = 100.49999…），
// 負數取絕對值再四捨五入，正負對稱。非數字回傳 0。
export function roundMoney(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  const r = Math.round(Number((Math.abs(v) * 100).toFixed(8))) / 100;
  return v < 0 ? -r : r;
}

// 金額最多存到小數兩位（寫入時會四捨五入），顯示時有小數才顯示，避免 $0.4 被顯示成 $0
export function money(n) {
  const v = roundMoney(n);
  return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('zh-TW', { maximumFractionDigits: 2 });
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

// 點背景關閉視窗前要先問的函式（回傳 false 就不關）；每次開新視窗都會重設
let backdropGuard = null;
export function setBackdropGuard(fn) { backdropGuard = fn; }
export function closeByBackdrop() {
  if (backdropGuard && backdropGuard() === false) return;
  backdropGuard = null;
  $('#modal').hidden = true; // 只隱藏不清空：掃描視窗靠 hidden 判斷相機該不該停
}

export function openModal(html) {
  backdropGuard = null;
  $('#modal-box').innerHTML = html;
  $('#modal').hidden = false;
  return $('#modal-box');
}
export function closeModal() {
  backdropGuard = null;
  $('#modal').hidden = true;
  $('#modal-box').innerHTML = '';
}

// 疊在原本視窗上面的第二層視窗，關掉後回到原本的編輯畫面
export function openSheet(html) {
  const ov = document.createElement('div');
  ov.className = 'modal';
  ov.style.zIndex = 45;
  ov.innerHTML = `<div class="modal-box">${html}</div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.addEventListener('click', e => { if (e.target === ov) close(); });
  return { box: ov.firstElementChild, close };
}

// 預算用到這個比例就變橘色並提醒（顏色與記帳後的提醒用同一個門檻）
export const BUDGET_WARN_RATIO = 0.8;
// 比例用除法算出來會有浮點誤差（266.4 / 333 = 0.7999999…），留一點容許值，顏色才會和記帳後的提醒一致
const RATIO_EPS = 1e-9;
export function levelOf(ratio) {
  if (ratio > 1 + RATIO_EPS) return 'over';
  if (ratio >= BUDGET_WARN_RATIO - RATIO_EPS) return 'warn';
  return 'ok';
}
