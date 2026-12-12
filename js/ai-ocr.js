// 用 Claude 辨識發票／收據照片（API 金鑰只存在本機，直接由瀏覽器呼叫）
import { updatePending } from './update.js';
import { db } from './db.js';
import { ymd } from './util.js';

export const AI_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5（最準確，預設）' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5（較省）' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5（最省、最快）' },
];

let sdkPromise;
function loadSdk() {
  // SDK 放在專案裡（js/vendor，來源與升級方式見該資料夾的 README.md），不從外部網站載入。
  // 只在第一次使用 AI 辨識時才載入；失敗時不記住失敗結果，下次按就會重試
  sdkPromise ||= import('./vendor/anthropic-sdk-1.20.0.mjs')
    .catch(e => {
      sdkPromise = null;
      // App 已經更新、舊畫面要的檔案可能已不在網站上，這時請使用者先更新
      const msg = updatePending() ? 'App 已更新，請先按畫面上方的「立即更新」' : 'AI 元件載入失敗，請確認網路後再試';
      throw Object.assign(new Error(msg), { offline: true, cause: e });
    });
  return sdkPromise;
}

// 縮小並轉成 JPEG base64，降低上傳量與費用
export async function imageToBase64(file, maxSide = 1600) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.(); // 畫完就釋放，連續辨識多張時才不會一直佔著記憶體
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
}

export async function recognizeReceipt(file, categories) {
  const apiKey = await db.getSetting('apiKey');
  if (!apiKey) throw new Error('請先到「設定」填入 Claude API 金鑰');
  const model = await db.getSetting('aiModel', AI_MODELS[0].id);

  const [{ default: Anthropic, APIConnectionError }, data] = await Promise.all([loadSdk(), imageToBase64(file)]);
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  const catIds = categories.map(c => c.id);
  const schema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      is_receipt: { type: 'boolean', description: '照片是否為發票或收據' },
      date: { type: 'string', description: '消費日期 YYYY-MM-DD（西元；民國年請加 1911），看不出來就留空字串' },
      store: { type: 'string', description: '店家名稱' },
      total: { type: 'number', description: '應付總金額（新台幣）' },
      invoice_no: { type: 'string', description: '發票號碼（兩個英文字母+8位數字），沒有就留空字串' },
      category: { type: 'string', enum: catIds, description: '最適合的支出分類 id' },
      items: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false,
          properties: { name: { type: 'string' }, qty: { type: 'number' }, price: { type: 'number', description: '單價' } },
          required: ['name', 'qty', 'price'],
        },
      },
    },
    required: ['is_receipt', 'date', 'store', 'total', 'invoice_no', 'category', 'items'],
  };

  const catList = categories.map(c => `${c.id}=${c.name}`).join('、');
  const params = {
    model,
    // Opus 5.5 一定會先思考，思考也算在 max_tokens 裡；給太少會讓 JSON 被截斷
    max_tokens: 16000,
    output_config: { format: { type: 'json_schema', schema } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
        { type: 'text', text:
          `這是一張台灣的發票或收據照片。請讀出消費日期、店家、總金額、發票號碼與品項，並從以下分類挑一個最適合的：${catList}。` +
          `金額以收據上的「總計／應付」為準。今天是 ${ymd()}。` },
      ],
    }],
  };

  let res;
  try {
    if (model === 'claude-haiku-5-5') {
      res = await client.messages.create(params); // Haiku 5.5 沒有伺服器端備援模型
    } else {
      // Opus / Sonnet 若被安全機制拒絕，伺服器端自動改用備援模型
      res = await client.beta.messages.create({
        ...params,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });
    }
  } catch (e) {
    // 連線失敗或逾時（APIConnectionTimeoutError 是它的子類別）
    if (e instanceof APIConnectionError) throw Object.assign(new Error('連不上 AI 服務，請確認網路後再試'), { offline: true, cause: e });
    throw e;
  }

  if (res.stop_reason === 'refusal') throw new Error('AI 無法處理這張照片，請改用手動輸入');
  if (res.stop_reason === 'max_tokens') throw new Error('辨識結果不完整（品項太多），請重試或改用手動輸入');
  const text = res.content.find(b => b.type === 'text')?.text;
  if (!text) throw new Error('AI 沒有回傳結果');
  let out;
  try { out = JSON.parse(text); }
  catch { throw new Error('辨識結果不完整，請重試'); }
  if (!out.is_receipt) throw new Error('照片看起來不是發票或收據');
  return out;
}
