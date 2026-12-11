// 輕量 IndexedDB 包裝：交易、分類、預算、設定都存在手機本機
const DB_NAME = 'ledger-db';
const DB_VERSION = 2;
let dbPromise;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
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
    };
    req.onblocked = () => alert('請關閉其他開著記帳本的分頁後重新整理');
    req.onsuccess = () => {
      const db = req.result;
      // 新版 App 要升級資料庫時，舊分頁讓出連線並重新載入
      db.onversionchange = () => { db.close(); location.reload(); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

// 新交易的預設欄位
export function txRecord(tx) {
  const rec = { createdAt: Date.now(), source: 'manual', items: [], note: '', store: '', ...tx };
  if (!rec.invoiceNo) delete rec.invoiceNo; // 不讓空值進索引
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

export const db = {
  async all(name) { return wrap((await store(name)).getAll()); },
  async get(name, key) { return wrap((await store(name)).get(key)); },
  async put(name, value) { return wrap((await store(name, 'readwrite')).put(value)); },
  async del(name, key) { return wrap((await store(name, 'readwrite')).delete(key)); },
  async clear(name) { return wrap((await store(name, 'readwrite')).clear()); },

  // 交易：依日期區間查詢（含頭尾，YYYY-MM-DD）
  async txBetween(from, to) {
    const s = await store('transactions');
    return wrap(s.index('date').getAll(IDBKeyRange.bound(from, to)));
  },
  async txByInvoice(no) {
    const s = await store('transactions');
    return wrap(s.index('invoiceNo').get(no));
  },
  async addTx(tx) {
    return this.put('transactions', txRecord(tx));
  },

  // 在同一個 transaction 裡做多個讀寫：全部成功才寫入，任何一步出錯就全部取消。
  // fn(t, out) 必須同步發出請求（或在請求的 onsuccess 裡繼續發），不能 await。
  // fn 把結果放進 out；transaction 完成時以 out resolve（fn 的回傳值不會被使用）。
  async transact(names, fn) {
    const idb = await open();
    return new Promise((resolve, reject) => {
      const t = idb.transaction(names, 'readwrite');
      const out = {};
      t.oncomplete = () => resolve(out);
      t.onabort = () => reject(t.error || new Error('資料庫寫入已取消'));
      try { fn(t, out); } catch (err) { try { t.abort(); } catch {} reject(err); }
    });
  },

  async photosOf(txId) {
    const s = await store('photos');
    return wrap(s.index('txId').getAll(txId));
  },
  async deleteTx(id) {
    for (const p of await this.photosOf(id)) await this.del('photos', p.id);
    return this.del('transactions', id);
  },

  async getSetting(key, fallback = null) {
    const r = await this.get('settings', key);
    return r ? r.value : fallback;
  },
  async setSetting(key, value) { return this.put('settings', { key, value }); },
};
