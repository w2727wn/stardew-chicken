// 桌宠窗口 IPC 桥
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petAPI', {
  getConfig: () => ipcRenderer.invoke('pet:get-config'),
  // 命中状态变化 → 主进程切换鼠标穿透
  hover: (active) => ipcRenderer.send('pet:hover', active),
  // 系统光标真实位置（屏幕 DIP 坐标）：mouseleave 真伪判定用
  cursorPos: () => ipcRenderer.invoke('pet:cursor'),
  dragStart: (pos) => ipcRenderer.send('pet:drag-start', pos),
  dragMove: (pos) => ipcRenderer.send('pet:drag-move', pos),
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
  // 走路移动：主进程按 durationMs/dir 平移窗口
  walkStart: (opts) => ipcRenderer.send('pet:walk-start', opts),
  // 走路被主进程提前结束（撞边界/无空间）→ 渲染端立即收掉走路动画
  walkStop: () => ipcRenderer.send('pet:walk-stop'),
  onWalkEnd: (cb) => ipcRenderer.on('event:walkstop', () => cb()),
  // 查询水平可移动范围（选走路方向用）
  walkSpace: () => ipcRenderer.invoke('pet:walk-space'),
  interact: (type) => ipcRenderer.invoke('pet:interact', type),
  openSettings: () => ipcRenderer.send('pet:open-settings'),
  // 主进程推来的随机事件（含闲聊）
  onEvent: (cb) => ipcRenderer.on('event:play', (_e, data) => cb(data)),
  // 配置变化（换肤/改大小/锁定）
  onConfig: (cb) => ipcRenderer.on('config:updated', (_e, data) => cb(data))
});
