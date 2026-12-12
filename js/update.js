// 版本與更新：註冊 Service Worker，偵測到新版時在畫面上方顯示「有新版本」。
import { toast } from './util.js';

// 這個畫面載入時的版本（來自 version.js）
export const APP_VERSION = self.APP_VERSION || '未知';

const swOk = () => 'serviceWorker' in navigator && location.protocol !== 'file:';

// 問某個 Service Worker 它是哪個版本；沒回應就回傳 null
function askVersion(worker) {
  if (!worker) return Promise.resolve(null);
  return new Promise(resolve => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 3000);
    ch.port1.onmessage = e => { clearTimeout(timer); resolve(e.data); };
    worker.postMessage('version', [ch.port2]);
  });
}

function showUpdateBar(version) {
  if (document.getElementById('update-bar')) return;
  const bar = document.createElement('div');
  bar.id = 'update-bar';
  bar.className = 'update-bar';
  bar.innerHTML = '<span>有新版本 <strong></strong></span><button class="btn sm primary">立即更新</button>';
  bar.querySelector('strong').textContent = version;
  bar.querySelector('button').onclick = () => {
    // 正在編輯的視窗還開著時先確認，避免沒存的內容消失
    const modal = document.getElementById('modal');
    const editing = (modal && !modal.hidden) || document.querySelector('.modal:not(#modal):not([hidden])');
    if (editing && !confirm('目前編輯中的內容還沒儲存，確定要更新嗎？')) return;
    location.reload();
  };
  document.body.appendChild(bar);
}

// 註冊 Service Worker。網址帶上版本號，版本一變就一定會重新安裝
// （有的瀏覽器只改 version.js 不會被當成新版）；updateViaCache:'none' 讓檢查時不用暫存的舊檔。
function register(version) {
  return navigator.serviceWorker.register(`sw.js?v=${encodeURIComponent(version)}`, { updateViaCache: 'none' });
}

// 直接向伺服器讀最新的 version.js，看看是不是比目前畫面新
async function latestVersion() {
  const res = await fetch('version.js', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.text()).match(/APP_VERSION\s*=\s*'([^']+)'/)?.[1] || null;
}

// 有新版就安裝它；回傳 { version, installing }（installing：新版 Service Worker，安裝失敗可監聽）
async function installIfNewer() {
  const v = await latestVersion();
  if (!v || v === APP_VERSION) return { version: v, installing: null };
  const reg = await register(v);
  return { version: v, installing: reg.installing || reg.waiting };
}

export function watchForUpdates() {
  if (!swOk()) return;
  const sw = navigator.serviceWorker;
  // 新版 Service Worker 接手時，比對版本；和目前畫面不同才提示（第一次安裝時版本相同，不會提示）
  sw.addEventListener('controllerchange', async () => {
    const v = await askVersion(sw.controller);
    if (v && v !== APP_VERSION) showUpdateBar(v);
  });
  register(APP_VERSION).catch(() => {});
  // App 一直開著、從背景切回來時，也檢查一次有沒有新版
  document.addEventListener('visibilitychange', () => { if (!document.hidden) installIfNewer().catch(() => {}); });
}

// 設定頁的「檢查更新」
export async function checkForUpdate() {
  if (!swOk()) return toast('這個環境無法檢查更新', 'warn');
  if (document.getElementById('update-bar')) return toast('新版本已下載好，請按畫面上方的「立即更新」');
  let r;
  try { r = await installIfNewer(); }
  catch { return toast('無法檢查更新，請確認網路連線', 'warn'); }
  if (!r.installing) return toast(r.version && r.version !== APP_VERSION ? '新版本已下載好，即將顯示更新按鈕' : '已經是最新版本');
  toast(`找到新版本 ${r.version}，正在下載…`);
  r.installing.addEventListener('statechange', e => {
    if (e.target.state === 'redundant') toast('新版本下載失敗，請稍後再試', 'warn');
  });
}

// 是否已經有新版本等著更新（給其他畫面判斷錯誤原因用）
export const updatePending = () => !!document.getElementById('update-bar');
