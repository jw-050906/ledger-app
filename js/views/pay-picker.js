// 共用的付款選擇器：記帳頁、編輯表單、常用項目、固定收支都用這個
import { $, $$, esc, openSheet } from '../util.js';
import { KINDS, KIND_IDS, getAccounts, getChannels, accMap, chMap, accIcon } from '../accounts.js';
import { openAccountEditor, openChannelEditor } from './accounts.js';

// 按鈕上的文字：「📱 LINE Pay → 中信卡」「💳 中信卡」「未指定」
export async function payText(pay, type = 'expense') {
  const accs = await accMap(), chs = await chMap();
  const a = pay?.accountId && accs[pay.accountId];
  const ch = type === 'expense' && pay?.channelId && chs[pay.channelId];
  if (!a) return ch ? `${esc(ch.icon || '📱')} ${esc(ch.name)} → 未指定帳戶` : '未指定';
  return ch ? `${esc(ch.icon || '📱')} ${esc(ch.name)} → ${esc(a.name)}${a.archived ? '（已停用）' : ''}`
    : `${esc(a.icon || KINDS[a.kind]?.icon || '')} ${esc(a.name)}${a.archived ? '（已停用）' : ''}`;
}

// 帳戶依種類分組的按鈕
function accountGroups(accs, selected, exclude) {
  return KIND_IDS.map(k => {
    const list = accs.filter(a => a.kind === k && a.id !== exclude);
    if (!list.length) return '';
    return `<p class="small muted" style="margin:8px 0 4px">${KINDS[k].label}</p>
      <div class="chips pay-chips">${list.map(a => `<button class="chip${a.id === selected ? ' on' : ''}" data-acc="${esc(a.id)}">
        ${accIcon(a, 'xs')} ${esc(a.name)}</button>`).join('')}</div>`;
  }).join('');
}

// 選支出的付款方式（支付工具＋帳戶）或收入的入帳帳戶。
// 回傳 Promise：按「完成」得到 { accountId, channelId }，關掉視窗得到 null（不改變）
export function pickPay({ type = 'expense', pay = {} } = {}) {
  return new Promise(resolve => {
    const cur = { accountId: pay.accountId || '', channelId: type === 'expense' ? pay.channelId || '' : '' };
    let sheet = null, settled = false;
    const finish = v => { if (settled) return; settled = true; sheet?.close(); resolve(v); };
    const draw = async () => {
      const accs = await getAccounts(), chs = type === 'expense' ? await getChannels() : [];
      const all = await accMap();
      sheet?.close();
      sheet = openSheet(`
        <div class="row between" style="margin-bottom:6px">
          <h2 style="margin:0;font-size:1.1rem">${type === 'expense' ? '付款方式' : '入帳帳戶'}</h2>
          <button class="btn sm primary" id="pp-done">完成</button>
        </div>
        <p class="small pay-now" id="pp-now"></p>
        ${type === 'expense' ? `<p class="small muted" style="margin:10px 0 4px">用哪個 App 付（選填）</p>
          <div class="chips pay-chips">
            <button class="chip${cur.channelId ? '' : ' on'}" data-ch="">不用 App</button>
            ${chs.map(c => `<button class="chip${c.id === cur.channelId ? ' on' : ''}" data-ch="${esc(c.id)}">${esc(c.icon || '📱')} ${esc(c.name)}
              ${all[c.accountId] ? `<span class="small muted">→ ${esc(all[c.accountId].name)}</span>` : ''}</button>`).join('')}
            <button class="chip ghost" id="pp-new-ch">＋ 支付工具</button>
          </div>
          <p class="small muted" style="margin:12px 0 0">錢從哪裡扣</p>` : ''}
        ${accountGroups(accs, cur.accountId)}
        <div class="chips pay-chips" style="margin-top:8px">
          <button class="chip${cur.accountId ? '' : ' on'}" data-acc="">未指定</button>
          <button class="chip ghost" id="pp-new-acc">＋ 新增帳戶</button>
        </div>
      `);
      const box = sheet.box;
      // 點背景關閉＝不改變
      sheet.box.parentElement.addEventListener('click', e => { if (e.target === sheet.box.parentElement) finish(null); });
      const showNow = async () => { $('#pp-now', box).innerHTML = `目前：<strong>${await payText(cur, type)}</strong>`; };
      showNow();
      $$('[data-ch]', box).forEach(b => b.onclick = () => {
        cur.channelId = b.dataset.ch;
        const ch = chs.find(c => c.id === cur.channelId);
        if (ch?.accountId && accs.some(a => a.id === ch.accountId)) cur.accountId = ch.accountId; // 帶入綁定的帳戶
        $$('[data-ch]', box).forEach(x => x.classList.toggle('on', x === b));
        $$('[data-acc]', box).forEach(x => x.classList.toggle('on', x.dataset.acc === cur.accountId));
        showNow();
      });
      $$('[data-acc]', box).forEach(b => b.onclick = () => {
        cur.accountId = b.dataset.acc;
        $$('[data-acc]', box).forEach(x => x.classList.toggle('on', x === b));
        showNow();
        // 收入只有一個選項要選，點了就完成
        if (type !== 'expense') finish({ ...cur });
      });
      $('#pp-done', box).onclick = () => finish({ ...cur });
      $('#pp-new-acc', box).onclick = () => openAccountEditor(null, saved => { if (saved) cur.accountId = saved.id; draw(); });
      const nc = $('#pp-new-ch', box);
      if (nc) nc.onclick = () => openChannelEditor(null, saved => {
        if (saved) { cur.channelId = saved.id; if (saved.accountId) cur.accountId = saved.accountId; }
        draw();
      });
    };
    draw();
  });
}

// 選一個帳戶（轉帳的轉出、轉入用）。點了就完成；關掉視窗得到 null
export function pickAccount({ title = '選擇帳戶', selected = '', exclude = '' } = {}) {
  return new Promise(resolve => {
    let sheet = null, settled = false;
    const finish = v => { if (settled) return; settled = true; sheet?.close(); resolve(v); };
    const draw = async () => {
      const accs = await getAccounts();
      sheet?.close();
      sheet = openSheet(`
        <div class="row between" style="margin-bottom:6px">
          <h2 style="margin:0;font-size:1.1rem">${esc(title)}</h2>
          <button class="btn sm" id="pa-cancel">取消</button>
        </div>
        ${accountGroups(accs, selected, exclude)}
        <div class="chips pay-chips" style="margin-top:8px"><button class="chip ghost" id="pa-new">＋ 新增帳戶</button></div>
      `);
      const box = sheet.box;
      box.parentElement.addEventListener('click', e => { if (e.target === box.parentElement) finish(null); });
      $('#pa-cancel', box).onclick = () => finish(null);
      $$('[data-acc]', box).forEach(b => b.onclick = () => finish(b.dataset.acc));
      $('#pa-new', box).onclick = () => openAccountEditor(null, saved => saved && saved.id !== exclude ? finish(saved.id) : draw());
    };
    draw();
  });
}

// 帳戶名稱（給轉帳按鈕用）
export async function accText(id) {
  const a = id && (await accMap())[id];
  return a ? `${esc(a.icon || KINDS[a.kind]?.icon || '')} ${esc(a.name)}` : '<span class="muted">請選擇</span>';
}
