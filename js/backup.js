// 完整備份、備份提醒與瀏覽器的「持久儲存」。
// 資料只存在這支手機的瀏覽器，這裡負責降低資料不見的風險。
import { db, lastDataWriteAt } from './db.js';
import { toast, ymd } from './util.js';
import { blobToBase64 } from './photos.js';

// 投資：買賣紀錄與股票資料要備份；收盤價（prices）可以重抓，不備份。FinMind token 在設定裡，不會進備份檔
export const BACKUP_STORES = ['transactions', 'categories', 'budgets', 'rules', 'recurring', 'quick', 'accounts', 'channels', 'investTrades', 'securities'];

const DAY = 86400000;
const FIRST_REMIND_DAYS = 7;   // 從沒備份過：有變動滿 7 天就提醒
const REMIND_DAYS = 30;        // 備份過：距上次備份滿 30 天、且之後有變動才提醒
const SNOOZE_DAYS = 7;         // 按「稍後提醒」後 7 天內不再顯示
const AUTO_PERSIST_EVERY_DAYS = 30; // 自動申請儲存保護的間隔（有的瀏覽器會跳出詢問，不要每次開 App 都問）

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  // iOS 可能要等使用者在下載詢問中按確認才開始讀取，留久一點再釋放
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// 手機上優先用「分享」存檔：使用者按取消時能知道，就不會誤記成已備份。
// 回傳 'shared'（分享完成）、'cancelled'（使用者取消）或 'downloaded'（改用下載，無法確認是否存好）
async function saveFile(parts, name) {
  const file = new File(parts, name, { type: 'application/json' });
  const mobile = matchMedia('(pointer: coarse)').matches;
  if (mobile && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (e) {
      if (e.name === 'AbortError') return 'cancelled';
      // 其他錯誤（例如準備太久、瀏覽器不再允許跳出分享）就改用下載
    }
  }
  download(file, name);
  return 'downloaded';
}

// 下載完整備份（含照片）。存好回傳 true；取消或失敗會自己顯示訊息並回傳 false。
export async function downloadFullBackup() {
  toast('準備備份中…');
  try {
    const snapshotAt = Date.now();
    // 所有資料在同一個時間點讀出，備份內容前後一致
    const snap = await db.snapshot([...BACKUP_STORES, 'photos']);
    const data = { app: 'ledger', version: 3, exportedAt: new Date(snapshotAt).toISOString() };
    for (const s of BACKUP_STORES) data[s] = snap[s];
    // 照片一張一張轉成小段資料再接起來，不組成一個超大字串，照片很多時手機才不會記憶體不足
    const parts = [JSON.stringify(data).slice(0, -1), ',"photos":['];
    let n = 0, skipped = 0;
    for (const p of snap.photos) {
      // 沒有影像資料或讀不出來的壞照片略過，不讓一張壞照片害整份備份失敗
      let b64;
      try { b64 = p.blob ? await blobToBase64(p.blob) : null; } catch { b64 = null; }
      if (!b64) { skipped++; continue; }
      const one = JSON.stringify({ ...p, blob: undefined, type: p.blob.type, data: b64 });
      parts.push(new Blob([(n++ ? ',' : '') + one]));
    }
    parts.push(']}');
    const how = await saveFile(parts, `記帳完整備份-${ymd()}.json`);
    if (how === 'cancelled') { toast('已取消，這次沒有備份', 'warn'); return false; }
    await markBackedUp(snapshotAt);
    const tail = how === 'downloaded' ? '請確認檔案已存到「檔案」App、雲端硬碟或電腦' : '請確認檔案已存到安全的地方';
    toast(skipped ? `備份完成，有 ${skipped} 張照片損壞無法備份，已略過。${tail}` : `備份完成。${tail}`, skipped ? 'warn' : undefined);
    return true;
  } catch (err) {
    toast(`備份失敗（${err?.message || err}）`, 'over');
    return false;
  }
}

// 記下「at 這個時間點的資料已經有備份」。下載完整備份、或從備份還原後呼叫。
// 如果 at 之後這個分頁又有寫入（例如備份準備期間記了一筆），那些變動不在備份裡，要繼續計時。
export async function markBackedUp(at = Date.now()) {
  const wroteAfter = lastDataWriteAt() > at ? lastDataWriteAt() : null;
  try {
    // 三個設定一起寫，要嘛全部成功、要嘛都不動
    await db.transact(['settings'], t => {
      const s = t.objectStore('settings');
      s.put({ key: 'lastBackup', value: at });
      s.delete('backupSnoozeUntil');
      if (wroteAfter) s.put({ key: 'unbackedSince', value: wroteAfter });
      else s.delete('unbackedSince');
    });
  } catch (e) { console.warn('無法記錄備份時間', e); }
}

// 是否該顯示備份提醒（純計算，方便測試）
export function reminderDue({ lastBackup, unbackedSince, snoozeUntil = 0, txCount, now = Date.now() }) {
  if (!txCount || unbackedSince == null || now < snoozeUntil) return false;
  const since = lastBackup ?? unbackedSince;
  return now - since >= (lastBackup == null ? FIRST_REMIND_DAYS : REMIND_DAYS) * DAY;
}

// 使用者自己輸入的紀錄數（一般收支＋投資交易）：只記投資的人也要有備份提醒與儲存保護
const recordCount = async () => (await db.count('transactions')) + (await db.count('investTrades'));

export async function backupStatus(now = Date.now()) {
  const [lastBackup, unbackedSince, snoozeUntil, txCount] = await Promise.all([
    db.getSetting('lastBackup'), db.getSetting('unbackedSince'), db.getSetting('backupSnoozeUntil', 0), recordCount(),
  ]);
  const since = lastBackup ?? unbackedSince;
  const days = since == null ? 0 : Math.floor((now - since) / DAY);
  return { lastBackup, unbackedSince, days, due: reminderDue({ lastBackup, unbackedSince, snoozeUntil, txCount, now }) };
}

export async function snoozeBackupReminder() {
  await db.setSetting('backupSnoozeUntil', Date.now() + SNOOZE_DAYS * DAY);
}

// 「x 天前」的說法
export function agoText(ts, now = Date.now()) {
  const d = Math.floor((now - ts) / DAY);
  return d <= 0 ? '今天' : d === 1 ? '昨天' : `${d} 天前`;
}

// ---- 持久儲存：請瀏覽器在空間不足時不要自動清掉這個 App 的資料 ----

// 回傳 true / false；瀏覽器不支援時回傳 null
export async function storagePersisted() {
  if (!navigator.storage?.persisted) return null;
  try { return await navigator.storage.persisted(); } catch { return null; }
}

let persistJob = null;
// 有紀錄之後才自動申請，而且最多每 30 天一次；設定頁的「開啟」按鈕用 force 立即申請
export function requestPersistentStorage({ force = false } = {}) {
  if (!navigator.storage?.persist) return Promise.resolve(null);
  if (persistJob && !force) return persistJob; // 同時被呼叫多次時只申請一次
  const job = (async () => {
    try {
      if (await navigator.storage.persisted()) return true;
      if (!force) {
        if ((await recordCount()) === 0) return false;
        const last = await db.getSetting('persistAskedAt', 0);
        if (Date.now() - last < AUTO_PERSIST_EVERY_DAYS * DAY) return false;
        await db.setSetting('persistAskedAt', Date.now());
      }
      return await navigator.storage.persist();
    } catch { return null; }
  })();
  if (!force) persistJob = job;
  return job;
}
