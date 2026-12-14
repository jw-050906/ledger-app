import { db } from '../db.js';
import { getCategories, invalidateCategories, catMap, catIcon } from '../categories.js';
import { $, $$, esc, toast, ymd, openModal, closeModal } from '../util.js';
import { AI_MODELS } from '../ai-ocr.js';
import { getFeeConfig } from '../invest.js';
import { manageSectionsHtml, bindManageSections } from './manage.js';
import { APP_VERSION, checkForUpdate } from '../update.js';
import { planRestore, applyRestore, STORE_NAMES } from '../restore.js';
import { buildCsv, planCsvImport, decodeCsvBytes } from '../csv.js';
import { getAccounts, getChannels, invalidateAccounts, accMap, chMap } from '../accounts.js';
import { download, downloadFullBackup, markBackedUp, backupStatus, agoText, storagePersisted, requestPersistentStorage } from '../backup.js';

export async function renderSettings(root) {
  const apiKey = await db.getSetting('apiKey', '');
  const model = await db.getSetting('aiModel', AI_MODELS[0].id);
  const cats = await getCategories();
  // 只要數量，不用把所有紀錄和照片讀進記憶體
  const count = await db.count('transactions');
  const photoN = await db.count('photos');
  const { lastBackup } = await backupStatus();
  const persisted = await storagePersisted();
  const fmToken = await db.getSetting('finmindToken', '');
  const fees = await getFeeConfig();

  root.innerHTML = `
    <div class="card">
      <h2>🤖 AI 照片辨識</h2>
      <p class="small muted">掃不到電子發票 QR Code 時（傳統發票、收據），可用 Claude 讀照片。需要你自己的
        Claude API 金鑰（到 console.anthropic.com 申請），每張照片會產生少量 API 費用。金鑰只存在這支手機，不會放進備份檔。</p>
      <p class="small muted">按「AI 辨識」時，那張照片（縮小後、去除拍攝位置等資訊）會傳到 Anthropic 的 Claude API 進行辨識；其他照片與紀錄只存在這支手機，不會上傳。</p>
      <p class="small muted">建議在 Anthropic Console 為這把金鑰設定每月用量上限，萬一外洩損失也有限。不再使用時可以按「清除金鑰」。</p>
      <div class="field"><label>API 金鑰${apiKey ? `<span class="small muted">（已設定，結尾 ${esc(apiKey.slice(-4))}）</span>` : ''}</label>
        <input id="s-key" type="password" autocomplete="new-password" placeholder="${apiKey ? '留空表示沿用目前的金鑰' : 'sk-ant-...'}"></div>
      <div class="field"><label>模型</label>
        <select id="s-model">${AI_MODELS.map(m => `<option value="${m.id}" ${m.id === model ? 'selected' : ''}>${m.label}</option>`).join('')}</select></div>
      <button class="btn primary block" id="s-save-key">儲存</button>
      ${apiKey ? '<button class="btn danger block" style="margin-top:8px" id="s-clear-key">清除金鑰</button>' : ''}
    </div>

    <div class="card">
      <h2>📈 投資</h2>
      <p class="small muted">投資頁的收盤價來自 FinMind（每日收盤價，不是盤中即時價）。會送出你持有（或最近有買賣）的股票代號、查詢的日期範圍（收盤價只查最近 10 天；分割資料從第一筆交易那年的 1 月 1 日查起），新增或編輯交易時，輸入的股票代號也會送出去查名稱。不會送出股數、成交價、金額或確切的交易日期。
        token 可到 finmindtrade.com 免費註冊取得；不填也能用，但查詢額度較少。token 只存在這支手機，不會放進備份檔。</p>
      <div class="field"><label>FinMind token${fmToken ? `<span class="small muted">（已設定，結尾 ${esc(fmToken.slice(-4))}）</span>` : ''}</label>
        <input id="s-fm-token" type="password" autocomplete="new-password" placeholder="${fmToken ? '留空表示沿用目前的 token' : '選填'}"></div>
      <div class="row">
        <div class="field grow"><label>手續費率（%）</label><input id="s-fee-rate" inputmode="decimal" value="${+(fees.feeRate * 100).toFixed(6)}"></div>
        <div class="field grow"><label>折扣（6 折填 0.6）</label><input id="s-fee-disc" inputmode="decimal" value="${fees.feeDiscount}"></div>
        <div class="field grow"><label>最低手續費</label><input id="s-fee-min" inputmode="numeric" value="${fees.minFee}"></div>
      </div>
      <p class="small muted">新增交易時用這些數字試算手續費（無條件捨去），實際金額以券商對帳單為準，可在每筆交易手改。</p>
      <button class="btn primary block" id="s-save-invest">儲存</button>
      ${fmToken ? '<button class="btn danger block" style="margin-top:8px" id="s-clear-fm">清除 token</button>' : ''}
    </div>

    <div class="card">
      <div class="row between"><h2>🏷️ 分類</h2><button class="btn sm" id="s-add-cat">＋ 新增</button></div>
      ${['expense', 'income'].map(type => `
        <p class="small muted" style="margin:6px 0">${type === 'expense' ? '支出' : '收入'}</p>
        <div class="cat-grid">${cats.filter(c => c.type === type).map(c =>
          `<button data-cat="${esc(c.id)}">${catIcon(c)}${esc(c.name)}</button>`).join('')}</div>`).join('')}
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
      <p class="small" style="margin:8px 0 6px"><strong>完整備份</strong>（含照片、預算、常用、固定收支、投資紀錄；不含 API 金鑰與 FinMind token）</p>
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
      <p class="small muted" style="margin-top:4px">只清除收支紀錄與照片；投資交易請在投資頁逐筆刪除。</p>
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
    e.target.value = ''; // 之後可以再選同一個檔案
    if (!f) return;
    let data;
    try { data = JSON.parse(await f.text()); } catch { return toast('檔案格式不正確'); }
    if (data?.app !== 'ledger') return toast('這不是記帳本的備份檔');
    let plan;
    // 檢查整份備份、照片先在 transaction 外轉好；有任何問題就整份不還原，還沒動到任何資料
    try { plan = planRestore(data); }
    catch (err) { return alert(`備份檔有問題，沒有還原，目前的資料沒有變動。\n\n${err.message}`); }

    const notes = [];
    const kept = plan.missing.filter(s => s !== 'photos');
    if (kept.length) notes.push(`這份備份沒有「${kept.map(s => STORE_NAMES[s]).join('、')}」，手機上現有的會保留。`);
    if (!plan.photos) {
      const n = await db.count('photos');
      if (n) notes.push(`這份備份沒有照片：手機上現有的 ${n} 張照片會保留，但它們原本屬於目前的紀錄，還原後可能會對應到不同的紀錄。`);
    }
    if (plan.orphanPhotos) notes.push(`有 ${plan.orphanPhotos} 張照片找不到對應的紀錄，還原後不會顯示。`);
    const what = `${data.transactions.length} 筆紀錄${plan.photos ? `、${plan.photos.length} 張照片` : ''}${plan.stores.includes('investTrades') ? `、${data.investTrades.length} 筆投資交易（會取代手機上全部的投資交易）` : ''}`;
    if (!confirm(`用這個備份（${what}）取代目前的資料？備份裡有的資料會被覆蓋。${notes.length ? '\n\n' + notes.join('\n') : ''}`)) return;
    try {
      await applyRestore(data, plan);
    } catch (err) {
      return toast(`還原失敗，原本的資料沒有變動（${err.message || err.name}）`, 'over');
    }
    invalidateCategories();
    invalidateAccounts();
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

  $('#s-save-invest', root).onclick = async () => {
    const rate = Number((Number($('#s-fee-rate', root).value) / 100).toFixed(10)); // 去掉除法的浮點誤差
    const disc = Number($('#s-fee-disc', root).value);
    const min = Number($('#s-fee-min', root).value);
    if (!(rate > 0 && rate <= 0.01)) return toast('手續費率請填 0～1 之間的百分比（一般是 0.1425）', 'warn');
    if (!(disc > 0 && disc <= 1)) return toast('折扣請填 0～1 之間（沒有折扣填 1）', 'warn');
    if (!(Number.isInteger(min) && min >= 0)) return toast('最低手續費請填 0 以上的整數', 'warn');
    const token = $('#s-fm-token', root).value.trim();
    try {
      await db.transact(['settings'], t => {
        const st = t.objectStore('settings');
        if (token) st.put({ key: 'finmindToken', value: token });
        st.put({ key: 'feeRate', value: rate });
        st.put({ key: 'feeDiscount', value: disc });
        st.put({ key: 'minFee', value: min });
      });
    } catch { return toast('儲存失敗，請再試一次', 'over'); }
    toast('已儲存');
    renderSettings(root);
  };
  const clearFm = $('#s-clear-fm', root);
  if (clearFm) clearFm.onclick = async () => {
    if (!confirm('確定從這支手機清除 FinMind token？')) return;
    try { await db.del('settings', 'finmindToken'); }
    catch { return toast('清除失敗，請再試一次', 'over'); }
    toast('已清除 token');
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
    const csv = buildCsv(await db.all('transactions'), await catMap(), await accMap(), await chMap());
    // 和完整備份用同一個下載方式（iOS 要等使用者確認下載，網址要留久一點）
    download(new Blob([csv], { type: 'text/csv' }), `記帳備份-${ymd()}.csv`);
  };

  $('#s-import', root).onchange = async e => {
    const f = e.target.files[0];
    e.target.value = ''; // 之後可以再選同一個檔案
    if (!f) return;
    let plan;
    try {
      plan = planCsvImport(decodeCsvBytes(await f.arrayBuffer()), await getCategories(), await db.all('transactions'),
        await getAccounts({ all: true }), await getChannels({ all: true }));
    } catch (err) {
      return alert(`無法匯入這個 CSV，沒有寫入任何紀錄。\n\n${err.message || err.name}`);
    }
    const { toAdd, badRows, dupCount, itemLostRows, payLostRows } = plan;
    const payNote = payLostRows.length ? `\n有 ${payLostRows.length} 筆的帳戶或支付工具在這支手機找不到，會匯入成「未指定」（第 ${payLostRows.slice(0, 10).join('、')}${payLostRows.length > 10 ? '…' : ''} 列）` : '';
    const badNote = badRows.length ? `\n格式錯誤略過 ${badRows.length} 筆：\n${badRows.slice(0, 5).map(b => `　第 ${b.line} 列：${b.reason}`).join('\n')}${badRows.length > 5 ? '\n　…' : ''}` : '';
    const dupNote = dupCount ? `\n已存在而略過 ${dupCount} 筆` : '';
    const lostNote = itemLostRows.length ? `\n有 ${itemLostRows.length} 筆的部分品項讀不出來，會只匯入讀得出來的品項（第 ${itemLostRows.slice(0, 10).join('、')}${itemLostRows.length > 10 ? '…' : ''} 列）` : '';
    if (!toAdd.length) return alert(`沒有可匯入的紀錄。${dupNote}${badNote}`);
    if (!confirm(`可匯入 ${toAdd.length} 筆${dupNote}${lostNote}${payNote}${badNote}\n\n要匯入嗎？`)) return;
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
    // 紀錄和照片在同一個 transaction 清除：要嘛都清掉，要嘛都不動，不會留下沒有紀錄的照片
    try { await db.transact(['transactions', 'photos'], t => { t.objectStore('transactions').clear(); t.objectStore('photos').clear(); }); }
    catch (err) { return toast(`清除失敗，資料沒有變動（${err?.message || err}）`, 'over'); }
    toast('已清除');
    window.dispatchEvent(new Event('ledger:changed'));
    renderSettings(root);
  };
}
