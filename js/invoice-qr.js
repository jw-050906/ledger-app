// 台灣電子發票證明聯 QR Code 解析
// 左 QR：發票字軌(10) 民國日期(7) 隨機碼(4) 銷售額hex(8) 總計額hex(8) 買方統編(8) 賣方統編(8) 加密驗證(24)
//        之後以 ":" 分隔：營業人自行使用區(10) : 本 QR 品項數 : 總品項數 : 編碼(0=Big5 1=UTF-8 2=Base64) : 品名:數量:單價 ...
// 右 QR：以 "**" 開頭，接續 品名:數量:單價 ...

const LEFT_RE = /^[A-Z]{2}\d{8}\d{7}[0-9A-Za-z]{4}[0-9A-Fa-f]{16}/;

// QR 原始位元組 → 字串：先試 UTF-8，不合法就用 Big5
export function decodeQrBytes(bytes, fallbackText = '') {
  if (!bytes || !bytes.length) return fallbackText;
  const u8 = Uint8Array.from(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch {}
  try { return new TextDecoder('big5').decode(u8); } catch {}
  return fallbackText;
}

export function isLeftQr(text) { return LEFT_RE.test(text || ''); }
export function isRightQr(text) { return (text || '').startsWith('**'); }

function decodeName(name, encoding) {
  if (encoding !== '2') return name;
  try {
    const bin = Uint8Array.from(atob(name), c => c.charCodeAt(0));
    return decodeQrBytes(bin, name);
  } catch { return name; }
}

// 數量、單價要是真的數字（空字串、空白不算，Number('') 會變成 0）
const NUM_RE = /^-?\d+(\.\d+)?$/;

// 解析「品名:數量:單價」的清單。只要有一組格式不對（例如品名裡有 ":" 造成整串錯位），
// 這個 QR 的品項就整組不採用（broken: true），避免把錯位的數字當成品項記下去。
function parseItems(fields, encoding) {
  const f = fields.slice();
  while (f.length && !f[f.length - 1].trim()) f.pop(); // 結尾多一個 ":" 不算錯
  if (!f.length) return { items: [], broken: false };
  if (f.length % 3) return { items: [], broken: true };
  const items = [];
  for (let i = 0; i < f.length; i += 3) {
    const name = decodeName(f[i].trim(), encoding);
    const q = f[i + 1].trim(), p = f[i + 2].trim();
    if (!name || !NUM_RE.test(q) || !NUM_RE.test(p)) return { items: [], broken: true };
    items.push({ name, qty: Number(q), price: Number(p) });
  }
  return { items, broken: false };
}

// 統一發票每兩個月一期，同一個號碼可能在不同期再出現。回傳「年-期」（期：1–6），日期不正確回傳 null
export function invoicePeriod(date) {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(date || '');
  const mon = m && Number(m[2]);
  if (!m || mon < 1 || mon > 12) return null;
  return `${m[1]}-${Math.floor((mon - 1) / 2) + 1}`;
}
// 兩張發票的日期是否在同一期；任一個日期不正確時無法判斷，當成同一期（寧可多問一次）
export function samePeriod(a, b) {
  const pa = invoicePeriod(a), pb = invoicePeriod(b);
  return !pa || !pb || pa === pb;
}

export function parseInvoiceQr(left, right = '') {
  if (!isLeftQr(left)) throw new Error('不是電子發票的左側 QR Code');
  const invoiceNo = left.slice(0, 10);
  const roc = left.slice(10, 17);
  const year = Number(roc.slice(0, 3)) + 1911;
  const date = `${year}-${roc.slice(3, 5)}-${roc.slice(5, 7)}`;
  const salesAmount = parseInt(left.slice(21, 29), 16);
  const total = parseInt(left.slice(29, 37), 16);
  const buyerId = left.slice(37, 45);
  const sellerId = left.slice(45, 53);

  const rest = left.slice(77).split(':'); // rest[0] 為空字串
  const itemsInQr = Number(rest[2]) || 0;
  const totalItems = Number(rest[3]) || 0;
  const encoding = (rest[4] || '1').trim();
  const leftParsed = parseItems(rest.slice(5), encoding);
  let items = leftParsed.items;
  let itemsBroken = leftParsed.broken;
  // 右側 QR 沒辦法確認是不是同一張發票，只能檢查品項數：
  // 合併後超過左側寫的總品項數（或總品項數不明）就不採用右側的品項
  let rightRejected = false;
  if (right && isRightQr(right)) {
    const r = parseItems(right.slice(2).split(':'), encoding);
    if (r.broken) itemsBroken = true;
    else if (!(totalItems > 0) || items.length + r.items.length > totalItems) rightRejected = r.items.length > 0;
    else items = items.concat(r.items);
  }
  return {
    invoiceNo, date, total, salesAmount,
    buyerId: buyerId === '00000000' ? '' : buyerId,
    sellerId, items, itemsInQr, totalItems,
    needsRight: totalItems > itemsInQr && !right,
    itemsBroken, rightRejected,
  };
}
