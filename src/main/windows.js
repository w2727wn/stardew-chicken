// 窗口管理：桌宠透明置顶窗口 + 设置窗口
const { BrowserWindow, screen, app } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

// 气泡区：正上方 1 个精灵格（与角色同为 16x16 格，缩放同步），纵向不留额外空间
function bubbleHeight(scale) {
  return Math.round(16 * scale);
}

let petWin = null;
let settingsWin = null;
let lastAppRoot = null;
let lastSettingsHeight = 520; // 上次贴合后的内容高度：重新打开时先按这个尺寸显示，减少跳动

// 非置顶模式下的「显示桌面」守护进程（tools/desktop-guard/ShowDesktopGuard.exe）。
// Windows 的显示桌面会把桌面抬到普通窗口之上，且 Electron 收不到任何事件；
// 守护进程检测到桌面盖住桌宠时临时把它提为 TOPMOST，离开显示桌面后恢复为非置顶并插回前台窗口之后。
let desktopGuard = null;
let guardWarned = false;

function stopDesktopGuard() {
  if (desktopGuard) {
    const g = desktopGuard;
    desktopGuard = null;
    try { g.kill(); } catch { /* 忽略 */ }
  }
}

function ensureDesktopGuard(pw, onTop) {
  stopDesktopGuard();
  if (!pw || pw.isDestroyed() || onTop || process.platform !== 'win32' || !lastAppRoot) return;
  const exe = app.isPackaged
    ? path.join(process.resourcesPath, 'ShowDesktopGuard.exe')
    : path.join(lastAppRoot, 'tools', 'desktop-guard', 'ShowDesktopGuard.exe');
  if (!fs.existsSync(exe)) {
    if (!guardWarned) { guardWarned = true; console.log('[guard] 缺少 ShowDesktopGuard.exe，跳过显示桌面守护:', exe); }
    return;
  }
  try {
    const buf = pw.getNativeWindowHandle();
    const raw = buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0));
    const child = spawn(exe, ['0x' + raw.toString(16)], { windowsHide: true, stdio: 'ignore' });
    desktopGuard = child;
    child.on('error', () => { if (desktopGuard === child) desktopGuard = null; });
    child.on('exit', () => { if (desktopGuard === child) desktopGuard = null; });
    child.unref();
  } catch (e) {
    console.log('[guard] 启动失败:', e.message);
  }
}

// 支持小数倍缩放：窗口宽高取整到像素，气泡格与角色格保持等宽
function petSize(scale) {
  const w = Math.max(1, Math.round(16 * scale));
  return { w, h: w * 2 };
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
  lastAppRoot = appRoot;
  const cfg = store.get();
  const { w, h } = petSize(cfg.scale);
  const pos = cfg.position || defaultPosition(cfg.scale);

  // 置顶开关：默认置顶（screen-saver 层，压过普通窗口与任务栏）
  const onTop = cfg.alwaysOnTop !== false;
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
    minimizable: true, // 保持最小化能力：Win+D /「显示桌面」会触发 minimize 事件，便于立即恢复
    // 不抢焦点：点击桌宠不应把前台应用（编辑器/浏览器）的焦点抢走
    focusable: false,
    alwaysOnTop: onTop,
    icon: path.join(appRoot, 'assets', 'icons', 'app.ico'),
    webPreferences: {
      preload: path.join(appRoot, 'src', 'preload', 'pet.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  if (onTop) petWin.setAlwaysOnTop(true, 'screen-saver');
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

  petWin.on('closed', () => { stopDesktopGuard(); petWin = null; });

  // 显示桌面（Win+D / 任务栏右下角按钮 / Win+M）会把桌宠一起最小化：
  // 捕获 minimize 后短延迟恢复，重试几次避免系统动画结束后又被隐藏
  petWin.on('minimize', (event) => {
    if (event && event.preventDefault) event.preventDefault();
    let tries = 0;
    const restore = () => {
      if (!petWin || petWin.isDestroyed()) return;
      if (!petWin.isMinimized() && petWin.isVisible()) return;
      try { petWin.restore(); } catch { /* 忽略 */ }
      try { petWin.showInactive(); } catch { /* 忽略 */ }
      if (++tries < 4) setTimeout(restore, 150);
    };
    setTimeout(restore, 60);
  });
  ensureDesktopGuard(petWin, onTop);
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
  // 以角色脚底中心为锚点：连续拖动滑杆时站位不跳，只向四周伸缩
  const x = Math.round(b.x + (b.width - w) / 2);
  const y = snapped ? taskbarSnapPos(scale).y : Math.round(b.y + (b.height - h));
  petWin.setBounds({ x, y, width: w, height: h });
  clampToScreen(petWin, scale);
  if (snapped) {
    // 吸附时水平方向也要夹在任务栏范围里
    const nb = petWin.getBounds();
    const snap = taskbarSnapPos(scale);
    const sx = Math.min(Math.max(nb.x, snap.xMin), snap.xMax);
    petWin.setBounds({ x: sx, y: snap.y, width: w, height: h });
  }
}

// 置顶开关：true 压在所有窗口之上；false 退到普通层，可被其他窗口遮挡
function applyAlwaysOnTop(onTop) {
  if (!petWin || petWin.isDestroyed()) return;
  if (onTop) petWin.setAlwaysOnTop(true, 'screen-saver');
  else petWin.setAlwaysOnTop(false);
  ensureDesktopGuard(petWin, onTop);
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
    height: lastSettingsHeight,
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
  const sw = settingsWin;
  // 先显示骨架，再填充数据与贴高：CSS/首帧就绪立即显示，不等 settings:get 与字体量高；
  // 后续 fitSettingsHeight 只做微调（同时更新 lastSettingsHeight，下次打开直接命中尺寸）
  const showEarly = () => {
    if (!sw || sw.isDestroyed() || sw.isVisible()) return;
    sw.center();
    sw.show();
    sw.focus();
  };
  sw.once('ready-to-show', showEarly);
  sw.webContents.once('did-finish-load', showEarly);
  sw.loadFile(path.join(appRoot, 'src', 'renderer', 'settings', 'index.html'));
  // 兜底：极少数环境上面两个事件都未触发时，1.2 秒后照常显示，避免窗口始终不出现
  const showTimer = setTimeout(() => {
    if (!sw.isDestroyed() && !sw.isVisible()) showEarly();
  }, 1200);
  sw.on('closed', () => { clearTimeout(showTimer); settingsWin = null; });
  return settingsWin;
}

// 设置窗口高度贴合当前页内容：宽度固定，只改高度；改完重新居中并记住高度
function fitSettingsHeight(h) {
  const sw = settingsWin;
  if (!sw || sw.isDestroyed()) return;
  const target = Math.max(240, Math.min(Math.round(Number(h) || 0), 1000));
  lastSettingsHeight = target;
  const [w, curH] = sw.getContentSize();
  if (Math.abs(curH - target) >= 2) sw.setContentSize(w, target, false);
  const b = sw.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const x = Math.round(wa.x + wa.width / 2 - b.width / 2);
  const y = Math.round(wa.y + wa.height / 2 - b.height / 2);
  if (b.x !== x || b.y !== y) sw.setBounds({ x, y, width: b.width, height: b.height });
  if (!sw.isVisible()) { sw.show(); sw.focus(); }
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
  applyAlwaysOnTop,
  stopDesktopGuard,
  createOrShowSettings,
  fitSettingsHeight,
  getPetWin,
  getSettingsWin
};
