import { db } from './db.js';

export const DEFAULT_CATEGORIES = [
  { id: 'food', name: '餐飲', icon: '🍱', type: 'expense', order: 1 },
  { id: 'transport', name: '交通', icon: '🚗', type: 'expense', order: 2 },
  { id: 'daily', name: '日用品', icon: '🧴', type: 'expense', order: 3 },
  { id: 'shopping', name: '購物', icon: '🛍️', type: 'expense', order: 4 },
  { id: 'fun', name: '娛樂', icon: '🎮', type: 'expense', order: 5 },
  { id: 'home', name: '居家', icon: '🏠', type: 'expense', order: 6 },
  { id: 'medical', name: '醫療', icon: '💊', type: 'expense', order: 7 },
  { id: 'edu', name: '學習', icon: '📚', type: 'expense', order: 8 },
  { id: 'bills', name: '帳單', icon: '🧾', type: 'expense', order: 9 },
  { id: 'social', name: '交際', icon: '🎁', type: 'expense', order: 10 },
  { id: 'other', name: '其他', icon: '📦', type: 'expense', order: 99 },
  { id: 'salary', name: '薪資', icon: '💰', type: 'income', order: 1 },
  { id: 'bonus', name: '獎金', icon: '🎉', type: 'income', order: 2 },
  { id: 'invest', name: '投資', icon: '📈', type: 'income', order: 3 },
  { id: 'income-other', name: '其他收入', icon: '💵', type: 'income', order: 99 },
];

// 店名 / 品名關鍵字 → 分類（由上往下比對，先中先贏）
const RULES = [
  ['transport', ['中油', '台塑石化', '全國加油', '加油', '停車', '捷運', '台鐵', '高鐵', 'uber', '計程車', '悠遊卡', '一卡通', 'etag', '遠通']],
  ['medical', ['藥局', '藥妝', '診所', '醫院', '牙醫', '大樹', '杏一', '丁丁']],
  ['bills', ['電信', '中華電信', '台灣大哥大', '遠傳', '台電', '自來水', '瓦斯', '電費', '水費']],
  ['edu', ['書局', '誠品', '金石堂', '博客來', '補習', '課程']],
  ['fun', ['影城', '威秀', '電影', 'ktv', '錢櫃', '好樂迪', 'steam', 'netflix', 'spotify']],
  ['home', ['ikea', '特力屋', '宜得利', 'hola', '寶家']],
  ['daily', ['家樂福', '全聯', '大全聯', '好市多', 'costco', '美廉社', '寶雅', '屈臣氏', '康是美', '衛生紙', '洗衣', '牙膏']],
  ['food', ['全家', '7-eleven', '統一超商', '萊爾富', 'ok超商', '麥當勞', '肯德基', '摩斯', '星巴克', '路易莎', 'cama',
    '85度c', '餐', '飯', '麵', '咖啡', '茶', '飲', '便當', '早餐', '火鍋', '牛奶', '麵包', '飯糰']],
  ['shopping', ['uniqlo', 'net', 'zara', 'momo', '蝦皮', 'pchome', '百貨', '新光三越', 'sogo', '遠東']],
];

export function guessCategory(...texts) {
  const hay = texts.filter(Boolean).join(' ').toLowerCase();
  if (!hay) return null;
  for (const [cat, words] of RULES) {
    if (words.some(w => hay.includes(w.toLowerCase()))) return cat;
  }
  return null;
}

let cache = null;
export async function getCategories(type) {
  if (!cache) {
    let list = await db.all('categories');
    if (!list.length) {
      for (const c of DEFAULT_CATEGORIES) await db.put('categories', c, { silent: true });
      list = DEFAULT_CATEGORIES.slice();
    }
    cache = list.sort((a, b) => a.order - b.order);
  }
  return type ? cache.filter(c => c.type === type) : cache;
}
export function invalidateCategories() { cache = null; }

export async function catMap() {
  const m = {};
  for (const c of await getCategories()) m[c.id] = c;
  return m;
}
