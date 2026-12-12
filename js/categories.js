import { db } from './db.js';
import { esc } from './util.js';

// 分類顏色：內建分類各有固定顏色；自己新增的分類依 id 算出一個顏色（每次都一樣）
// 自訂分類可用的色系：除了內建分類用掉的 10 色，再多 4 色，降低撞色機會
export const HUES = ['amber', 'blue', 'teal', 'pink', 'purple', 'coral', 'red', 'green', 'sky', 'brown', 'indigo', 'lime', 'rose', 'olive'];
const CUSTOM_HUES = HUES.slice(10);
const DEFAULT_HUE = {
  food: 'amber', transport: 'blue', daily: 'teal', shopping: 'pink', fun: 'purple', home: 'coral',
  medical: 'red', edu: 'green', bills: 'sky', social: 'brown', other: 'gray',
  salary: 'green', bonus: 'amber', invest: 'blue', 'income-other': 'teal',
};
// 圖表用的實心顏色（和 CSS 的 --h-solid 一致）
export const HUE_SOLID = {
  amber: '#EF9F27', blue: '#378ADD', teal: '#1D9E75', pink: '#D4537E', purple: '#7F77DD', coral: '#D85A30',
  red: '#E24B4A', green: '#639922', sky: '#2BA7C9', brown: '#A57A55', gray: '#888780',
  indigo: '#4F5FD0', lime: '#8DB12B', rose: '#C2456A', olive: '#8C8A3A', none: '#C9C7BF',
};
export function catHue(id) {
  if (!id) return 'none'; // 未分類（分類已被刪除）：用虛線淡灰，和「其他」區分
  if (Object.hasOwn(DEFAULT_HUE, id)) return DEFAULT_HUE[id];
  // 自訂分類先用內建分類沒用到的 4 色（indigo、lime、rose、olive），比較不會和內建分類同色
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return CUSTOM_HUES[h % CUSTOM_HUES.length];
}
export const catColor = id => HUE_SOLID[catHue(id)];
// 一張圖裡的多個分類：同色的話後面的改用還沒用過的顏色，圖表才分得出來
export function distinctColors(ids) {
  const used = new Set();
  return ids.map(id => {
    let h = catHue(id);
    if (used.has(h) && h !== 'none') h = HUES.find(x => !used.has(x)) || h;
    used.add(h);
    return HUE_SOLID[h];
  });
}
// 彩色圓底的分類圖示；c 為 undefined 時顯示「未分類」
export function catIcon(c, cls = '') {
  return `<span class="ci hue-${catHue(c?.id)} ${cls}">${esc(c?.icon || '❓')}</span>`;
}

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
