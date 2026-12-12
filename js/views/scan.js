import { db } from '../db.js';
import { getCategories } from '../categories.js';
import { suggestCategory } from '../rules.js';
import { $, esc, money, ymd, isValidYmd, toast, openModal, closeModal } from '../util.js';
import { parseInvoiceQr, isLeftQr, isRightQr, decodeQrBytes, samePeriod } from '../invoice-qr.js';
import { recognizeReceipt } from '../ai-ocr.js';
import { openTxEditor } from './tx-form.js';

// 讀到左側 QR 後，等右側 QR 的時間；超過就只用左側的品項記帳
const RIGHT_QR_WAIT_MS = 5000;

// 同一期已經記過這個發票號碼的紀錄（號碼在不同期可能重複出現，不同期不算重複）
async function invoiceDup(no, date) {
  return (await db.txsByInvoice(no)).find(t => samePeriod(t.date, date)) || null;
}

let stream = null;
let rafId = 0;

function stopCamera() {
  cancelAnimationFrame(rafId);
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
}

function readQr(source, w, h, canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const scale = Math.min(1, 900 / Math.max(w, h));
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const r = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
  return r ? decodeQrBytes(r.binaryData, r.data) : null;
}

async function finishInvoice(left, right) {
  stopCamera();
  let inv;
  try { inv = parseInvoiceQr(left, right); }
  catch (e) { closeModal(); return toast(e.message); }

  const dup = await invoiceDup(inv.invoiceNo, inv.date);
  // 重複時讓使用者決定（例如真的買了兩次、或號碼剛好重複），不直接擋下
  if (dup && !confirm(`發票 ${inv.invoiceNo} 已在 ${dup.date} 記過 ${money(dup.amount)}。\n仍要記這一筆嗎？`)) {
    closeModal();
    return toast('已取消，沒有重複記帳');
  }
  const categoryId = await suggestCategory({ items: inv.items }) || 'other';
  closeModal();
  const notes = [
    inv.needsRight && '部分品項在右側 QR 未讀取',
    inv.rightRejected && '右側 QR 的品項數和這張發票不符，沒有加入',
    inv.itemsBroken && '有品項格式異常，沒有加入',
  ].filter(Boolean);
  openTxEditor({
    type: 'expense', amount: inv.total, date: inv.date, categoryId,
    items: inv.items, invoiceNo: inv.invoiceNo, source: 'qr',
    note: notes.length ? `（${notes.join('；')}）` : '',
  }, { title: '確認電子發票', rawDate: inv.date });
}

export async function startQrScan() {
  if (!window.jsQR) return toast('QR 掃描元件尚未載入，請確認網路後重試');
  const box = openModal(`
    <div class="row between" style="margin-bottom:10px">
      <h2 style="margin:0;font-size:1.1rem">掃描電子發票</h2>
      <button class="btn sm" id="sc-close">關閉</button>
    </div>
    <div class="scan-frame"><video class="scanner" id="sc-video" playsinline muted></video></div>
    <p class="small muted" id="sc-msg">請將發票<strong>左側</strong> QR Code 對準框內</p>
    <div class="row">
      <label class="btn grow" style="text-align:center">🖼️ 從相簿選照片<input type="file" accept="image/*" id="sc-file" hidden></label>
      <button class="btn grow" id="sc-ai">🤖 改用 AI 辨識</button>
    </div>
    <button class="btn block hidden" id="sc-skip" style="margin-top:8px">略過右側 QR，直接記帳</button>
    <canvas id="sc-canvas" hidden></canvas>
  `);
  const video = $('#sc-video', box);
  const canvas = $('#sc-canvas', box);
  const msg = $('#sc-msg', box);
  let left = null, right = null, waitTimer = null, finished = false;

  // 掃描視窗還開著才繼續（點背景關掉後，等右側 QR 的計時器不能再把確認視窗叫出來）
  const scanOpen = () => !finished && !$('#modal').hidden && box.contains(video);
  // 同一張發票只會開一次確認視窗
  const finish = () => {
    clearTimeout(waitTimer);
    if (!scanOpen()) return;
    finished = true;
    finishInvoice(left, right);
  };
  const close = () => { finished = true; stopCamera(); clearTimeout(waitTimer); closeModal(); };
  $('#sc-close', box).onclick = close;
  $('#sc-ai', box).onclick = () => { close(); startPhotoAi(); };
  $('#sc-skip', box).onclick = finish;

  const handle = text => {
    if (!text) return false;
    if (isLeftQr(text) && !left) {
      left = text;
      const inv = parseInvoiceQr(left);
      if (!inv.needsRight || right) { finish(); return true; }
      msg.innerHTML = `已讀到 ${money(inv.total)}，請再對準<strong>右側</strong> QR Code 讀取其餘品項…`;
      $('#sc-skip', box).classList.remove('hidden');
      waitTimer = setTimeout(finish, RIGHT_QR_WAIT_MS);
    } else if (isRightQr(text) && !right) {
      // 右側 QR 只在讀到左側之後才接受，避免接到別張發票的右側
      if (!left) { msg.innerHTML = '這是<strong>右側</strong> QR Code，請先對準發票<strong>左側</strong>的 QR Code'; return false; }
      right = text;
      finish();
      return true;
    }
    return false;
  };

  $('#sc-file', box).onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    let text = null;
    try {
      const bmp = await createImageBitmap(f);
      text = readQr(bmp, bmp.width, bmp.height, canvas);
      bmp.close?.();
    } catch { return toast('無法讀取這張照片，可改用 AI 辨識'); }
    if (!text || !(isLeftQr(text) || isRightQr(text))) return toast('照片中找不到電子發票 QR Code，可改用 AI 辨識');
    if (isRightQr(text) && !left) return toast('這是發票右側的 QR Code，請先掃左側或選左側的照片');
    // 相簿照片只有左側 QR 時直接記帳（不再等右側），finish 保證只開一次確認視窗
    if (!handle(text) && left) finish();
  };

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false,
    });
  } catch (e) {
    if (scanOpen()) msg.textContent = '無法開啟相機（需要 HTTPS 並允許相機權限）。可改從相簿選照片或用 AI 辨識。';
    return;
  }
  // 等相機權限的期間使用者已經關掉掃描視窗（或改用 AI）：立刻關相機，不要在背景一直開著
  if (!scanOpen()) { stopCamera(); return; }
  video.srcObject = stream;
  try { await video.play(); }
  catch {
    stopCamera();
    msg.textContent = '相機畫面無法播放。可改從相簿選照片或用 AI 辨識。';
    return;
  }
  let last = 0;
  const tick = ts => {
    if (!stream) return;
    if (!scanOpen()) return stopCamera(); // 點背景關閉、按關閉或改開其他視窗時一併關相機
    if (ts - last > 120 && video.readyState >= 2) {
      last = ts;
      if (handle(readQr(video, video.videoWidth, video.videoHeight, canvas))) return;
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

export function startPhotoAi() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.setAttribute('capture', 'environment');
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    openModal(`<h2 style="font-size:1.1rem">AI 辨識中…</h2><div class="spinner"></div>
      <p class="small muted" style="text-align:center">正在讀取發票／收據內容</p>`);
    try {
      const cats = await getCategories('expense');
      const r = await recognizeReceipt(file, cats);
      // 只接受台灣統一發票號碼格式（2 個英文字母 + 8 位數字）；「無」、收據序號等一律不當成發票號碼
      const invoiceNo = String(r.invoice_no || '').normalize('NFKC').toUpperCase().replace(/[\s-]/g, '');
      r.invoice_no = /^[A-Z]{2}\d{8}$/.test(invoiceNo) ? invoiceNo : '';
      if (r.invoice_no) {
        // 比對同一期的紀錄。沒讀到日期時會記成今天，就用今天判斷；
        // 讀到但無效時無法判斷期別，同號碼的紀錄都當成可能重複（寧可多問一次）
        const aiDate = String(r.date || '').trim();
        const dup = await invoiceDup(r.invoice_no, aiDate || ymd());
        // AI 可能讀錯號碼，所以重複時讓使用者決定，不直接擋下；
        // 仍要記的話就不帶這個號碼，避免兩筆共用同一號碼，影響之後的重複檢查
        if (dup) {
          if (!confirm(`發票 ${r.invoice_no} 已在 ${dup.date} 記過 ${money(dup.amount)}。\n仍要記這一筆嗎？（會以不含發票號碼的方式記錄）`)) { closeModal(); return toast('已取消，沒有重複記帳'); }
          r.invoice_no = '';
        }
      }
      // 你以前對這家店選過的分類優先，其次才用 AI 的建議
      const learned = await suggestCategory({ store: r.store });
      const catId = learned && learned !== 'other' ? learned
        : cats.some(c => c.id === r.category) ? r.category : 'other';
      closeModal();
      // 沒讀到日期就用今天；讀到但無效（例如 2026-02-31）時留空，讓表單提示使用者自己選，不會默默記成今天
      const rawDate = String(r.date || '').trim();
      openTxEditor({
        type: 'expense', amount: r.total, date: !rawDate ? ymd() : isValidYmd(rawDate) ? rawDate : '',
        store: r.store, categoryId: catId, items: r.items, invoiceNo: r.invoice_no || undefined, source: 'ai',
      }, { title: '確認 AI 辨識結果', photos: [file], rawDate });
    } catch (e) {
      closeModal();
      const status = e?.status;
      const msg = status === 401 ? 'API 金鑰無效，請到設定檢查'
        : status === 429 ? 'AI 使用量過高，請稍後再試'
        : status === 529 || status === 503 ? 'AI 服務忙碌中，請稍後再試'
        : status >= 500 ? `AI 服務暫時有問題（${status}），請稍後再試`
        // 其他 4xx 重試也不會成功，顯示 API 給的原因（錯誤訊息不含金鑰）
        : status ? `AI 拒絕這次請求（${status}）：${e?.error?.error?.message || e.message}`
        : e?.message || '辨識失敗'; // 包含 ai-ocr.js 已轉成中文的連線失敗、AI 元件載入失敗訊息
      toast(msg.length > 120 ? msg.slice(0, 120) + '…' : msg, 'over');
    }
  };
  input.click();
}
