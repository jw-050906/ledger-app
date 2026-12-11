// 共用的交易編輯／確認表單（彈出視窗）：編輯明細、確認 QR 或 AI 辨識結果都用這個
import { db } from '../db.js';
import { getCategories } from '../categories.js';
import { $, $$, esc, money, ymd, toast, openModal, closeModal } from '../util.js';
import { monthUsage, checkBudgetAlert } from '../budget-calc.js';
import { compressPhoto, addPhotos, viewPhoto } from '../photos.js';
import { learn, suggestCategory } from '../rules.js';
import { openQuickEditor, openRecurringEditor } from './manage.js';

// opts.photos：要預先附上的照片（File/Blob），例如 AI 辨識用的那張
export async function openTxEditor(tx, { title = '編輯', onSaved, photos = [] } = {}) {
  const t = { type: 'expense', amount: 0, categoryId: '', date: ymd(), note: '', store: '', items: [], ...tx };
  const isEdit = !!t.id;
  const existing = isEdit ? await db.photosOf(t.id) : [];
  const removed = new Set();
  const pending = [];
  for (const p of photos) pending.push(await compressPhoto(p));
  const urls = [];
  let catTouched = isEdit || !!t.categoryId;

  const render = async () => {
    urls.forEach(u => URL.revokeObjectURL(u)); urls.length = 0;
    const cats = await getCategories(t.type);
    if (!cats.some(c => c.id === t.categoryId)) t.categoryId = cats[0].id;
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
      </div>
      <div class="field"><label>金額</label>
        <input id="f-amount" type="number" inputmode="decimal" min="0" step="1" value="${esc(t.amount || '')}"></div>
      <div class="field"><label>分類</label>
        <div class="cat-grid">${cats.map(c => `
          <button data-cat="${esc(c.id)}" class="${c.id === t.categoryId ? 'on' : ''}"><span class="ic">${esc(c.icon)}</span>${esc(c.name)}</button>`).join('')}
        </div></div>
      <div class="row">
        <div class="field grow"><label>日期</label><input id="f-date" type="date" value="${esc(t.date)}"></div>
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
      <div class="row" style="margin-top:8px">
        <button class="btn sm grow" data-act="quick">⭐ 存成常用項目</button>
        <button class="btn sm grow" data-act="recur">🔁 設為固定收支</button>
      </div>
      ${isEdit ? '<button class="btn danger block" style="margin-top:8px" data-act="delete">刪除這筆</button>' : ''}
    `);

    const sync = () => {
      t.amount = Number($('#f-amount', box).value) || 0;
      t.date = $('#f-date', box).value || ymd();
      t.store = $('#f-store', box).value.trim();
      t.note = $('#f-note', box).value.trim();
    };
    // 還沒手動選分類時，依店家／備註自動帶入學到的分類
    const autoCat = async () => {
      if (catTouched) return;
      sync();
      const c = await suggestCategory(t);
      if (c && c !== t.categoryId && (await getCategories(t.type)).some(x => x.id === c)) {
        t.categoryId = c;
        $$('[data-cat]', box).forEach(x => x.classList.toggle('on', x.dataset.cat === c));
      }
    };
    $('#f-store', box).onchange = autoCat;
    $('#f-note', box).onchange = autoCat;

    $$('[data-type]', box).forEach(b => b.onclick = () => { sync(); t.type = b.dataset.type; t.categoryId = ''; catTouched = false; render(); });
    $$('[data-cat]', box).forEach(b => b.onclick = () => {
      t.categoryId = b.dataset.cat; catTouched = true;
      $$('[data-cat]', box).forEach(x => x.classList.toggle('on', x === b));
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
      for (const f of e.target.files) pending.push(await compressPhoto(f));
      render();
    };
    const done = () => { urls.forEach(u => URL.revokeObjectURL(u)); closeModal(); };
    $('[data-act=close]', box).onclick = done;
    $('[data-act=save]', box).onclick = async e => {
      sync();
      if (!(t.amount > 0)) return toast('請輸入金額');
      e.target.disabled = true;
      const res = await saveTx(t, { newPhotos: pending, removedPhotoIds: [...removed] });
      done();
      toastSaved(isEdit ? '已更新' : `已記錄 ${money(t.amount)}`, res);
      onSaved?.();
    };
    $('[data-act=quick]', box).onclick = () => { sync(); openQuickEditor({ ...t, label: t.note || t.store }); };
    $('[data-act=recur]', box).onclick = () => { sync(); openRecurringEditor({ ...t, startDate: t.date }); };
    const del = $('[data-act=delete]', box);
    if (del) del.onclick = async () => {
      if (!confirm('確定刪除這筆紀錄（含照片）？')) return;
      await db.deleteTx(t.id);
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
  const rec = { ...t, amount: Math.round(t.amount * 100) / 100 };
  const id = rec.id ? (await db.put('transactions', rec), rec.id) : await db.addTx(rec);
  if (newPhotos.length || removedPhotoIds.length) {
    for (const pid of removedPhotoIds) await db.del('photos', pid);
    await addPhotos(id, newPhotos);
    const saved = await db.get('transactions', id);
    saved.photoCount = (await db.photosOf(id)).length;
    await db.put('transactions', saved);
  }
  if (rec.source !== 'recurring') await learn(rec);
  const alert = before ? await checkBudgetAlert(rec, before) : null;
  window.dispatchEvent(new Event('ledger:changed'));
  return { id, alert };
}

// 「已記錄」與預算提醒合併成一則顯示，提醒才不會被後面的訊息蓋掉
export function toastSaved(msg, res) {
  if (res?.alert) toast(`${msg}。${res.alert.msg}`, res.alert.level);
  else toast(msg);
}
