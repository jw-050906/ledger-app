import { db, txRecord } from '../db.js';
import { getCategories, invalidateCategories, catMap } from '../categories.js';
import { $, $$, esc, toast, ymd, isValidYmd, openModal, closeModal } from '../util.js';
import { AI_MODELS } from '../ai-ocr.js';
import { FREQS } from '../recurring.js';
import { manageSectionsHtml, bindManageSections } from './manage.js';
import { APP_VERSION, checkForUpdate } from '../update.js';
import { base64ToBlob } from '../photos.js';
import { BACKUP_STORES, download, downloadFullBackup, markBackedUp, backupStatus, agoText, storagePersisted, requestPersistentStorage } from '../backup.js';

// 還原前檢查備份檔結構，有問題就丟出說明哪裡錯的錯誤
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string';
const isId = v => v === undefined || (Number.isInteger(v) && v > 0);
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const isType = v => v === 'expense' || v === 'income';
const isItem = i => isObj(i) && Number.isFinite(i.qty ?? 0) && Number.isFinite(i.price ?? 0);
const RECORD_CHECKS = {
  transactions: r => isId(r.id) && YMD.test(r.date) && Number.isFinite(r.amount) && isType(r.type)
    && (r.categoryId == null || isStr(r.categoryId)) && (r.items === undefined || (Array.isArray(r.items) && r.items.every(isItem)))
    && (r.invoiceNo === undefined || isStr(r.invoiceNo)) && (r.photoCount === undefined || (Number.isInteger(r.photoCount) && r.photoCount >= 0)),
  categories: r => isStr(r.id) && r.id && isStr(r.name) && isStr(r.icon) && isType(r.type),
  budgets: r => isStr(r.key) && r.key && Number.isFinite(r.amount),
  rules: r => isStr(r.key) && r.key && isStr(r.categoryId),
  recurring: r => isId(r.id) && isType(r.type) && r.freq in FREQS && Number.isFinite(r.amount) && isStr(r.categoryId) && YMD.test(r.startDate)
    && (r.lastRun == null || YMD.test(r.lastRun)),
  quick: r => isId(r.id) && isType(r.type) && isStr(r.label) && Number.isFinite(r.amount) && isStr(r.categoryId),
  photos: r => isId(r.id) && Number.isInteger(r.txId) && isStr(r.data),
};
const STORE_NAMES = { transactions: '紀錄', categories: '分類', budgets: '預算', rules: '分類習慣', recurring: '固定收支', quick: '常用項目', photos: '照片' };
function validateBackup(data) {
  for (const [s, ok] of Object.entries(RECORD_CHECKS)) {
    const list = data[s];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw new Error(`「${STORE_NAMES[s]}」格式不正確`);
    const bad = list.findIndex(r => !isObj(r) || !ok(r));
    if (bad < 0) continue;
    const r = list[bad];
    const hint = isObj(r) ? [r.date, r.name || r.label || r.note].filter(isStr).join(' ') : '';
    throw new Error(`第 ${bad + 1} 筆${STORE_NAMES[s]}${hint ? `（${hint}）` : ''}欄位不完整或格式錯誤`);
  }
}

export async function renderSettings(root) {
  const apiKey = await db.getSetting('apiKey', '');
  const model = await db.getSetting('aiModel', AI_MODELS[0].id);
  const cats = await getCategories();
  // 只要數量，不用把所有紀錄和照片讀進記憶體
  const count = await db.count('transactions');
  const photoN = await db.count('photos');
  const { lastBackup } = await backupStatus();
  const persisted = await storagePersisted();

  root.innerHTML = `
    <div class="card">
      <h2>🤖 AI 照片辨識</h2>
      <p class="small muted">掃不到電子發票 QR Code 時（傳統發票、收據），可用 Claude 讀照片。需要你自己的
        Claude API 金鑰（到 console.anthropic.com 申請），每張照片會產生少量 API 費用。金鑰只存在這支手機，不會放進備份檔。</p>
      <p class="small muted">建議在 Anthropic Console 為這把金鑰設定每月用量上限，萬一外洩損失也有限。不再使用時可以按「清除金鑰」。</p>
      <div class="field"><label>API 金鑰${apiKey ? `<span class="small muted">（已設定，結尾 ${esc(apiKey.slice(-4))}）</span>` : ''}</label>
        <input id="s-key" type="password" autocomplete="new-password" placeholder="${apiKey ? '留空表示沿用目前的金鑰' : 'sk-ant-...'}"></div>
      <div class="field"><label>模型</label>
        <select id="s-model">${AI_MODELS.map(m => `<option value="${m.id}" ${m.id === model ? 'selected' : ''}>${m.label}</option>`).join('')}</select></div>
      <button class="btn primary block" id="s-save-key">儲存</button>
      ${apiKey ? '<button class="btn danger block" style="margin-top:8px" id="s-clear-key">清除金鑰</button>' : ''}
    </div>

    <div class="card">
      <div class="row between"><h2>🏷️ 分類</h2><button class="btn sm" id="s-add-cat">＋ 新增</button></div>
      ${['expense', 'income'].map(type => `
        <p class="small muted" style="margin:6px 0">${type === 'expense' ? '支出' : '收入'}</p>
        <div class="cat-grid">${cats.filter(c => c.type === type).map(c =>
          `<button data-cat="${esc(c.id)}"><span class="ic">${esc(c.icon)}</span>${esc(c.name)}</button>`).join('')}</div>`).join('')}
      <p class="small muted">點分類可改名稱或圖示。</p>
    </div>

    ${await manageSectionsHtml()}

    <div class="card">
      <h2>💾 資料備份</h2>
      <p class="small muted">目前共 ${count} 筆紀錄、${photoN} 張照片，全部存在這支手機的瀏覽器中。建議定期備份；清除瀏覽器資料會一併刪除。</p>
      <p class="small" style="margin-top:6px">上次備份：${lastBackup ? `${esc(ymd(new Date(lastBackup)))}（${agoText(lastBackup)}）` : '<span class="txt-warn">還沒備份過</span>'}</p>
      ${persisted === null ? '' : persisted
        ? '<p class="small">儲存保護：已開啟（手機空間不足時，瀏覽器不會自動清除這些資料）</p>'
        : `<p class="small">儲存保護：<span class="txt-warn">未開啟</span>，手機空間不足時資料可能被瀏覽器清除。
             <button class="btn sm" id="s-persist">開啟</button></p>`}
      <p class="small" style="margin:8px 0 6px"><strong>完整備份</strong>（含照片、預算、常用、固定收支；不含 API 金鑰）</p>
      <div class="row">
        <button class="btn grow" id="s-backup">下載完整備份</button>
        <label class="btn grow" style="text-align:center">從備份還原<input type="file" accept=".json,application/json" id="s-restore" hidden></label>
      </div>
      <p class="small" style="margin:12px 0 6px"><strong>CSV</strong>（只有紀錄文字，可用 Excel 開）</p>
      <div class="row">
        <button class="btn grow" id="s-export">匯出 CSV</button>
        <label class="btn grow" style="text-align:center">匯入 CSV<input type="file" accept=".csv,text/csv" id="s-import" hidden></label>
      </div>
      <button class="btn danger block" style="margin-top:10px" id="s-wipe">清除全部紀錄</button>
    </div>
    <p class="small muted" style="text-align:center">在 iPhone Safari 點「分享 → 加入主畫面」，就能像 App 一樣使用。</p>
    <p class="small muted" style="text-align:center">版本 ${esc(APP_VERSION)}・<button class="linkish" id="s-update">檢查更新</button></p>
  `;

  bindManageSections(root, () => renderSettings(root));

  const backupBtn = $('#s-backup', root);
  backupBtn.onclick = async () => {
    backupBtn.disabled = true;
    try { if (await downloadFullBackup()) renderSettings(root); } finally { backupBtn.disabled = false; }
  };

  $('#s-restore', root).onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    let data;
    try { data = JSON.parse(await f.text()); } catch { return toast('檔案格式不正確'); }
    if (data?.app !== 'ledger') return toast('這不是記帳本的備份檔');
    let photos;
    try {
      validateBackup(data);
      // 照片先在 transaction 外轉好；壞掉的照片會在這裡就報錯，還沒動到任何資料
      photos = (data.photos || []).map((p, i) => {
        const { data: b64, type, ...rest } = p;
        try { return { ...rest, blob: base64ToBlob(b64, type) }; } catch { throw new Error(`第 ${i + 1} 張照片內容損壞`); }
      });
    } catch (err) {
      return toast(`備份檔有問題，沒有還原：${err.message}`, 'over');
    }
    if (!confirm(`用這個備份（${(data.transactions || []).length} 筆紀錄、${photos.length} 張照片）取代目前所有資料？目前的資料會被覆蓋。`)) return;
    try {
      // 清空與寫入在同一個 transaction：任何一筆寫不進去，就全部取消，原本的資料保持不變
      await db.transact([...BACKUP_STORES, 'photos'], t => {
        for (const s of [...BACKUP_STORES, 'photos']) t.objectStore(s).clear();
        for (const s of BACKUP_STORES) for (const rec of data[s] || []) t.objectStore(s).put(rec);
        for (const p of photos) t.objectStore('photos').put(p);
      });
    } catch (err) {
      return toast(`還原失敗，原本的資料沒有變動（${err.message || err.name}）`, 'over');
    }
    invalidateCategories();
    await markBackedUp(); // 目前的資料就是這份備份的內容
    toast('已還原備份');
    window.dispatchEvent(new Event('ledger:changed'));
    renderSettings(root);
  };

  $('#s-update', root).onclick = checkForUpdate;

  const persistBtn = $('#s-persist', root);
  if (persistBtn) persistBtn.onclick = async () => {
    const ok = await requestPersistentStorage({ force: true });
    toast(ok ? '已開啟儲存保護' : '瀏覽器沒有同意。把 App 加入主畫面、並常常使用，之後再試一次', ok ? undefined : 'warn');
    renderSettings(root);
  };

  // 金鑰不再顯示在輸入框裡（只顯示結尾 4 碼）；留空儲存就沿用原本的金鑰
  $('#s-save-key', root).onclick = async () => {
    const key = $('#s-key', root).value.trim();
    if (key) await db.setSetting('apiKey', key);
    await db.setSetting('aiModel', $('#s-model', root).value);
    toast('已儲存');
    renderSettings(root);
  };
  const clearKey = $('#s-clear-key', root);
  if (clearKey) clearKey.onclick = async () => {
    if (!confirm('確定從這支手機清除 API 金鑰？清除後要重新輸入才能使用 AI 辨識。')) return;
    try { await db.del('settings', 'apiKey'); }
    catch { return toast('清除失敗，請再試一次', 'over'); }
    toast('已清除金鑰');
    renderSettings(root);
  };

  const editCat = c => {
    const box = openModal(`
      <h2 style="font-size:1.1rem">${c ? '編輯分類' : '新增分類'}</h2>
      ${c ? '' : `<div class="seg" style="margin-bottom:10px"><button data-ty="expense" class="on">支出</button><button data-ty="income">收入</button></div>`}
      <div class="row">
        <div class="field" style="width:80px"><label>圖示</label><input id="c-icon" value="${esc(c?.icon || '🏷️')}" maxlength="4"></div>
        <div class="field grow"><label>名稱</label><input id="c-name" value="${esc(c?.name || '')}" maxlength="8"></div>
      </div>
      <div class="row"><button class="btn grow" id="c-cancel">取消</button><button class="btn primary grow" id="c-save">儲存</button></div>
    `);
    let type = c?.type || 'expense';
    $$('[data-ty]', box).forEach(b => b.onclick = () => { type = b.dataset.ty; $$('[data-ty]', box).forEach(x => x.classList.toggle('on', x === b)); });
    $('#c-cancel', box).onclick = closeModal;
    $('#c-save', box).onclick = async () => {
      const name = $('#c-name', box).value.trim();
      if (!name) return toast('請輸入名稱');
      const rec = c ? { ...c } : { id: 'c' + Date.now().toString(36), type, order: 50 };
      rec.name = name; rec.icon = $('#c-icon', box).value.trim() || '🏷️';
      await db.put('categories', rec);
      invalidateCategories(); closeModal(); renderSettings(root);
    };
  };
  $('#s-add-cat', root).onclick = () => editCat(null);
  $$('[data-cat]', root).forEach(b => b.onclick = () => editCat(cats.find(c => c.id === b.dataset.cat)));

  $('#s-export', root).onclick = async () => {
    const cm = await catMap();
    const txs = (await db.all('transactions')).sort((a, b) => a.date.localeCompare(b.date));
    // 文字欄位若以 = + - @ 或 Tab/換行開頭，Excel 會當成公式執行，所以前面加 ' 讓它保持文字（數字欄位不受影響）
    const q = v => {
      let s = String(v ?? '');
      // 原本就以 ' 開頭的也加，匯入時才能分辨並完整還原
      if (typeof v !== 'number' && /^[=+\-@\t\r']/.test(s)) s = "'" + s;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows = [['日期', '類型', '分類', '金額', '店家', '備註', '發票號碼', '品項', '來源']];
    for (const t of txs) rows.push([t.date, t.type === 'expense' ? '支出' : '收入', cm[t.categoryId]?.name || t.categoryId,
      t.amount, t.store, t.note, t.invoiceNo, (t.items || []).map(i => `${i.name}x${i.qty}@${i.price}`).join('; '), t.source]);
    const csv = '﻿' + rows.map(r => r.map(q).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `記帳備份-${ymd()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  $('#s-import', root).onchange = async e => {
    const f = e.target.files[0];
    e.target.value = ''; // 之後可以再選同一個檔案
    if (!f) return;
    let toAdd, badRows, dupCount;
    try {
      ({ toAdd, badRows, dupCount } = await planCsvImport(f));
    } catch (err) {
      return toast(`無法讀取這個 CSV（${err.message || err.name}）`, 'over');
    }
    const badNote = badRows.length ? `\n格式錯誤略過 ${badRows.length} 筆（第 ${badRows.slice(0, 10).join('、')}${badRows.length > 10 ? '…' : ''} 列）` : '';
    const dupNote = dupCount ? `\n已存在而略過 ${dupCount} 筆` : '';
    if (!toAdd.length) return alert(`沒有可匯入的紀錄。${dupNote}${badNote}`);
    const summary = `可匯入 ${toAdd.length} 筆${dupNote}${badNote}`;
    if (!confirm(`${summary}\n\n要匯入嗎？`)) return;
    try {
      await db.transact(['transactions'], t => { for (const tx of toAdd) t.objectStore('transactions').add(tx); });
    } catch (err) {
      return toast(`匯入失敗，沒有寫入任何紀錄（${err.message || err.name}）`, 'over');
    }
    toast(`已匯入 ${toAdd.length} 筆${dupCount ? `，略過重複 ${dupCount} 筆` : ''}${badRows.length ? `，格式錯誤 ${badRows.length} 筆` : ''}`);
    window.dispatchEvent(new Event('ledger:changed'));
    renderSettings(root);
  };

  $('#s-wipe', root).onclick = async () => {
    if (!confirm(`確定刪除全部 ${count} 筆紀錄？此動作無法復原，建議先匯出備份。`)) return;
    await db.clear('transactions');
    await db.clear('photos');
    toast('已清除');
    window.dispatchEvent(new Event('ledger:changed'));
    renderSettings(root);
  };
}

// 讀 CSV，整理出要匯入的紀錄、重複筆數與格式錯誤的列號（不寫入資料庫）
async function planCsvImport(file) {
  const rows = parseCsv((await file.text()).replace(/^\uFEFF/, ''));
  const cm = await catMap();
  const byName = Object.fromEntries(Object.values(cm).map(c => [c.name + '|' + c.type, c.id]));
  // 去重用「出現次數」比較：資料庫已有 2 筆相同的，檔案裡第 3 筆才匯入。
  // 這樣同一個檔案匯兩次會全部略過，但同一天合法的兩筆相同紀錄（例如兩次早餐）都會保留
  const key = t => t.invoiceNo ? 'inv|' + t.invoiceNo
    : ['sig', t.date, t.type, Number(t.amount), t.categoryId || '', t.store || '', t.note || ''].join('|');
  const have = new Map();
  for (const t of await db.all('transactions')) have.set(key(t), (have.get(key(t)) || 0) + 1);
  const inFile = new Map();
  const unquote = s => (s || '').replace(/^'(?=[=+\-@\t\r'])/, ''); // 還原匯出時為防公式加上的 '
  const toAdd = [], badRows = [];
  let dupCount = 0;
  rows.slice(1).forEach((r, i) => {
    if (!r.some(c => c && c.trim())) return; // 空白列
    const [dateR, typeL, catR, amountStr, storeR, noteR, invR, itemsR, sourceR] = r.map(unquote);
    // Excel 另存時常把日期改成 2026/1/5，統一成 2026-01-05
    const dm = String(dateR || '').trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    const date = dm ? `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}` : '';
    const amount = Number(String(amountStr || '').replace(/[,\s$＄]/g, ''));
    if (!isValidYmd(date) || !Number.isFinite(amount) || !(amount > 0)) { badRows.push(i + 2); return; }
    const type = typeL === '收入' ? 'income' : 'expense';
    const items = (itemsR || '').split('; ').filter(Boolean).map(s => {
      const m = s.match(/^(.*)x([\d.]+)@([\d.-]+)$/);
      return m ? { name: m[1], qty: Number(m[2]), price: Number(m[3]) } : null;
    }).filter(Boolean);
    const tx = txRecord({ date, type, amount, categoryId: byName[(catR || '').trim() + '|' + type] || (type === 'income' ? 'income-other' : 'other'),
      store: storeR || '', note: noteR || '', invoiceNo: (invR || '').trim() || undefined, items, source: (sourceR || '').trim() || 'manual' });
    const k = key(tx), nth = (inFile.get(k) || 0) + 1;
    inFile.set(k, nth);
    if (nth <= (have.get(k) || 0)) { dupCount++; return; }
    toAdd.push(tx);
  });
  return { toAdd, badRows, dupCount };
}

function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
