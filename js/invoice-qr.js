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

function parseItems(fields, encoding) {
  const items = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const name = decodeName(fields[i].trim(), encoding);
    const qty = Number(fields[i + 1]);
    const price = Number(fields[i + 2]);
    if (!name || Number.isNaN(qty) || Number.isNaN(price)) continue;
    items.push({ name, qty, price });
  }
  return items;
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
  let items = parseItems(rest.slice(5), encoding);
  if (right && isRightQr(right)) {
    items = items.concat(parseItems(right.slice(2).split(':'), encoding));
  }
  return {
    invoiceNo, date, total, salesAmount,
    buyerId: buyerId === '00000000' ? '' : buyerId,
    sellerId, items, itemsInQr, totalItems,
    needsRight: totalItems > itemsInQr && !right,
  };
}
