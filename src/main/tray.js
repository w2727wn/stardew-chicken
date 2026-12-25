// 托盘：固定使用程序图标（assets/icons/tray.png），右键菜单（设置/显示·隐藏/重启/退出）
const { Tray, Menu, nativeImage, app } = require('electron');
const path = require('path');
const fs = require('fs');

let tray = null;
let affinityText = ''; // 好感度文案（0.5 的整数倍，整数时不带小数）

function formatAffinity(v) {
  const n = Number(v) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function tooltipText() {
  return affinityText ? `Stardew Chicken · 好感 ${affinityText}` : 'Stardew Chicken';
}

// 程序图标优先；缺失时退回皮肤自带 tray.png
function trayIconPath(appRoot, skinId) {
  const appTray = path.join(appRoot, 'assets', 'icons', 'tray.png');
  if (fs.existsSync(appTray)) return appTray;
  const skinTray = path.join(appRoot, 'assets', 'skins', skinId || 'chicken_brown', 'tray.png');
  if (fs.existsSync(skinTray)) return skinTray;
  return appTray;
}

function createTray(appRoot, handlers) {
  const icon = loadTrayIcon(appRoot, 'chicken_brown');
  tray = new Tray(icon);
  tray.setToolTip(tooltipText());
  tray.setContextMenu(buildMenu(appRoot, handlers, 'chicken_brown'));
  return tray;
}

// 托盘图取程序图标；带 2x 表示，缩放下仍锐利
function loadTrayIcon(appRoot, skinId) {
  const icon = nativeImage.createFromPath(trayIconPath(appRoot, skinId));
  const big = path.join(appRoot, 'assets', 'icons', 'tray-32.png');
  if (fs.existsSync(big)) {
    try {
      const hi = nativeImage.createFromPath(big);
      if (!hi.isEmpty()) icon.addRepresentation({ scaleFactor: 2, width: 32, height: 32, buffer: hi.toPNG() });
    } catch (_e) { /* 加不上就用 1x */ }
  }
  return icon;
}

function buildMenu(appRoot, handlers, skinId) {
  return Menu.buildFromTemplate([
    { label: '设置', click: () => handlers.openSettings() },
    { label: '显示 / 隐藏', click: () => handlers.togglePet() },
    { label: '检查更新', click: () => { if (handlers.checkUpdate) handlers.checkUpdate(); } },
    { label: '重启 Stardew Chicken', click: () => handlers.restart() },
    { type: 'separator' },
    { label: '退出', click: () => handlers.quit() }
  ]);
}

// 换肤时刷新托盘图标（图标已固定为程序图标，仅在程序图标缺失时才随皮肤变化）
function updateTrayIcon(appRoot, skinId) {
  if (!tray) return;
  const icon = loadTrayIcon(appRoot, skinId);
  if (!icon.isEmpty()) tray.setImage(icon);
}

// 好感度变化时更新托盘悬停提示（图标不变）
function updateTrayAffinity(value, max) {
  affinityText = formatAffinity(value) + '/' + max;
  if (tray) tray.setToolTip(tooltipText());
}

function destroyTray() {
  if (tray) { tray.destroy(); tray = null; }
}

module.exports = { createTray, updateTrayIcon, updateTrayAffinity, destroyTray };
