// 在线更新：electron-updater 封装
// 更新源在构建时写入 resources/app-update.yml（由 electron-builder 的 publish 配置生成）
const { app, Notification } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('fs');
const path = require('path');

const AUTO_CHECK_DELAY = 5000;              // 启动后 5 秒自动检查
const AUTO_CHECK_INTERVAL = 4 * 3600 * 1000; // 之后每 4 小时检查一次

let state = {
  status: 'idle',      // idle | checking | downloading | downloaded | latest | error | dev
  current: app.getVersion(),
  latest: '',
  percent: 0,
  detail: '启动时自动检查，也可以手动检查。'
};

const listeners = new Set();

function getState() { return { ...state }; }

function set(patch) {
  state = { ...state, ...patch };
  const snapshot = getState();
  listeners.forEach((fn) => {
    try { fn(snapshot); } catch { /* 订阅方异常不影响更新流程 */ }
  });
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function toast(body) {
  try {
    if (Notification.isSupported()) {
      new Notification({ title: 'Stardew Chicken', body }).show();
    }
  } catch { /* 通知失败不影响更新流程 */ }
}

// 把底层异常（含长 URL）收敛成简短可读的提示，避免原始 HTTP/网络报错出现在界面上
function friendlyError(e, wasDownloading) {
  const raw = String((e && e.message) || e || '');
  const head = wasDownloading ? '新版本下载失败' : '检查更新失败';
  const statusCode = (raw.match(/\b([45]\d\d)\b/) || [])[1];
  if (/sha512|checksum/i.test(raw)) {
    return '安装包校验失败，请稍后重试。';
  }
  if (statusCode) {
    if (statusCode === '404') return `${head}：未找到更新文件（404），请稍后重试。`;
    if (statusCode === '429') return `${head}：请求过于频繁（429），请稍后再试。`;
    if (statusCode[0] === '5') return `${head}：更新服务器暂时不可用（${statusCode}），请稍后重试。`;
    return `${head}（${statusCode}），请稍后重试。`;
  }
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|net::ERR|socket hang up|timed? ?out/i.test(raw)) {
    return `${head}：网络连接异常，请检查网络后重试。`;
  }
  return `${head}，请稍后重试。`;
}

function fail(e) {
  const wasDownloading = ['downloading', 'available'].includes(state.status);
  set({ status: 'error', detail: friendlyError(e, wasDownloading) });
}

// 便携版 / 缺少更新配置的构建不支持 electron-updater：
// 便携版每次运行都解压到 %TEMP% 随机目录，没有 resources/app-update.yml，也无法用 NSIS 覆盖安装
function unsupportedReason() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return '便携版不支持在线更新，请到 GitHub Releases 手动下载新版本。';
  }
  const config = path.join(process.resourcesPath || '', 'app-update.yml');
  if (!config || !fs.existsSync(config)) {
    return '当前版本未内置更新配置，无法在线更新。';
  }
  return '';
}
let unsupported = '';

function init() {
  if (!app.isPackaged) {
    set({ status: 'dev', detail: '开发模式不检查更新。' });
    return;
  }
  unsupported = unsupportedReason();
  if (unsupported) {
    set({ status: 'unsupported', detail: unsupported });
    return;
  }

  autoUpdater.autoDownload = true;
  // 不静默重启：桌宠常驻托盘，交给用户点「立即重启更新」
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.disableWebInstaller = true;
  autoUpdater.logger = null;

  autoUpdater.on('checking-for-update', () => {
    set({ status: 'checking', detail: '正在检查新版本…' });
  });

  autoUpdater.on('update-available', (info) => {
    set({ status: 'downloading', latest: info.version, percent: 0, detail: `发现 ${info.version}，正在下载…` });
  });

  autoUpdater.on('download-progress', (p) => {
    const percent = Math.round(p.percent || 0);
    set({ status: 'downloading', percent, detail: `正在下载 ${state.latest || '新版本'} ${percent}%` });
  });

  autoUpdater.on('update-not-available', () => {
    set({ status: 'latest', percent: 0, detail: '已经是最新版本。' });
  });

  autoUpdater.on('update-downloaded', (info) => {
    set({ status: 'downloaded', latest: info.version, percent: 100, detail: `${info.version} 已下载，点右边按钮重启更新。` });
    toast(`新版本 ${info.version} 已就绪，打开「设置 → 关于」即可重启更新。`);
  });

  autoUpdater.on('error', fail);

  setTimeout(() => { check(); }, AUTO_CHECK_DELAY);
  setInterval(() => {
    if (!['checking', 'downloading', 'downloaded'].includes(state.status)) check();
  }, AUTO_CHECK_INTERVAL);
}

// 检查更新（autoDownload 打开，发现新版本后自动下载）
function check() {
  if (!app.isPackaged) return getState();
  if (state.status === 'unsupported' || state.status === 'dev') return getState();
  if (['checking', 'downloading'].includes(state.status)) return getState();
  autoUpdater.checkForUpdates().catch(fail);
  return getState();
}

// 托盘「检查更新」：手动触发并用系统通知反馈结果（设置窗没开也能看到）
function checkManual() {
  if (!app.isPackaged) return;
  if (unsupported || state.status === 'unsupported') {
    toast(unsupported || state.detail || '当前版本不支持在线更新。');
    return;
  }
  if (['checking', 'downloading'].includes(state.status)) return;
  if (state.status === 'downloaded') {
    toast(`新版本 ${state.latest} 已准备好，打开「设置 → 关于」重启更新。`);
    return;
  }
  const stop = subscribe((s) => {
    if (s.status === 'latest') { stop(); toast('已经是最新版本。'); }
    else if (s.status === 'error') { stop(); toast(`检查更新失败：${s.detail}`); }
    else if (s.status === 'downloading') { stop(); toast(`发现新版本 ${s.latest}，正在后台下载…`); }
  });
  check();
}

// 重启并安装：electron-updater 会以 --updated /S --force-run 运行 NSIS 安装包
// 调用前需确保配置已落盘、托盘已销毁（由 before-quit 统一收尾）
function quitAndInstall() {
  if (state.status !== 'downloaded') return false;
  autoUpdater.quitAndInstall(true, true);
  return true;
}

module.exports = { init, check, checkManual, quitAndInstall, getState, subscribe };
