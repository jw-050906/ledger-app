import { toast, roundMoney } from './util.js';

// 輕量 IndexedDB 包裝：交易、分類、預算、設定都存在手機本機
const DB_NAME = 'ledger-db';
const DB_VERSION = 4;
let dbPromise;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) throw new Error('這個瀏覽器不支援本機資料庫');
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = e => {
      const db = req.result;
      if (e.oldVersion < 1) {
        const tx = db.createObjectStore('transactions', { keyPath: 'id', autoIncrement: true });
        tx.createIndex('date', 'date');
        tx.createIndex('invoiceNo', 'invoiceNo');
        db.createObjectStore('categories', { keyPath: 'id' });
        db.createObjectStore('budgets', { keyPath: 'key' });
        db.createObjectStore('settings', { keyPath: 'key' });
      }
      if (e.oldVersion < 2) {
        // 照片附件：{ id, txId, blob, createdAt }
        const ph = db.createObjectStore('photos', { keyPath: 'id', autoIncrement: true });
        ph.createIndex('txId', 'txId');
        // 學到的分類習慣：{ key: 店名或備註（小寫）, categoryId, type, hits }
        db.createObjectStore('rules', { keyPath: 'key' });
        // 固定收支：{ id, type, amount, categoryId, note, store, freq, startDate, lastRun, active }
        db.createObjectStore('recurring', { keyPath: 'id', autoIncrement: true });
        // 常用項目：{ id, label, type, amount, categoryId, note, order }
        db.createObjectStore('quick', { keyPath: 'id', autoIncrement: true });
      }
      if (e.oldVersion < 3) {
        // 帳戶：{ id, name, kind: cash|bank|card|wallet, icon, opening, order, archived }
        db.createObjectStore('accounts', { keyPath: 'id' });
        // 支付工具（LINE Pay、街口…）：{ id, name, icon, accountId（綁定的預設帳戶）, order, archived }
        db.createObjectStore('channels', { keyPath: 'id' });
        // 交易多了可省略的 accountId、channelId，以及新類型 transfer（accountId → toAccountId）；舊資料不用改
      }
      if (e.oldVersion < 4) {
        // 投資：股票買賣紀錄（唯一真實來源；持股、成本、損益都從這裡即時推算，不另存持股）
        // { id, date, stockId, side: buy|sell, shares（股）, price, fee, tax, note, createdAt }
        const it = db.createObjectStore('investTrades', { keyPath: 'id', autoIncrement: true });
        it.createIndex('stockId', 'stockId');
        it.createIndex('date', 'date');
        // 股票基本資料（FinMind 帶入）：{ stockId, name, kind: stock|etf, lastFetched, splits, splitsCheckedOn }
        db.createObjectStore('securities', { keyPath: 'stockId' });
        // 收盤價快取，可隨時重抓：{ stockId, date, close }
        db.createObjectStore('prices', { keyPath: ['stockId', 'date'] });
      }
    };
    req.onblocked = () => alert('請關閉其他開著記帳本的分頁後重新整理');
    req.onsuccess = () => {
      const db = req.result;
      // 新版 App 要升級資料庫時，舊分頁讓出連線並重新載入
      db.onversionchange = () => {
        db.close();
        dbPromise = undefined;
        toast('App 已更新，即將重新載入…', 'warn');
        setTimeout(() => location.reload(), 1500);
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  // 開啟失敗時不要把失敗結果記住，下次呼叫（例如按「重試」）會重新開啟
  dbPromise.catch(() => { dbPromise = undefined; });
  return dbPromise;
}

// 新交易的預設欄位
export function txRecord(tx) {
  const rec = { createdAt: Date.now(), source: 'manual', items: [], note: '', store: '', ...tx };
  if (!rec.invoiceNo) delete rec.invoiceNo; // 不讓空值進索引
  for (const k of ['accountId', 'channelId', 'toAccountId']) if (!rec[k]) delete rec[k]; // 沒選就不存，等於「未指定」
  if (rec.amount !== undefined) rec.amount = roundMoney(rec.amount); // 所有新紀錄（含固定收支、CSV 匯入）都只存到小數兩位
  return rec;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name, mode = 'readonly') {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

// 備份提醒用：記下「從什麼時候開始有還沒備份的變動」（設定 unbackedSince）。
// 只看會被完整備份的資料；設定（金鑰、模型、提醒時間）本身的變動不算。
// 每次都重新讀取（不快取），其他分頁做了備份也能正確重新計時。
const BACKED_UP_STORES = new Set(['transactions', 'categories', 'budgets', 'rules', 'recurring', 'quick', 'photos', 'accounts', 'channels', 'investTrades', 'securities']);
let lastWriteAt = 0; // 這個分頁最後一次寫入資料的時間（備份時用來判斷備份期間有沒有新變動）
export const lastDataWriteAt = () => lastWriteAt;
async function noteChange(names) {
  if (!names.some(n => BACKED_UP_STORES.has(n))) return;
  lastWriteAt = Date.now();
  try {
    if (await db.getSetting('unbackedSince') == null) await db.setSetting('unbackedSince', lastWriteAt);
  } catch {} // 記不起來不影響這次寫入，下次寫入再試
}

export const db = {
  async all(name) { return wrap((await store(name)).getAll()); },
  async get(name, key) { return wrap((await store(name)).get(key)); },
  // silent：App 自己寫入的預設資料（例如第一次開啟時的預設分類），不算使用者的變動
  async put(name, value, { silent = false } = {}) {
    const r = await wrap((await store(name, 'readwrite')).put(value));
    if (!silent) await noteChange([name]);
    return r;
  },
  async del(name, key) { const r = await wrap((await store(name, 'readwrite')).delete(key)); await noteChange([name]); return r; },
  async count(name) { return wrap((await store(name)).count()); },
  // 在同一個唯讀 transaction 裡讀多個資料表，得到同一時間點的一致資料（備份用）
  async snapshot(names) {
    const idb = await open();
    return new Promise((resolve, reject) => {
      const t = idb.transaction(names, 'readonly');
      const out = {};
      for (const n of names) t.objectStore(n).getAll().onsuccess = e => { out[n] = e.target.result; };
      t.oncomplete = () => resolve(out);
      t.onabort = t.onerror = () => reject(t.error || new Error('讀取資料失敗'));
    });
  },
  async clear(name) { const r = await wrap((await store(name, 'readwrite')).clear()); await noteChange([name]); return r; },

  // 交易：依日期區間查詢（含頭尾，YYYY-MM-DD）
  async txBetween(from, to) {
    const s = await store('transactions');
    return wrap(s.index('date').getAll(IDBKeyRange.bound(from, to)));
  },
  // 同一個發票號碼的所有紀錄（號碼在不同期可能重複出現，所以不能只取一筆）
  async txsByInvoice(no) {
    const s = await store('transactions');
    return wrap(s.index('invoiceNo').getAll(no));
  },
  // 主鍵在 [lower, upper] 之間的資料（收盤價用：[代號, 日期]）
  async range(name, lower, upper) {
    return wrap((await store(name)).getAll(IDBKeyRange.bound(lower, upper)));
  },
  async addTx(tx) {
    return this.put('transactions', txRecord(tx));
  },

  // 在同一個 transaction 裡做多個讀寫：全部成功才寫入，任何一步出錯就全部取消。
  // fn(t, out) 必須同步發出請求（或在請求的 onsuccess 裡繼續發），不能 await。
  // fn 把結果放進 out；transaction 完成時以 out resolve（fn 的回傳值不會被使用）。
  async transact(names, fn) {
    const idb = await open();
    const result = await new Promise((resolve, reject) => {
      const t = idb.transaction(names, 'readwrite');
      const out = {};
      t.oncomplete = () => resolve(out);
      t.onabort = () => reject(t.error || new Error('資料庫寫入已取消'));
      try { fn(t, out); } catch (err) { try { t.abort(); } catch {} reject(err); }
    });
    await noteChange(names);
    return result;
  },

  async photosOf(txId) {
    const s = await store('photos');
    return wrap(s.index('txId').getAll(txId));
  },
  // 交易與它的照片一起刪，要嘛全部刪掉、要嘛都不動
  async deleteTx(id) {
    await this.transact(['transactions', 'photos'], t => {
      t.objectStore('photos').index('txId').getAllKeys(id).onsuccess = e => {
        for (const k of e.target.result) t.objectStore('photos').delete(k);
      };
      t.objectStore('transactions').delete(id);
    });
  },

  // 存一筆交易＋增刪照片＋更新照片數，全部在同一個 transaction 完成；
  // 任何一步失敗（例如空間不足）就整筆取消，不會留下存了一半的紀錄。
  // 照片要先壓縮好再傳進來（transaction 進行中不能 await）。
  async saveTxWithPhotos(rec, { newPhotos = [], removedPhotoIds = [] } = {}) {
    // 編輯既有紀錄時一律重算照片數（順便清掉沒有影像資料的壞照片）；新紀錄沒附照片就不用
    const touchPhotos = !!rec.id || newPhotos.length > 0 || removedPhotoIds.length > 0;
    const result = await this.transact(['transactions', 'photos'], (t, out) => {
      const txs = t.objectStore('transactions');
      const photos = t.objectStore('photos');
      const row = rec.id ? { ...rec } : txRecord(rec);
      txs.put(row).onsuccess = e => {
        const id = out.id = e.target.result;
        if (!touchPhotos) return;
        for (const pid of removedPhotoIds) photos.delete(pid);
        for (const blob of newPhotos) photos.add({ txId: id, blob, createdAt: Date.now() });
        photos.index('txId').getAll(id).onsuccess = ev => {
          const list = ev.target.result;
          for (const p of list) if (!p.blob) photos.delete(p.id);
          row.id = id;
          row.photoCount = list.filter(p => p.blob).length;
          txs.put(row);
        };
      };
    });
    return result.id;
  },

  async getSetting(key, fallback = null) {
    const r = await this.get('settings', key);
    return r ? r.value : fallback;
  },
  async setSetting(key, value) { return this.put('settings', { key, value }); },
};
