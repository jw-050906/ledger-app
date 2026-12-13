import { getCategories, catIcon } from '../categories.js';
import { $, $$, esc, money, ymd, addDays, toast } from '../util.js';
import { saveTx, toastSaved, saveErrorMsg } from './tx-form.js';
import { startQrScan, startPhotoAi } from './scan.js';
import { db } from '../db.js';
import { suggestCategory } from '../rules.js';
import { compressPhotos } from '../photos.js';
import { openQuickEditor } from './manage.js';
import { backupStatus, downloadFullBackup, snoozeBackupReminder } from '../backup.js';
import { lastPay, getAccounts, looksLikeCardPayment, CARD_PAYMENT_HINT } from '../accounts.js';
import { payText, pickPay, pickAccount, accText } from './pay-picker.js';

const state = { type: 'expense', expr: '', categoryId: '', date: ymd(), dateTouched: false, note: '', catTouched: false, photos: [],
  pay: {} }; // pay：各類型目前選的付款方式 { expense: { accountId, channelId }, income: {…}, transfer: { accountId, toAccountId } }；沒有就帶上次用的
const TRANSFER_KEY = '__transfer'; // 轉帳沒有分類，備註建議用這個代號
let saving = false; // 正在存檔（放在模組層級，重新繪製畫面也不會被重設）

// 內建的備註建議（還沒有記帳紀錄時也有選項可點）
const DEFAULT_NOTES = {
  food: ['早餐', '午餐', '晚餐', '飲料', '宵夜', '點心', '咖啡', '超商'],
  transport: ['捷運', '公車', '加油', '停車費', '計程車', '高鐵', '台鐵', '悠遊卡儲值'],
  daily: ['衛生紙', '清潔用品', '洗髮沐浴', '超市採買'],
  shopping: ['衣服', '鞋子', '3C', '網購', '化妝保養'],
  fun: ['電影', '遊戲', '唱歌', '旅遊', '訂閱'],
  home: ['房租', '水費', '電費', '瓦斯費', '管理費', '家具'],
  medical: ['看診', '藥品', '牙醫', '保健食品'],
  edu: ['書籍', '課程', '文具'],
  bills: ['電話費', '網路費', '保險'],
  social: ['聚餐', '禮物', '紅包', '請客'],
  other: [],
  salary: ['月薪', '加班費'],
  bonus: ['年終', '績效獎金', '三節獎金'],
  invest: ['股利', '利息', '股票獲利'],
  'income-other': ['退款', '發票中獎', '二手出售'],
  [TRANSFER_KEY]: ['繳卡費', '儲值', '提款', '存錢', '轉帳'],
};

// 統計最近半年備註的使用次數：{ 分類id: { 備註: 次數 } }
// 只看最近的紀錄：每次打開記帳頁都會算，資料多了也不會變慢，建議也比較貼近現在的習慣
const NOTE_HISTORY_DAYS = 180;
async function noteHistory() {
  const h = {};
  for (const t of await db.txBetween(ymd(addDays(new Date(), -NOTE_HISTORY_DAYS)), '9999-12-31')) {
    const n = (t.note || '').trim();
    if (!n || n.length > 12) continue;
    const k = t.type === 'transfer' ? TRANSFER_KEY : t.categoryId;
    (h[k] ||= {})[n] = (h[k][n] || 0) + 1;
  }
  return h;
}

function notesFor(catId, history, max = 8) {
  const used = Object.entries(history[catId] || {}).sort((a, b) => b[1] - a[1]).map(e => e[0]);
  return [...new Set([...used, ...(DEFAULT_NOTES[catId] || [])])].slice(0, max);
}

function evalExpr(expr) {
  // 只允許數字與 + -，簡單加減計算（例如 120+35）
  const parts = expr.match(/[+-]?\d+(\.\d+)?/g) || [];
  return parts.reduce((s, p) => s + Number(p), 0);
}

// 沒手動改過日期時，日期一律是「今天」：App 在背景放過夜再打開，也不會記到舊日期
function refreshDefaultDate() {
  if (state.dateTouched || state.date === ymd()) return;
  state.date = ymd();
  const input = document.getElementById('date');
  if (input) input.value = state.date;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDefaultDate(); });

export async function renderAdd(root) {
  refreshDefaultDate();
  const isTransfer = state.type === 'transfer';
  const cats = isTransfer ? [] : await getCategories(state.type);
  if (!isTransfer && !cats.some(c => c.id === state.categoryId)) state.categoryId = cats[0].id;
  if (!state.pay[state.type]) state.pay[state.type] = await lastPay(state.type);
  // 暫存的付款方式可能已被停用或刪除（例如剛到帳戶頁刪掉）：改帶上次用的，不讓紀錄指到不存在的帳戶
  const usable = new Set((await getAccounts()).map(a => a.id));
  if ([state.pay[state.type].accountId, state.pay[state.type].toAccountId].some(id => id && !usable.has(id))) {
    state.pay[state.type] = await lastPay(state.type);
  }
  const pay = state.pay[state.type];
  const noteKey = () => isTransfer ? TRANSFER_KEY : state.categoryId;
  const quick = (await db.all('quick')).sort((a, b) => a.order - b.order);
  const allCats = Object.fromEntries((await getCategories()).map(c => [c.id, c]));

  const backup = await backupStatus();
  root.innerHTML = `
    ${backup.due ? `<div class="card backup-reminder" id="backup-reminder">
      <p>💾 ${backup.lastBackup ? `上次備份是 ${backup.days} 天前，之後有新的變動。` : '你還沒備份過。'}紀錄只存在這支手機，換手機或清除瀏覽器資料就會消失。備份檔請存到雲端硬碟或電腦。</p>
      <div class="row" style="margin-top:8px">
        <button class="btn primary grow" id="br-now">立即備份</button>
        <button class="btn grow" id="br-later">稍後提醒</button>
      </div>
    </div>` : ''}
    <div class="scan-actions">
      <button class="btn" id="btn-qr">📷 掃電子發票</button>
      <button class="btn" id="btn-ai">🤖 拍照 AI 辨識</button>
    </div>
    <div class="chips">
      ${quick.map(q => `<button class="chip" data-quick="${esc(q.id)}">${esc(allCats[q.categoryId]?.icon || '')} ${esc(q.label)}<strong>${money(q.amount)}</strong></button>`).join('')}
      <button class="chip ghost" id="add-quick">＋ 常用</button>
    </div>
    <div class="card">
      <h2 style="margin-bottom:8px">✏️ 手動輸入</h2>
      <div class="seg">
        <button data-type="expense" class="${state.type === 'expense' ? 'on' : ''}">支出</button>
        <button data-type="income" class="${state.type === 'income' ? 'on' : ''}">收入</button>
        <button data-type="transfer" class="${isTransfer ? 'on' : ''}">轉帳</button>
      </div>
      ${isTransfer ? `<div class="transfer-row">
          <button class="pay-btn grow" id="tf-from"><span class="small muted">從</span> ${await accText(pay.accountId)}</button>
          <span class="muted">→</span>
          <button class="pay-btn grow" id="tf-to"><span class="small muted">到</span> ${await accText(pay.toAccountId)}</button>
        </div>
        <p class="small muted" style="margin:6px 0 0">繳卡費、儲值、提款都用轉帳：只改變兩個帳戶的金額，不算支出，不影響預算。</p>`
      : `<div class="cat-grid">${cats.map(c => `
        <button data-cat="${esc(c.id)}" class="${c.id === state.categoryId ? 'on' : ''}">${catIcon(c)}${esc(c.name)}</button>`).join('')}
      </div>
      <button class="pay-btn block" id="pay-btn"><span class="small muted">${state.type === 'expense' ? '付款' : '入帳'}</span> ${await payText(pay, state.type)} <span class="muted pay-chev">›</span></button>`}
      <div class="row" style="margin-top:10px">
        <input class="inp" id="date" type="date" value="${esc(state.date)}" style="flex:0 0 46%">
        <input class="inp grow" id="note" placeholder="備註（選填）" value="${esc(state.note)}">
        <label class="btn sm" style="flex:none;padding:10px" title="附照片">📎${state.photos.length ? ' ' + state.photos.length : ''}
          <input type="file" accept="image/*" multiple id="photo" hidden></label>
      </div>
      <div class="chips note-chips" id="note-chips" style="margin:8px 0 0"></div>
      <!-- 金額放在數字鍵盤正上方：分類很多時，打數字也看得到自己輸入的金額 -->
      <div class="amount-display ${state.type}" id="amount">${esc(state.expr) || '0'}</div>
      <div class="keypad">
        ${['7', '8', '9', '⌫', '4', '5', '6', '+', '1', '2', '3', '-', '00', '0', '.'].map(k =>
          `<button data-k="${k}" class="${'⌫+-'.includes(k) ? 'op' : ''}">${k}</button>`).join('')}
        <button data-k="ok" class="ok" style="grid-row:auto">✓</button>
      </div>
    </div>
  `;

  const amountEl = $('#amount', root);
  const refresh = () => { amountEl.textContent = state.expr || '0'; };

  if (backup.due) {
    const hide = () => $('#backup-reminder', root)?.remove();
    const nowBtn = $('#br-now', root);
    nowBtn.onclick = async () => {
      nowBtn.disabled = true;
      if (await downloadFullBackup()) hide(); else nowBtn.disabled = false;
    };
    $('#br-later', root).onclick = async () => {
      try { await snoozeBackupReminder(); } catch {}
      hide();
    };
  }

  $$('[data-type]', root).forEach(b => b.onclick = () => { state.type = b.dataset.type; renderAdd(root); });
  const payBtn = $('#pay-btn', root);
  if (payBtn) payBtn.onclick = async () => {
    const p = await pickPay({ type: state.type, pay });
    if (p) { state.pay[state.type] = p; renderAdd(root); }
  };
  const tfFrom = $('#tf-from', root), tfTo = $('#tf-to', root);
  if (tfFrom) tfFrom.onclick = async () => {
    const id = await pickAccount({ title: '從哪個帳戶轉出', selected: pay.accountId, exclude: pay.toAccountId });
    if (id) { pay.accountId = id; renderAdd(root); }
  };
  if (tfTo) tfTo.onclick = async () => {
    const id = await pickAccount({ title: '轉到哪個帳戶', selected: pay.toAccountId, exclude: pay.accountId });
    if (id) { pay.toAccountId = id; renderAdd(root); }
  };
  // 備註常用選項：依目前分類，先列你最常用的備註，再補內建建議
  const history = await noteHistory();
  const noteEl = $('#note', root);
  const drawNoteChips = () => {
    const notes = notesFor(noteKey(), history);
    $('#note-chips', root).innerHTML = notes.map(n =>
      `<button class="chip${n === state.note ? ' on' : ''}" data-note="${esc(n)}">${esc(n)}</button>`).join('');
    $$('[data-note]', root).forEach(b => b.onclick = () => {
      state.note = state.note === b.dataset.note ? '' : b.dataset.note; // 再點一次取消
      noteEl.value = state.note;
      drawNoteChips();
    });
  };
  drawNoteChips();

  $$('[data-cat]', root).forEach(b => b.onclick = () => {
    state.categoryId = b.dataset.cat; state.catTouched = true;
    $$('[data-cat]', root).forEach(x => x.classList.toggle('on', x === b));
    drawNoteChips();
  });
  $('#date', root).onchange = e => { state.date = e.target.value || ymd(); state.dateTouched = !!e.target.value; };
  noteEl.oninput = e => { state.note = e.target.value; drawNoteChips(); };
  // 輸入備註後，依學到的習慣自動選分類（手動點過分類就不動）
  $('#note', root).onchange = async () => {
    if (state.catTouched || isTransfer) return;
    const c = await suggestCategory({ note: state.note, type: state.type });
    if (c && cats.some(x => x.id === c)) {
      state.categoryId = c;
      $$('[data-cat]', root).forEach(x => x.classList.toggle('on', x.dataset.cat === c));
      drawNoteChips();
    }
  };
  $('#photo', root).onchange = async e => {
    const blobs = await compressPhotos([...e.target.files]);
    state.photos.push(...blobs);
    if (blobs.length) toast(`已附 ${state.photos.length} 張照片，記帳時一起存`);
    renderAdd(root);
  };
  $$('[data-quick]', root).forEach(b => b.onclick = () => once(async () => {
    const q = await db.get('quick', Number(b.dataset.quick));
    if (!q) return toast('這個常用項目已被刪除');
    // 常用項目有設定付款方式就用它的，沒有就用這個類型上次用的
    const p = q.accountId ? { accountId: q.accountId, channelId: q.channelId } : await lastPay(q.type);
    const res = await saveTx({ type: q.type, amount: q.amount, categoryId: q.categoryId, date: ymd(), note: q.note || q.label, source: 'quick',
      accountId: p.accountId, channelId: p.channelId });
    toastSaved(`已記錄 ${q.label} ${money(q.amount)}（可在明細修改）`, res);
  }));
  $('#add-quick', root).onclick = () => openQuickEditor(isTransfer ? {} : { type: state.type, categoryId: state.categoryId }, () => renderAdd(root));

  $$('[data-k]', root).forEach(b => b.onclick = async () => {
    const k = b.dataset.k;
    if (k === 'ok') return once(submit);
    if (k === '⌫') state.expr = state.expr.slice(0, -1);
    else if (k === '+' || k === '-') {
      if (!state.expr || /[+-]$/.test(state.expr)) return;
      state.expr += k;
    } else if (k === '.') {
      const last = state.expr.split(/[+-]/).pop();
      if (!last.includes('.')) state.expr += (last ? '.' : '0.');
    } else {
      if (state.expr.replace(/[^\d]/g, '').length > 12) return;
      state.expr += k;
    }
    refresh();
  });

  // 存檔中再按 ✓ 或常用項目會被忽略，避免連點記成兩筆
  async function once(fn) {
    if (saving) return;
    saving = true;
    // 存檔失敗時整筆取消，畫面上的金額、備註、照片都保留，可以直接再按一次
    try { await fn(); } catch (err) { toast(saveErrorMsg(err), 'over'); } finally { saving = false; }
  }

  async function submit() {
    const amount = evalExpr(state.expr);
    if (!(amount > 0)) return toast('請輸入金額');
    if (looksLikeCardPayment({ type: state.type, note: state.note }) && !confirm(CARD_PAYMENT_HINT)) return;
    if (isTransfer) {
      if (!pay.accountId || !pay.toAccountId) return toast('請選擇轉出和轉入的帳戶');
      if (pay.accountId === pay.toAccountId) return toast('轉出和轉入不能是同一個帳戶');
    }
    const res = await saveTx({
      type: state.type, amount, categoryId: isTransfer ? undefined : state.categoryId, date: state.date,
      note: state.note.trim(), source: 'manual', ...pay,
    }, { newPhotos: state.photos });
    toastSaved(isTransfer ? `已記錄轉帳 ${money(amount)}` : `已記錄 ${money(amount)}`, res);
    state.expr = ''; state.note = ''; state.date = ymd(); state.dateTouched = false; state.catTouched = false; state.photos = [];
    state.pay = {}; // 下一筆重新帶「上次用的」
    renderAdd(root);
  }

  $('#btn-qr', root).onclick = () => startQrScan();
  $('#btn-ai', root).onclick = () => startPhotoAi();
}
