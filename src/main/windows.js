// 窗口管理：桌宠透明置顶窗口 + 设置窗口
const { BrowserWindow, screen } = require('electron');
const path = require('path');

// 气泡区：正上方 1 个精灵格（与角色同为 16x16 格，缩放同步），纵向不留额外空间
function bubbleHeight(scale) {
  return 16 * scale;
}

let petWin = null;
let settingsWin = null;

function petSize(scale) {
  return { w: 16 * scale, h: 32 * scale };
}

function defaultPosition(scale) {
  const { workArea } = screen.getPrimaryDisplay();
  const { w, h } = petSize(scale);
  return {
    x: workArea.x + workArea.width - w - 24,
    y: workArea.y + workArea.height - h - 24
  };
}

// 把窗口拉回可视区域（换显示器/改分辨率/改大小后调用）
function clampToScreen(win, scale) {
  const b = win.getBounds();
  const display = screen.getDisplayMatching(b);
  const wa = display.workArea;
  const { w, h } = petSize(scale);
  const x = Math.min(Math.max(b.x, wa.x), wa.x + wa.width - w);
  const y = Math.min(Math.max(b.y, wa.y), wa.y + wa.height - h);
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: w, height: h });
}

function createPetWindow(store, appRoot) {
  const cfg = store.get();
  const { w, h } = petSize(cfg.scale);
  const pos = cfg.position || defaultPosition(cfg.scale);

  petWin = new BrowserWindow({
    width: w,
    height: h,
    x: pos.x,
    y: pos.y,
    transparent: true,
    frame: false,
    resizable: false,
    movable: true,
    hasShadow: false,
    skipTaskbar: true,
    // 不抢焦点：点击桌宠不应把前台应用（编辑器/浏览器）的焦点抢走
    focusable: false,
    alwaysOnTop: true,
    icon: path.join(appRoot, 'assets', 'icons', 'app.ico'),
    webPreferences: {
      preload: path.join(appRoot, 'src', 'preload', 'pet.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  petWin.setAlwaysOnTop(true, 'screen-saver');
  petWin.setIgnoreMouseEvents(true, { forward: true }); // 默认穿透，命中精灵后解除
  petWin.setMenu(null);
  petWin.loadFile(path.join(appRoot, 'src', 'renderer', 'pet', 'index.html'));

  // 调试：渲染端日志与错误转发到主进程 stdout
  petWin.webContents.on('console-message', (_e, _level, message, line, sourceId) => {
    console.log('[pet-renderer]', sourceId + ':' + line, message);
  });
  petWin.webContents.on('preload-error', (_e, preloadPath, error) => {
    console.log('[pet-preload-error]', preloadPath, error);
  });
  petWin.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.log('[pet-load-fail]', code, desc, url);
  });
  petWin.webContents.on('render-process-gone', (_e, details) => {
    console.log('[pet-render-gone]', JSON.stringify(details));
  });

  petWin.on('closed', () => { petWin = null; });
  return petWin;
}

// 任务栏吸附：小鸡只能在主屏任务栏上沿水平移动
// 返回吸附 y 与 x 允许范围
function taskbarSnapPos(scale) {
  const { workArea } = screen.getPrimaryDisplay();
  const { w, h } = petSize(scale);
  return {
    y: workArea.y + workArea.height - h, // 窗口底部贴住任务栏上沿
    xMin: workArea.x,
    xMax: workArea.x + workArea.width - w
  };
}

function applyScale(scale, snapped = false) {
  if (!petWin) return;
  const { w, h } = petSize(scale);
  const b = petWin.getBounds();
  let y = b.y;
  if (snapped) {
    y = taskbarSnapPos(scale).y; // 吸附时高度随缩放重算
  }
  petWin.setBounds({ x: b.x, y: Math.round(y), width: w, height: h });
  clampToScreen(petWin, scale);
}

function createOrShowSettings(appRoot) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.center();
    settingsWin.show();
    settingsWin.focus();
    return settingsWin;
  }
  settingsWin = new BrowserWindow({
    width: 480,
    height: 520,
    title: '设置',
    // 仿星露谷：无系统标题栏，用像素风自绘标题栏
    // 位置固定：标题栏没有 drag 区域，窗口只能居中显示，用户拖不动
    frame: false,
    // 与界面木框同色，避免加载瞬间闪白
    backgroundColor: '#2b1a10',
    // 尺寸与位置都由程序控制（宽度固定、高度贴合当前页），用户不能拖拽/拉伸
    resizable: false,
    movable: false,
    maximizable: false,
    show: false,
    icon: path.join(appRoot, 'assets', 'icons', 'app.ico'),
    webPreferences: {
      preload: path.join(appRoot, 'src', 'preload', 'settings.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  settingsWin.setMenu(null);
  settingsWin.loadFile(path.join(appRoot, 'src', 'renderer', 'settings', 'index.html'));
  // 兜底：渲染端若没上报高度，1.2 秒后照常显示，避免窗口始终不出现
  const showTimer = setTimeout(() => {
    if (settingsWin && !settingsWin.isDestroyed() && !settingsWin.isVisible()) settingsWin.show();
  }, 1200);
  settingsWin.on('closed', () => { clearTimeout(showTimer); settingsWin = null; });
  return settingsWin;
}

function getPetWin() { return petWin; }
function getSettingsWin() { return settingsWin; }

module.exports = {
  bubbleHeight,
  petSize,
  defaultPosition,
  clampToScreen,
  taskbarSnapPos,
  createPetWindow,
  applyScale,
  createOrShowSettings,
  getPetWin,
  getSettingsWin
};
