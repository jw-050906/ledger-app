// 帳戶頁：各帳戶目前金額、信用卡欠款，以及帳戶與支付工具的管理
import { db } from '../db.js';
import { $, $$, esc, money, toast, openSheet, roundMoney, monthRange } from '../util.js';
import {
  KINDS, KIND_IDS, COMMON_CHANNELS, getAccounts, getChannels, invalidateAccounts, accountBalances, accIcon, isCard,
  accountInUse, channelInUse, newId, lastPay,
} from '../accounts.js';
import { setListFilter } from './list.js';

function changed() { window.dispatchEvent(new Event('ledger:changed')); }

export async function renderAccounts(root, rerender) {
  const accs = await getAccounts({ all: true });
  const chs = await getChannels({ all: true });
  const { balances, unassigned, orphan } = accountBalances(accs, await db.all('transactions'));
  const active = accs.filter(a => !a.archived), archived = accs.filter(a => a.archived);
  const byId = Object.fromEntries(accs.map(a => [a.id, a]));

  const cardDebt = roundMoney(active.filter(isCard).reduce((s, a) => s + Math.max(0, -balances[a.id]), 0));
  const assets = roundMoney(active.filter(a => !isCard(a)).reduce((s, a) => s + balances[a.id], 0));

  const row = a => {
    const v = balances[a.id];
    const val = isCard(a) ? (v < 0 ? `<span class="txt-over">欠 ${money(-v)}</span>` : v > 0 ? `<span class="txt-ok">溢繳 ${money(v)}</span>` : '<span class="muted">$0</span>')
      : `<span class="${v < 0 ? 'txt-over' : ''}">${money(v)}</span>`;
    return `<div class="list-row acc-row" data-acc="${esc(a.id)}">
      ${accIcon(a, 'sm')}<span class="grow">${esc(a.name)}${a.archived ? ' <span class="small muted">（已停用）</span>' : ''}</span>
      <strong>${val}</strong>
      ${isCard(a) && v < 0 && !a.archived ? `<button class="btn sm" data-pay-card="${esc(a.id)}">繳費</button>` : ''}
      <button class="btn sm" data-edit-acc="${esc(a.id)}">編輯</button></div>`;
  };

  root.innerHTML = `
    <div class="kpis">
      <div class="kpi"><div class="l">現金＋存款＋餘額</div><div class="v">${money(assets)}</div></div>
      <div class="kpi"><div class="l">信用卡待繳</div><div class="v ${cardDebt ? 'txt-over' : ''}">${money(cardDebt)}</div></div>
    </div>
    ${unassigned ? `<p class="small muted" style="margin:0 0 10px">有 ${unassigned} 筆紀錄沒有指定帳戶（例如加入帳戶功能之前記的），不計入上面的金額。在明細點開那筆就可以補選。</p>` : ''}
    ${orphan ? `<p class="small txt-warn" style="margin:0 0 10px">⚠️ 有 ${orphan} 筆紀錄的帳戶已經找不到，不計入上面的金額。在明細點開那筆重新選帳戶即可。</p>` : ''}
    <div class="card">
      <div class="row between"><h2>💳 帳戶</h2><button class="btn sm" id="acc-add">＋ 新增</button></div>
      ${KIND_IDS.map(k => {
        const list = active.filter(a => a.kind === k);
        return list.length ? `<p class="small muted" style="margin:8px 0 2px">${KINDS[k].label}</p>${list.map(row).join('')}` : '';
      }).join('')}
      ${archived.length ? `<details style="margin-top:8px"><summary class="small muted">已停用的帳戶（${archived.length}）</summary>${archived.map(row).join('')}</details>` : ''}
      <p class="small muted" style="margin-top:8px">點帳戶可以看這個帳戶的本月紀錄。信用卡欠多少＝刷卡金額 − 已繳金額；繳卡費請用「繳費」或記帳頁的「轉帳」，不要記成支出，才不會重複計算。</p>
    </div>
    <div class="card">
      <div class="row between"><h2>📱 支付工具</h2><button class="btn sm" id="ch-add">＋ 新增</button></div>
      ${chs.length ? chs.map(c => `<div class="list-row" data-edit-ch="${esc(c.id)}" style="${c.archived ? 'opacity:.5' : ''}">
        <span class="ci acc-wallet sm">${esc(c.icon || '📱')}</span><span class="grow">${esc(c.name)}${c.archived ? ' <span class="small muted">（已停用）</span>' : ''}</span>
        <span class="small muted">${byId[c.accountId] ? '綁定 ' + esc(byId[c.accountId].name) : '未綁定帳戶'}</span><span class="muted">›</span></div>`).join('')
        : '<p class="small muted">LINE Pay、街口這類 App。設定好綁定的卡或帳戶，記帳時點一下就同時帶好「用哪個 App」和「從哪裡扣」。</p>'}
    </div>
  `;

  $('#acc-add', root).onclick = () => openAccountEditor(null, () => rerender());
  $('#ch-add', root).onclick = () => openChannelEditor(null, () => rerender());
  $$('[data-edit-acc]', root).forEach(b => b.onclick = e => { e.stopPropagation(); openAccountEditor(byId[b.dataset.editAcc], () => rerender()); });
  $$('[data-edit-ch]', root).forEach(el => el.onclick = () => openChannelEditor(chs.find(c => c.id === el.dataset.editCh), () => rerender()));
  $$('[data-acc]', root).forEach(el => el.onclick = () => {
    setListFilter({ ...monthRange(), accountId: el.dataset.acc });
    location.hash = '#/list';
  });
  $$('[data-pay-card]', root).forEach(b => b.onclick = async e => {
    e.stopPropagation();
    const card = byId[b.dataset.payCard];
    const from = (await lastPay('transfer')).accountId;
    const { openTxEditor } = await import('./tx-form.js');
    openTxEditor({ type: 'transfer', amount: -balances[card.id], accountId: from !== card.id ? from : '', toAccountId: card.id, note: '繳卡費' },
      { title: `繳 ${card.name}`, onSaved: () => rerender() });
  });
}

// 新增／編輯帳戶。onDone(saved)：saved 為存好的帳戶，刪除或取消時為 null
export function openAccountEditor(acc, onDone) {
  const a = acc ? { ...acc } : { kind: 'bank', name: '', icon: '', opening: 0 };
  const isEdit = !!acc;
  const draw = () => {
    const card = a.kind === 'card';
    // 信用卡輸入「目前欠款」（正數），存成負的期初金額
    const openShown = card ? (a.opening ? -a.opening : '') : (a.opening || '');
    const { box, close } = openSheet(`
      <h2 style="font-size:1.1rem">${isEdit ? '編輯帳戶' : '新增帳戶'}</h2>
      <div class="seg" style="margin-bottom:10px">${KIND_IDS.map(k =>
        `<button data-kind="${k}" class="${a.kind === k ? 'on' : ''}">${KINDS[k].short}</button>`).join('')}</div>
      <div class="row">
        <div class="field" style="width:70px"><label>圖示</label><input id="a-icon" value="${esc(a.icon || KINDS[a.kind].icon)}" maxlength="4"></div>
        <div class="field grow"><label>名稱</label><input id="a-name" value="${esc(a.name)}" maxlength="12" placeholder="${card ? '例：中信卡' : a.kind === 'bank' ? '例：台新帳戶' : a.kind === 'wallet' ? '例：街口餘額' : '例：皮夾'}"></div>
      </div>
      <div class="field"><label>${card ? '目前欠款（還沒繳的金額，沒有填 0）' : '目前金額（開始記帳時的餘額）'}</label>
        <input id="a-open" type="number" inputmode="decimal" value="${esc(openShown)}" placeholder="0"></div>
      <p class="small muted" style="margin-top:-4px">之後的金額會依你的紀錄自動計算。不確定的話可以先填 0，之後再改。</p>
      ${isEdit ? `<label class="row small" style="margin:8px 0"><input type="checkbox" id="a-arch" ${a.archived ? 'checked' : ''}> 停用（不再出現在付款選項，舊紀錄保留）</label>` : ''}
      <div class="row">
        ${isEdit ? '<button class="btn danger grow" id="a-del">刪除</button>' : '<button class="btn grow" id="a-cancel">取消</button>'}
        <button class="btn primary grow" id="a-save">儲存</button>
      </div>
    `);
    const sync = () => {
      a.icon = $('#a-icon', box).value.trim();
      a.name = $('#a-name', box).value.trim();
      const v = roundMoney($('#a-open', box).value);
      a.opening = a.kind === 'card' ? -v : v;
    };
    $$('[data-kind]', box).forEach(b => b.onclick = () => {
      sync();
      const wasCard = a.kind === 'card';
      if (isEdit && wasCard !== (b.dataset.kind === 'card') && !confirm(wasCard
        ? '把信用卡改成其他種類後，這個帳戶的金額會變成「餘額」而不是「欠款」，之前的紀錄也會照新的意思計算。確定要改嗎？'
        : '改成信用卡後，這個帳戶的金額會變成「欠款」，之前的紀錄也會照新的意思計算。確定要改嗎？')) return;
      if (!a.icon || a.icon === KINDS[a.kind].icon) a.icon = ''; // 還是預設圖示就跟著種類換
      a.kind = b.dataset.kind;
      if (wasCard !== (a.kind === 'card')) a.opening = -a.opening; // 輸入框裡的數字不變
      close(); draw();
    });
    const c = $('#a-cancel', box); if (c) c.onclick = () => { close(); onDone?.(null); };
    const d = $('#a-del', box); if (d) d.onclick = async () => {
      if (await accountInUse(a.id)) return alert(`「${a.name}」已經有紀錄、固定收支、常用項目或支付工具用到，不能刪除（刪了這些紀錄就不知道是哪個帳戶）。\n\n不再使用的話，請勾選「停用」。`);
      if (!(await getAccounts({ all: true })).some(x => x.id !== a.id && !x.archived)) return toast('至少要保留一個使用中的帳戶');
      if (!confirm(`刪除帳戶「${a.name}」？`)) return;
      await db.del('accounts', a.id);
      invalidateAccounts(); close(); toast('已刪除'); changed(); onDone?.(null);
    };
    $('#a-save', box).onclick = async () => {
      if ($('#a-open', box).validity.badInput) return toast('金額格式不正確，請只輸入數字（不要加逗號）');
      sync();
      if (!a.name) return toast('請輸入名稱');
      const all = await getAccounts({ all: true });
      if (all.some(x => x.name === a.name && x.id !== a.id)) return toast('已經有同名的帳戶');
      const rec = { id: a.id || newId('a'), name: a.name, kind: a.kind, icon: a.icon || KINDS[a.kind].icon,
        opening: a.opening, order: a.order ?? Date.now(), archived: isEdit ? $('#a-arch', box).checked : false };
      if (!rec.archived) delete rec.archived;
      if (rec.archived && rec.id && !all.some(x => x.id !== rec.id && !x.archived)) return toast('至少要保留一個使用中的帳戶');
      await db.put('accounts', rec);
      invalidateAccounts(); close(); toast(isEdit ? '已更新' : `已新增「${rec.name}」`); changed(); onDone?.(rec);
    };
  };
  draw();
}

// 新增／編輯支付工具（LINE Pay、街口…）與它綁定的預設帳戶
export async function openChannelEditor(ch, onDone) {
  const c = ch ? { ...ch } : { name: '', icon: '📱', accountId: '' };
  const isEdit = !!ch;
  const accs = await getAccounts();
  if (!isEdit && !c.accountId) c.accountId = accs.find(a => a.kind === 'card')?.id || '';
  const bound = c.accountId && !accs.some(a => a.id === c.accountId) ? (await getAccounts({ all: true })).find(a => a.id === c.accountId) : null;
  const options = bound ? [...accs, bound] : accs;
  const existing = (await getChannels({ all: true })).map(x => x.name);
  const { box, close } = openSheet(`
    <h2 style="font-size:1.1rem">${isEdit ? '編輯支付工具' : '新增支付工具'}</h2>
    ${isEdit ? '' : `<div class="chips pay-chips" style="margin-bottom:8px">${COMMON_CHANNELS.filter(n => !existing.includes(n)).map(n =>
      `<button class="chip" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>`}
    <div class="row">
      <div class="field" style="width:70px"><label>圖示</label><input id="c-icon" value="${esc(c.icon || '📱')}" maxlength="4"></div>
      <div class="field grow"><label>名稱</label><input id="c-name" value="${esc(c.name)}" maxlength="12" placeholder="例：LINE Pay"></div>
    </div>
    <div class="field"><label>平常綁定哪個帳戶付款</label>
      <select id="c-acc"><option value="">（每次自己選）</option>${options.map(a =>
        `<option value="${esc(a.id)}" ${a.id === c.accountId ? 'selected' : ''}>${esc(KINDS[a.kind].label)}・${esc(a.name)}${a.archived ? '（已停用）' : ''}</option>`).join('')}</select></div>
    <p class="small muted" style="margin-top:-4px">記帳選這個工具時，會自動帶入綁定的帳戶。偶爾改用別張卡也沒關係，記帳時改選就好，App 會記住你最近用的。
      ${accs.some(a => a.kind === 'card') ? '' : '還沒有信用卡帳戶的話，請先到「帳戶」新增。'}</p>
    ${isEdit ? `<label class="row small" style="margin:8px 0"><input type="checkbox" id="c-arch" ${c.archived ? 'checked' : ''}> 停用</label>` : ''}
    <div class="row">
      ${isEdit ? '<button class="btn danger grow" id="c-del">刪除</button>' : '<button class="btn grow" id="c-cancel">取消</button>'}
      <button class="btn primary grow" id="c-save">儲存</button>
    </div>
  `);
  $$('[data-name]', box).forEach(b => b.onclick = () => { $('#c-name', box).value = b.dataset.name; });
  const cc = $('#c-cancel', box); if (cc) cc.onclick = () => { close(); onDone?.(null); };
  const d = $('#c-del', box); if (d) d.onclick = async () => {
    if (await channelInUse(c.id)) return alert(`「${c.name}」已經有紀錄用到，不能刪除。不再使用的話，請勾選「停用」。`);
    if (!confirm(`刪除支付工具「${c.name}」？`)) return;
    await db.del('channels', c.id);
    invalidateAccounts(); close(); toast('已刪除'); changed(); onDone?.(null);
  };
  $('#c-save', box).onclick = async () => {
    const name = $('#c-name', box).value.trim();
    if (!name) return toast('請輸入名稱');
    if ((await getChannels({ all: true })).some(x => x.name === name && x.id !== c.id)) return toast('已經有同名的支付工具');
    const rec = { id: c.id || newId('p'), name, icon: $('#c-icon', box).value.trim() || '📱', accountId: $('#c-acc', box).value,
      order: c.order ?? Date.now() };
    if (!rec.accountId) delete rec.accountId;
    if (isEdit && $('#c-arch', box).checked) rec.archived = true;
    await db.put('channels', rec);
    invalidateAccounts(); close(); toast(isEdit ? '已更新' : `已新增「${name}」`); changed(); onDone?.(rec);
  };
}
