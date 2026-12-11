// 記住分類習慣：同一個店家（或備註）下次自動套用你上次選的分類
import { db } from './db.js';
import { guessCategory } from './categories.js';

const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

export async function learn(tx) {
  const keys = [tx.store, tx.note].map(norm).filter(k => k && k.length <= 40);
  for (const key of keys) {
    const old = await db.get('rules', key);
    await db.put('rules', { key, categoryId: tx.categoryId, type: tx.type,
      hits: old && old.categoryId === tx.categoryId ? old.hits + 1 : 1 });
  }
}

// 先查學到的習慣（店家優先，再看備註），沒有才用內建關鍵字
export async function suggestCategory({ store, note, items, type = 'expense' } = {}) {
  for (const key of [store, note].map(norm).filter(Boolean)) {
    const r = await db.get('rules', key);
    if (r && r.type === type) return r.categoryId;
  }
  if (type !== 'expense') return null;
  return guessCategory(store, note, (items || []).map(i => i.name).join(' '));
}

export async function listRules() { return db.all('rules'); }
export async function deleteRule(key) { return db.del('rules', key); }
