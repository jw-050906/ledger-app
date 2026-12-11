// 照片附件：壓縮後存在手機本機（IndexedDB），不上傳
import { db } from './db.js';

// 壓縮成長邊 1280px 的 JPEG，一張約 150–300KB
export async function compressPhoto(file, maxSide = 1280, quality = 0.8) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return new Promise(res => canvas.toBlob(res, 'image/jpeg', quality));
}

export async function addPhotos(txId, blobs) {
  for (const blob of blobs) await db.put('photos', { txId, blob, createdAt: Date.now() });
}

export async function photoCount(txId) {
  return (await db.photosOf(txId)).length;
}

// 把 Blob 轉成 base64（備份用）與反向
export function blobToBase64(blob) {
  return new Promise(res => {
    const r = new FileReader();
    r.onload = () => res(r.result.split(',')[1]);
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
