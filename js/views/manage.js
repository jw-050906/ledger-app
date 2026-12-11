// 常用項目、固定收支、分類習慣的管理介面
import { db } from '../db.js';
import { getCategories, catMap } from '../categories.js';
import { $, $$, esc, money, ymd, toast } from '../util.js';
import { FREQS, nextDate, runRecurring, lastBefore } from '../recurring.js';
import { listRules, deleteRule } from '../rules.js';

// 疊在原本視窗上面的第二層視窗，關掉後回到原本的編輯畫面
function openSheet(html) {
  const ov = document.createElement('div');
  ov.className = 'modal';
  ov.style.zIndex = 45;
  ov.innerHTML = `<div class="modal-box">${html}</div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.addEventListener('click', e => { if (e.target === ov) close(); });
  return { box: ov.firstElementChild, close };
}

async function catGrid(type, selected) {
  const cats = await getCategories(type);
  const sel = cats.some(c => c.id === selected) ? selected : cats[0].id;
  return { sel, html: `<div class="cat-grid">${cats.map(c =>
    `<button data-cat="${esc(c.id)}" class="${c.id === sel ? 'on' : ''}"><span class="ic">${esc(c.icon)}</span>${esc(c.name)}</button>`).join('')}</div>` };
}

function changed() { window.dispatchEvent(new Event('ledger:changed')); }

// ───────── 常用項目 ─────────
export async function openQuickEditor(item = {}, onDone) {
  const q = { type: 'expense', amount: '', categoryId: '', label: '', note: '', ...item };
  const isEdit = !!q.id && !q.date; // 從交易帶入時有 date，不算編輯既有常用項目
  if (!isEdit) delete q.id;
  const draw = async () => {
    const g = await catGrid(q.type, q.categoryId);
    q.categoryId = g.sel;
    const { box, close } = openSheet(`
      <h2 style="font-size:1.1rem">${isEdit ? '編輯常用項目' : '新增常用項目'}</h2>
      <div class="seg" style="margin-bottom:10px">
        <button data-ty="expense" class="${q.type === 'expense' ? 'on' : ''}">支出</button>
        <button data-ty="income" class="${q.type === 'income' ? 'on' : ''}">收入</button>
      </div>
      <div class="row">
        <div class="field grow"><label>名稱（顯示在記帳頁）</label><input id="q-label" maxlength="10" value="${esc(q.label)}" placeholder="例：早餐"></div>
        <div class="field" style="width:110px"><label>金額</label><input id="q-amt" type="number" inputmode="decimal" value="${esc(q.amount || '')}"></div>
      </div>
      <div class="field"><label>分類</label>${g.html}</div>
      <div class="row">
        ${isEdit ? '<button class="btn danger grow" id="q-del">刪除</button>' : '<button class="btn grow" id="q-cancel">取消</button>'}
        <button class="btn primary grow" id="q-save">儲存</button>
      </div>
    `);
    const sync = () => { q.label = $('#q-label', box).value.trim(); q.amount = Number($('#q-amt', box).value) || 0; };
    $$('[data-ty]', box).forEach(b => b.onclick = () => { sync(); q.type = b.dataset.ty; q.categoryId = ''; close(); draw(); });
    $$('[data-cat]', box).forEach(b => b.onclick = () => {
      q.categoryId = b.dataset.cat; $$('[data-cat]', box).forEach(x => x.classList.toggle('on', x === b));
    });
    const c = $('#q-cancel', box); if (c) c.onclick = close;
    const d = $('#q-del', box); if (d) d.onclick = async () => {
      if (!confirm(`刪除常用項目「${q.label}」？（已經記下的紀錄會保留）`)) return;
      await db.del('quick', q.id); close(); toast('已刪除'); changed(); onDone?.();
    };
    $('#q-save', box).onclick = async () => {
      sync();
      if (!q.label) return toast('請輸入名稱');
      if (!(q.amount > 0)) return toast('請輸入金額');
      const rec = { label: q.label, type: q.type, amount: q.amount, categoryId: q.categoryId, note: q.note || q.label,
        order: q.order ?? Date.now() };
      if (isEdit) rec.id = q.id;
      await db.put('quick', rec);
      close(); toast('已存成常用項目'); changed(); onDone?.();
    };
  };
  await draw();
}

// ───────── 固定收支 ─────────
export async function openRecurringEditor(item = {}, onDone) {
  const r = { type: 'expense', amount: '', categoryId: '', note: '', store: '', freq: 'monthly', startDate: ymd(), active: true, ...item };
  const isEdit = !!r.id && !!r.freq && !item.date; // 從交易帶入時有 date
  if (!isEdit) { delete r.id; delete r.lastRun; }
  const draw = async () => {
    const g = await catGrid(r.type, r.categoryId);
    r.categoryId = g.sel;
    const { box, close } = openSheet(`
      <h2 style="font-size:1.1rem">${isEdit ? '編輯固定收支' : '新增固定收支'}</h2>
      <div class="seg" style="margin-bottom:10px">
        <button data-ty="expense" class="${r.type === 'expense' ? 'on' : ''}">支出</button>
        <button data-ty="income" class="${r.type === 'income' ? 'on' : ''}">收入</button>
      </div>
      <div class="row">
        <div class="field grow"><label>名稱／備註</label><input id="r-note" value="${esc(r.note || r.store)}" placeholder="例：房租、Netflix、薪水"></div>
        <div class="field" style="width:110px"><label>金額</label><input id="r-amt" type="number" inputmode="decimal" value="${esc(r.amount || '')}"></div>
      </div>
      <div class="field"><label>分類</label>${g.html}</div>
      <div class="row">
        <div class="field grow"><label>頻率</label>
          <select id="r-freq">${Object.entries(FREQS).map(([k, v]) => `<option value="${k}" ${k === r.freq ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div class="field grow"><label>${isEdit ? '起算日' : '第一次入帳日'}</label><input id="r-start" type="date" value="${esc(r.startDate)}"></div>
      </div>
      <p class="small muted">到了日期，打開 App 時會自動記一筆（標示「固定」）。若第一次入帳日在今天以前，會把之前的也補記。</p>
      ${isEdit ? `<label class="row small" style="margin-bottom:10px"><input type="checkbox" id="r-active" ${r.active ? 'checked' : ''}> 啟用中</label>` : ''}
      <div class="row">
        ${isEdit ? '<button class="btn danger grow" id="r-del">刪除</button>' : '<button class="btn grow" id="r-cancel">取消</button>'}
        <button class="btn primary grow" id="r-save">儲存</button>
      </div>
    `);
    const sync = () => {
      r.note = $('#r-note', box).value.trim(); r.amount = Number($('#r-amt', box).value) || 0;
      r.freq = $('#r-freq', box).value; r.startDate = $('#r-start', box).value || ymd();
      const a = $('#r-active', box); if (a) r.active = a.checked;
    };
    $$('[data-ty]', box).forEach(b => b.onclick = () => { sync(); r.type = b.dataset.ty; r.categoryId = ''; close(); draw(); });
    $$('[data-cat]', box).forEach(b => b.onclick = () => {
      r.categoryId = b.dataset.cat; $$('[data-cat]', box).forEach(x => x.classList.toggle('on', x === b));
    });
    const c = $('#r-cancel', box); if (c) c.onclick = close;
    const d = $('#r-del', box); if (d) d.onclick = async () => {
      if (!confirm('刪除這個固定收支？（已經記下的紀錄會保留）')) return;
      await db.del('recurring', r.id); close(); toast('已刪除'); changed(); onDone?.();
    };
    $('#r-save', box).onclick = async () => {
      sync();
      if (!r.note) return toast('請輸入名稱');
      if (!(r.amount > 0)) return toast('請輸入金額');
      const rec = { type: r.type, amount: r.amount, categoryId: r.categoryId, note: r.note, store: '',
        freq: r.freq, startDate: r.startDate, active: r.active, lastRun: r.lastRun || null };
      if (isEdit) rec.id = r.id;
      // 從交易帶入時，那一筆已經記過了，從下一期開始自動記
      if (!isEdit && item.date && item.date === r.startDate) rec.lastRun = r.startDate;
      // 從停用改回啟用：停用期間的各期預設不補記，除非使用者選擇補記
      if (isEdit && !item.active && rec.active) {
        const skipTo = lastBefore(rec);
        if (skipTo && skipTo !== rec.lastRun) {
          const missed = [];
          for (let d = nextDate(rec); d && d <= skipTo; d = nextDate(rec, d)) missed.push(d);
          if (!confirm(`停用期間有 ${missed.length} 期沒有入帳（${missed[0]}${missed.length > 1 ? ` ～ ${missed.at(-1)}` : ''}）。\n要補記這些期數嗎？\n\n按「確定」補記，按「取消」不補記，從今天起照常記。`)) rec.lastRun = skipTo;
        }
      }
      // 編輯期間若補記已推進 lastRun，保留較新的值，避免把舊值寫回而重複入帳
      await db.transact(['recurring'], t => {
        const s = t.objectStore('recurring');
        if (!isEdit) return s.put(rec);
        s.get(r.id).onsuccess = e => {
          const cur = e.target.result;
          if (cur?.lastRun && (!rec.lastRun || cur.lastRun > rec.lastRun)) rec.lastRun = cur.lastRun;
          s.put(rec);
        };
      });
      const n = await runRecurring();
      close();
      toast(n ? `已儲存，並補記 ${n} 筆` : '已儲存固定收支');
      changed(); onDone?.();
    };
  };
  await draw();
}

// ───────── 設定頁的三個區塊 ─────────
export async function manageSectionsHtml() {
  const cats = await catMap();
  const quick = (await db.all('quick')).sort((a, b) => a.order - b.order);
  const rec = await db.all('recurring');
  const rules = (await listRules()).sort((a, b) => b.hits - a.hits);
  return `
    <div class="card">
      <div class="row between"><h2>⭐ 常用項目</h2><button class="btn sm" id="m-add-quick">＋ 新增</button></div>
      ${quick.length ? quick.map(q => `<div class="list-row" data-quick="${esc(q.id)}">
        <span>${esc(cats[q.categoryId]?.icon || '❓')}</span><span class="grow">${esc(q.label)}</span>
        <strong>${money(q.amount)}</strong><span class="muted">›</span></div>`).join('')
        : '<p class="small muted">在記帳頁上方一鍵記帳，例如「早餐 $60」。</p>'}
    </div>
    <div class="card">
      <div class="row between"><h2>🔁 固定收支</h2><button class="btn sm" id="m-add-rec">＋ 新增</button></div>
      ${rec.length ? rec.map(r => `<div class="list-row" data-rec="${esc(r.id)}" style="${r.active ? '' : 'opacity:.5'}">
        <span>${esc(cats[r.categoryId]?.icon || '❓')}</span>
        <span class="grow">${esc(r.note)}<br><span class="small muted">${FREQS[r.freq]}・下次 ${r.active ? nextDate(r) : '已停用'}</span></span>
        <strong class="${r.type === 'income' ? 'txt-ok' : ''}">${money(r.amount)}</strong><span class="muted">›</span></div>`).join('')
        : '<p class="small muted">房租、訂閱、薪水等，到期自動記帳。</p>'}
    </div>
    <div class="card">
      <h2>🧠 學到的分類習慣</h2>
      ${rules.length ? `<p class="small muted">輸入這些店家或備註時，會自動選對應分類。改選別的分類並儲存，就會更新。</p>
        ${rules.slice(0, 30).map(r => `<div class="list-row">
          <span>${esc(cats[r.categoryId]?.icon || '❓')}</span><span class="grow">${esc(r.key)}</span>
          <span class="small muted">${esc(cats[r.categoryId]?.name || '')}</span>
          <button class="btn sm" data-rule="${esc(r.key)}">忘記</button></div>`).join('')}`
        : '<p class="small muted">記帳時填了店家或備註，App 就會記住你選的分類。</p>'}
    </div>`;
}

export function bindManageSections(root, rerender) {
  $('#m-add-quick', root).onclick = () => openQuickEditor({}, rerender);
  $('#m-add-rec', root).onclick = () => openRecurringEditor({}, rerender);
  $$('[data-quick]', root).forEach(el => el.onclick = async () =>
    openQuickEditor(await db.get('quick', Number(el.dataset.quick)), rerender));
  $$('[data-rec]', root).forEach(el => el.onclick = async () =>
    openRecurringEditor(await db.get('recurring', Number(el.dataset.rec)), rerender));
  $$('[data-rule]', root).forEach(b => b.onclick = async () => { await deleteRule(b.dataset.rule); rerender(); });
}
