// 照片附件：壓縮後存在手機本機（IndexedDB），不上傳
import { db } from './db.js';
import { toast } from './util.js';

// 壓縮成長邊 1280px 的 JPEG，一張約 150–300KB
export async function compressPhoto(file, maxSide = 1280, quality = 0.8) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  // 記憶體不足時（例如 iOS 處理超大圖）toBlob 會給 null，不能當成照片存下去
  const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', quality));
  if (!blob) throw new Error('照片太大，無法處理');
  return blob;
}

// 一次壓縮多張；處理不了的照片略過並提示，其他照片照常附上
export async function compressPhotos(files) {
  const blobs = [];
  let failed = 0;
  for (const f of files) {
    try { blobs.push(await compressPhoto(f)); } catch { failed++; }
  }
  if (failed) toast(`有 ${failed} 張照片無法讀取，已略過`, 'warn');
  return blobs;
}

export async function photoCount(txId) {
  return (await db.photosOf(txId)).length;
}

// 把 Blob 轉成 base64（備份用）與反向
export function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => {
      const b64 = String(r.result).split(',')[1];
      if (typeof b64 === 'string') res(b64); else rej(new Error('照片資料格式不正確'));
    };
    r.onerror = () => rej(r.error || new Error('照片讀取失敗'));
    r.readAsDataURL(blob);
  });
}
export function base64ToBlob(b64, type = 'image/jpeg') {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Blob([u8], { type });
}

export function viewPhoto(url) {
  const ov = document.createElement('div');
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:60;display:flex;align-items:center;justify-content:center';
  ov.innerHTML = `<img src="${url}" style="max-width:100%;max-height:100%;object-fit:contain">`;
  ov.onclick = () => ov.remove();
  document.body.appendChild(ov);
}
