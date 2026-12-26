// 设置窗口 IPC 桥
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('settingsAPI', {
  get: () => ipcRenderer.invoke('settings:get'),
  set: (patch) => ipcRenderer.invoke('settings:set', patch),
  // 高度贴合当前页内容（切页时调用）
  fitHeight: (h) => ipcRenderer.send('settings:fit-height', h),
  // 好感度变化（点击桌宠时主进程推送，窗口开着也能实时更新）
  onAffinity: (cb) => ipcRenderer.on('affinity:updated', (_e, a) => cb(a)),
  // 在线更新：查询/检查/重启安装，状态由主进程推送
  updateGet: () => ipcRenderer.invoke('update:get'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  onUpdateState: (cb) => ipcRenderer.on('update:state', (_e, s) => cb(s)),
  // 图鉴与每日垃圾桶
  collectionGet: () => ipcRenderer.invoke('collection:get'),
  collectionDraw: () => ipcRenderer.invoke('collection:draw'),
  quitApp: () => ipcRenderer.send('app:quit')
});
