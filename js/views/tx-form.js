// 共用的交易編輯／確認表單（彈出視窗）：編輯明細、確認 QR 或 AI 辨識結果都用這個
import { db } from '../db.js';
import { getCategories, catIcon } from '../categories.js';
import { $, $$, esc, money, ymd, isValidYmd, toast, openModal, closeModal, setBackdropGuard, roundMoney } from '../util.js';
import { monthUsage, checkBudgetAlert } from '../budget-calc.js';
import { compressPhotos, viewPhoto } from '../photos.js';
import { learn, suggestCategory } from '../rules.js';
import { openQuickEditor, openRecurringEditor } from './manage.js';
import { lastPay, rememberPay, normalizePay, getAccounts, looksLikeCardPayment, CARD_PAYMENT_HINT } from '../accounts.js';
import { payText, pickPay, pickAccount, accText } from './pay-picker.js';

// opts.photos：要預先附上的照片（File/Blob），例如 AI 辨識用的那張
// opts.rawDate：辨識到但不是有效日期的原始文字，用來提示使用者自己選日期
export async function openTxEditor(tx, { title = '編輯', onSaved, photos = [], rawDate = '' } = {}) {
  const t = { type: 'expense', amount: 0, categoryId: '', date: ymd(), note: '', store: '', items: [], ...tx };
  if (t.date == null) t.date = ymd();
  const isEdit = !!t.id;
  // 新紀錄（掃發票、AI 辨識、繳費按鈕）沒帶付款方式時，帶這個類型上次用的；編輯舊紀錄則保持原樣（可能是未指定）
  let payTouched = isEdit || !!t.accountId;
  const fillPay = async () => {
    if (payTouched) return;
    const p = await lastPay(t.type);
    const usable = new Set((await getAccounts()).map(a => a.id));
    if (t.toAccountId && !usable.has(t.toAccountId)) t.toAccountId = '';
    t.accountId = p.accountId || ''; t.channelId = p.channelId || '';
    if (t.type === 'transfer' && !t.toAccountId) t.toAccountId = p.toAccountId || '';
    if (t.type === 'transfer' && t.accountId === t.toAccountId) t.accountId = ''; // 例如「繳費」時上次是從這張卡轉出
  };
  await fillPay();
  // 編輯既有紀錄時，原本的分類可能已被刪除：保留原值（顯示為未分類），不偷偷換成別的分類
  const origCat = isEdit ? { id: t.categoryId, type: t.type } : null;
  // 壞掉的照片（沒有影像資料）不顯示，避免整個編輯器打不開
  const existing = isEdit ? (await db.photosOf(t.id)).filter(p => p.blob) : [];
  const removed = new Set();
  const pending = await compressPhotos(photos);
  const urls = [];
  let catTouched = isEdit || !!t.categoryId;
  // 用來判斷有沒有未儲存的修改（點背景關閉時要不要先問）
  const snapshot = () => JSON.stringify([t.type, t.amount, t.categoryId, t.date, t.store, t.note, t.accountId, t.channelId, t.toAccountId, pending.length, removed.size]);
  let initial = null; // 第一次畫好表單後，以輸入框實際的值為準記下來
  let busy = false;   // 儲存或刪除進行中：這段期間不能關閉視窗，避免以為取消了其實已經存進去
  // 只有辨識到的原始日期真的無效時才提它；使用者自己清空日期就只說「請選擇日期」
  const badRaw = rawDate && !isValidYmd(rawDate) ? rawDate : '';
  const dateMsgText = () => !t.date ? `${badRaw ? `辨識到的日期「${badRaw}」無效，` : ''}請選擇日期`
    : t.date > ymd() ? '這個日期在未來，請確認是否正確' : '';

  const render = async () => {
    urls.forEach(u => URL.revokeObjectURL(u)); urls.length = 0;
    const isTransfer = t.type === 'transfer';
    const cats = isTransfer ? [] : await getCategories(t.type);
    // 日期無效（例如 2026-02-31）時不偷偷換成今天，留空並請使用者自己選
    if (t.date && !isValidYmd(t.date)) t.date = '';
    const dateMsg = dateMsgText();
    const keepDeleted = !!origCat?.id && t.categoryId === origCat.id && t.type === origCat.type;
    const catMissing = !cats.some(c => c.id === t.categoryId);
    if (!isTransfer && catMissing && !keepDeleted) t.categoryId = cats[0].id;
    const catMsg = !isTransfer && catMissing && keepDeleted ? '原本的分類已被刪除，這筆目前是「未分類」。可以選一個新分類，不選就維持原樣。' : '';
    const thumbs = [
      ...existing.filter(p => !removed.has(p.id)).map(p => ({ key: 'e' + p.id, blob: p.blob })),
      ...pending.map((b, i) => ({ key: 'p' + i, blob: b })),
    ].map(p => { const u = URL.createObjectURL(p.blob); urls.push(u); return { ...p, url: u }; });

    const box = openModal(`
      <div class="row between" style="margin-bottom:10px">
        <h2 style="margin:0;font-size:1.1rem">${esc(title)}</h2>
        <button class="btn sm" data-act="close">取消</button>
      </div>
      <div class="seg" style="margin-bottom:10px">
        <button data-type="expense" class="${t.type === 'expense' ? 'on' : ''}">支出</button>
        <button data-type="income" class="${t.type === 'income' ? 'on' : ''}">收入</button>
        <button data-type="transfer" class="${isTransfer ? 'on' : ''}">轉帳</button>
      </div>
      <div class="field"><label>金額</label>
        <input id="f-amount" type="number" inputmode="decimal" min="0" step="1" value="${esc(t.amount || '')}"></div>
      ${isTransfer ? `<div class="field"><label>帳戶</label><div class="transfer-row">
          <button class="pay-btn grow" id="f-from"><span class="small muted">從</span> ${await accText(t.accountId)}</button>
          <span class="muted">→</span>
          <button class="pay-btn grow" id="f-to"><span class="small muted">到</span> ${await accText(t.toAccountId)}</button>
        </div><p class="small muted" style="margin:4px 0 0">轉帳不算支出或收入，只改變兩個帳戶的金額。</p></div>`
      : `<div class="field"><label>分類</label>
        <div class="cat-grid">${cats.map(c => `
          <button data-cat="${esc(c.id)}" class="${c.id === t.categoryId ? 'on' : ''}">${catIcon(c)}${esc(c.name)}</button>`).join('')}
        </div>${catMsg ? `<p class="small txt-warn" id="f-cat-msg" style="margin:4px 0 0">⚠️ ${esc(catMsg)}</p>` : ''}</div>
      <div class="field"><label>${t.type === 'expense' ? '付款方式' : '入帳帳戶'}</label>
        <button class="pay-btn block" id="f-pay">${await payText(t, t.type)} <span class="muted pay-chev">›</span></button></div>`}
      <div class="row">
        <div class="field grow"><label>日期</label><input id="f-date" type="date" value="${esc(t.date)}">
          <p class="small txt-warn" id="f-date-msg" style="margin:4px 0 0" ${dateMsg ? '' : 'hidden'}>${dateMsg ? `⚠️ ${esc(dateMsg)}` : ''}</p></div>
        <div class="field grow"><label>店家</label><input id="f-store" value="${esc(t.store)}" placeholder="選填"></div>
      </div>
      <div class="field"><label>備註</label><input id="f-note" value="${esc(t.note)}" placeholder="選填"></div>
      <div class="field"><label>照片</label>
        <div class="photo-row">
          ${thumbs.map(p => `<div class="thumb"><img src="${p.url}" data-view="${p.url}"><button data-rm="${p.key}" aria-label="移除">×</button></div>`).join('')}
          <label class="thumb add">＋<input type="file" accept="image/*" multiple id="f-photo" hidden></label>
        </div></div>
      ${t.invoiceNo ? `<p class="small muted">發票號碼：${esc(t.invoiceNo)}</p>` : ''}
      ${t.items?.length ? `<details class="card small"><summary>品項（${t.items.length}）</summary>
        <table class="items-table">${t.items.map(i => `<tr><td>${esc(i.name)}</td><td>×${esc(i.qty)}</td><td>${money(i.price * i.qty)}</td></tr>`).join('')}</table>
      </details>` : ''}
      <button class="btn primary block" data-act="save">${isEdit ? '儲存變更' : '記一筆'}</button>
      ${isTransfer ? '' : `<div class="row" style="margin-top:8px">
        <button class="btn sm grow" data-act="quick">⭐ 存成常用項目</button>
        <button class="btn sm grow" data-act="recur">🔁 設為固定收支</button>
      </div>`}
      ${isEdit ? '<button class="btn danger block" style="margin-top:8px" data-act="delete">刪除這筆</button>' : ''}
    `);

    const sync = () => {
      t.amount = Number($('#f-amount', box).value) || 0;
      t.date = $('#f-date', box).value;
      t.store = $('#f-store', box).value.trim();
      t.note = $('#f-note', box).value.trim();
    };
    // 還沒手動選分類時，依店家／備註自動帶入學到的分類
    const autoCat = async () => {
      if (catTouched || t.type === 'transfer') return;
      sync();
      const c = await suggestCategory(t);
      if (c && c !== t.categoryId && (await getCategories(t.type)).some(x => x.id === c)) {
        t.categoryId = c;
        $$('[data-cat]', box).forEach(x => x.classList.toggle('on', x.dataset.cat === c));
      }
    };
    $('#f-store', box).onchange = autoCat;
    $('#f-note', box).onchange = autoCat;

    $$('[data-type]', box).forEach(b => b.onclick = async () => {
      sync();
      const from = t.type;
      t.type = b.dataset.type;
      // 切回原本的類型時恢復原本的分類，看一下別的類型再切回來不會默默換掉分類
      t.categoryId = origCat && t.type === origCat.type ? origCat.id : '';
      catTouched = !!t.categoryId;
      // 編輯時保留原本的帳戶：例如誤記成支出的繳卡費改成轉帳，轉出帳戶不變
      if (from === 'transfer' || t.type === 'transfer') t.channelId = '';
      await fillPay();
      render();
    });
    const payBtn = $('#f-pay', box);
    if (payBtn) payBtn.onclick = async () => {
      sync();
      const p = await pickPay({ type: t.type, pay: t });
      if (!p) return;
      t.accountId = p.accountId; t.channelId = p.channelId; payTouched = true;
      render();
    };
    const pickSide = (key, other, title) => async () => {
      sync();
      const id = await pickAccount({ title, selected: t[key], exclude: t[other] });
      if (!id) return;
      t[key] = id; payTouched = true;
      render();
    };
    const fFrom = $('#f-from', box), fTo = $('#f-to', box);
    if (fFrom) fFrom.onclick = pickSide('accountId', 'toAccountId', '從哪個帳戶轉出');
    if (fTo) fTo.onclick = pickSide('toAccountId', 'accountId', '轉到哪個帳戶');
    $$('[data-cat]', box).forEach(b => b.onclick = () => {
      t.categoryId = b.dataset.cat; catTouched = true;
      $$('[data-cat]', box).forEach(x => x.classList.toggle('on', x === b));
      const catMsgEl = $('#f-cat-msg', box);
      if (catMsgEl) catMsgEl.hidden = true; // 已選了新分類，不用再提示
    });
    $$('[data-view]', box).forEach(img => img.onclick = () => viewPhoto(img.dataset.view));
    $$('[data-rm]', box).forEach(b => b.onclick = () => {
      sync();
      const k = b.dataset.rm;
      if (k[0] === 'e') removed.add(Number(k.slice(1)));
      else pending.splice(Number(k.slice(1)), 1);
      render();
    });
    $('#f-photo', box).onchange = async e => {
      sync();
      pending.push(...await compressPhotos([...e.target.files]));
      render();
    };
    // 只更新提示文字，不重繪整個表單（重繪會搶走正在輸入日期的焦點）
    $('#f-date', box).onchange = () => {
      sync();
      const m = dateMsgText(), el = $('#f-date-msg', box);
      el.hidden = !m;
      el.textContent = m ? `⚠️ ${m}` : '';
    };
    const done = () => { urls.forEach(u => URL.revokeObjectURL(u)); closeModal(); };
    // 點背景關閉：掃描或 AI 辨識的新紀錄還沒存、或改過內容時先確認，避免辨識結果或修改不見
    if (initial === null) { sync(); initial = snapshot(); }
    setBackdropGuard(() => {
      if (busy) return false;
      sync();
      if ((!isEdit || snapshot() !== initial) && !confirm(isEdit ? '修改還沒儲存，確定要關閉嗎？' : '這筆還沒記下來，確定要關閉嗎？')) return false;
      done();
      return true;
    });
    $('[data-act=close]', box).onclick = () => { if (!busy) done(); };
    $('[data-act=save]', box).onclick = async e => {
      sync();
      if (!(t.amount > 0)) return toast('請輸入金額');
      if (!isValidYmd(t.date)) return toast('請選擇日期');
      if (!isEdit && looksLikeCardPayment(t) && !confirm(CARD_PAYMENT_HINT)) return;
      if (t.type === 'transfer') {
        if (!t.accountId || !t.toAccountId) return toast('請選擇轉出和轉入的帳戶');
        if (t.accountId === t.toAccountId) return toast('轉出和轉入不能是同一個帳戶');
      }
      e.target.disabled = true;
      busy = true;
      let res;
      try { res = await saveTx(t, { newPhotos: pending, removedPhotoIds: [...removed] }); }
      catch (err) { e.target.disabled = false; return toast(saveErrorMsg(err), 'over'); }
      finally { busy = false; }
      done();
      toastSaved(isEdit ? '已更新' : t.type === 'transfer' ? `已記錄轉帳 ${money(t.amount)}` : `已記錄 ${money(t.amount)}`, res);
      onSaved?.();
    };
    const qBtn = $('[data-act=quick]', box), rBtn = $('[data-act=recur]', box);
    if (qBtn) qBtn.onclick = () => { sync(); openQuickEditor({ ...t, label: t.note || t.store }); };
    if (rBtn) rBtn.onclick = () => {
      sync();
      if (!isValidYmd(t.date)) return toast('請先選擇日期');
      openRecurringEditor({ ...t, startDate: t.date });
    };
    const del = $('[data-act=delete]', box);
    if (del) del.onclick = async () => {
      if (!confirm('確定刪除這筆紀錄（含照片）？')) return;
      busy = true;
      try { await db.deleteTx(t.id); }
      catch (err) { return toast(`刪除失敗，紀錄沒有變動（${err?.message || err}）`, 'over'); }
      finally { busy = false; }
      done();
      toast('已刪除');
      window.dispatchEvent(new Event('ledger:changed'));
      onSaved?.();
    };
  };
  await render();
}

export async function saveTx(t, { newPhotos = [], removedPhotoIds = [], silentBudget = false } = {}) {
  const before = silentBudget ? null : await monthUsage();
  const rec = normalizePay({ ...t, amount: roundMoney(t.amount) });
  const id = await db.saveTxWithPhotos(rec, { newPhotos: newPhotos.filter(Boolean), removedPhotoIds });
  // 到這裡紀錄已經存好了。之後的學習分類、預算提醒只是附帶功能，
  // 失敗也不能讓畫面說「沒存進去」，否則使用者再按一次就會重複記帳
  let alert = null;
  try {
    if (rec.source !== 'recurring' && rec.type !== 'transfer') await learn(rec);
    // 記住這次的付款方式（新紀錄才記；改舊紀錄、自動補記、常用項目不算「上次用的」）
    if (!rec.id && !['recurring', 'quick'].includes(rec.source)) await rememberPay(rec);
    if (before) alert = await checkBudgetAlert(rec, before);
  } catch (err) { console.warn('存檔後的附帶步驟失敗', err); }
  window.dispatchEvent(new Event('ledger:changed'));
  return { id, alert };
}

// 儲存失敗時給使用者看的說明（整筆已取消，不會存一半）
export function saveErrorMsg(err) {
  const full = err?.name === 'QuotaExceededError';
  return full ? '手機儲存空間不足，這筆沒有存進去。可以刪掉一些照片後再試。'
    : `儲存失敗，這筆沒有存進去（${err?.message || err}）`;
}

// 「已記錄」與預算提醒合併成一則顯示，提醒才不會被後面的訊息蓋掉
export function toastSaved(msg, res) {
  if (res?.alert) toast(`${msg}。${res.alert.msg}`, res.alert.level);
  else toast(msg);
}
