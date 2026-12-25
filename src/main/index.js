// 应用入口：单实例、生命周期、IPC、定时器
const { app, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const { createStore } = require('./store');
const { createScheduler } = require('./events');
const affinity = require('./affinity');
const win = require('./windows');
const tray = require('./tray');
const updater = require('./updater');

const ACTIONS = ['idle', 'idle1', 'idle2', 'walkL', 'walkR', 'peck', 'dozeA', 'dozeB', 'dozeD'];

// 小鸡的名字：默认叫「坤」，最多 8 个字
const PET_NAME_DEFAULT = '坤';
const PET_NAME_MAX = 8;

// 垂直走动：只在「未锁定 + 未吸附任务栏」且正在水平走路时，有小概率附带小范围上下漂移
const WALK_VERTICAL_CHANCE = 0.45; // 每次走路附带上下移动的概率
const WALK_VERTICAL_RATIO = 0.36;  // 垂直速度相对水平速度的比例（比水平慢，像散步时轻微起伏）
const WALK_VERTICAL_MAX = 64;      // 单次走路的垂直位移上限（px），保证只是"小范围"移动

// 运行时状态（不落盘）
let dragging = false;
let dragOffset = { x: 0, y: 0 };
let walkTimer = null;
let scaleSaveTimer = null; // 拖动缩放滑杆会高频触发，配置落盘做防抖
let scheduler = null;
let store = null;
let appRoot = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const pw = win.getPetWin();
    if (pw) { pw.show(); }
  });

  app.whenReady().then(() => {
    appRoot = path.join(__dirname, '..', '..');
    // 更新完成的系统通知需要 AppUserModelID（与安装器写入的 appId 一致）
    app.setAppUserModelId('com.aze.desktop-pet');
    const assetsDir = path.join(appRoot, 'assets');

    // 改名（DesktopPet → Stardew Chicken）会换掉 userData 目录，
    // 老配置存在就搬过来，好感与设置不丢
    migrateLegacyConfig(app.getPath('userData'));
    store = createStore(app.getPath('userData'));
    // 占位皮肤已从清单下线：旧配置若还指向它，回退到默认小鸡皮肤
    if (!listSkins().some((k) => k.id === store.get().skinId)) {
      store.setKey('skinId', 'chicken_brown');
    }
    store.save();
    // 好感度：启动时校正（越界值回正、跨天清空当日进度）
    const aff = affinity.sync(store);

    scheduler = createScheduler(assetsDir);

    win.createPetWindow(store, appRoot);
    // 窗口高度含上方气泡格：启动时夹回可视区域，避免宠物被推出屏幕
    {
      const pw = win.getPetWin();
      if (pw) {
        win.clampToScreen(pw, store.get().scale);
        const b = pw.getBounds();
        store.setKey('position', { x: b.x, y: b.y });
        store.save();
      }
    }
    if (store.get().taskbarSnap) snapPet(); // 吸附模式下启动即对齐任务栏上沿
    tray.createTray(appRoot, {
      openSettings: () => win.createOrShowSettings(appRoot),
      togglePet: togglePet,
      checkUpdate: () => updater.checkManual(),
      restart: restartPet,
      quit: () => app.quit()
    });
    tray.updateTrayAffinity(aff.value, aff.max);

    // 在线更新：启动后自动检查；状态变化同步到设置窗口
    updater.subscribe((s) => {
      const sw = win.getSettingsWin();
      if (sw && !sw.isDestroyed()) sw.webContents.send('update:state', s);
    });
    updater.init();

    setupIpc(assetsDir);
    startTimers();

    // 支持 --settings 启动参数直接打开设置窗口
    if (process.argv.includes('--settings')) {
      win.createOrShowSettings(appRoot);
    }

    // 开发调试：--test-emote 逐行播放气泡并截图，校验主体 8 行图案与对齐
    if (process.argv.includes('--test-emote')) {
      setTimeout(async () => {
        const pw = win.getPetWin();
        if (!pw) { app.quit(); return; }
        const b = pw.getBounds();
        console.log('[test-emote] window', b.width + 'x' + b.height, 'scale', store.get().scale);
        for (let row = 1; row < 9; row++) {
          await pw.webContents.executeJavaScript(`window.__petEmotePlay(${row})`).catch(() => null);
          // 停在主体阶段（0.1s 入场之后）再截图
          await new Promise((r) => setTimeout(r, 700));
          const img = await pw.webContents.capturePage();
          fs.writeFileSync(`emote_row${row}.png`, img.toPNG());
          const dbg = await pw.webContents.executeJavaScript('JSON.stringify(window.__petDebug ? window.__petDebug().emote : null)').catch(() => 'n/a');
          console.log('[test-emote] row', row, dbg);
          await new Promise((r) => setTimeout(r, 60));
        }
        // 时序校验：入场 0.1s → 主体 1.5s → 退场 0.2s，共 1.8s 后自动消失
        // 在渲染端用 rAF 逐帧记录（入场只有 100ms，IPC 采样的 100ms 间隔看不到）
        const seq = await pw.webContents.executeJavaScript(`
          new Promise((resolve) => {
            window.__petEmotePlay(5);
            const t0 = performance.now();
            const out = [];
            let last = '';
            const step = () => {
              const e = window.__petDebug().emote;
              const cur = e.active ? e.phase + ' ' + e.row + '/' + e.frame : 'off';
              if (cur !== last) { out.push(Math.round(performance.now() - t0) + 'ms ' + cur); last = cur; }
              if (performance.now() - t0 < 2000) requestAnimationFrame(step);
              else resolve(out.join(' | '));
            };
            requestAnimationFrame(step);
          })
        `).catch((e) => String(e));
        console.log('[test-emote] 时序(rAF)', seq);
        // 冷却校验：触发后 10 秒内再点应被跳过（不影响点击的其它逻辑）
        const cd = await pw.webContents.executeJavaScript(`
          (() => {
            window.__petEmoteCdClear();
            const a = window.__petEmoteTrigger();
            const b = window.__petEmoteTrigger();
            const dbg = window.__petDebug().emote;
            return JSON.stringify({ first: a, second: b, cdMs: dbg.cdMs });
          })()
        `).catch((e) => String(e));
        console.log('[test-emote] 冷却 ->', cd);
        // 按当前动作随机触发 400 次（每次先清冷却），检查行号是否落在允许集合内且平分
        const hits = await pw.webContents.executeJavaScript(`
          (() => { const out = {}; for (let i = 0; i < 400; i++) { window.__petEmoteCdClear(); const r = window.__petEmoteTrigger(); const k = r.key + ':' + r.row; out[k] = (out[k] || 0) + 1; } return JSON.stringify(out); })()
        `).catch((e) => String(e));
        console.log('[test-emote] trigger 400x ->', hits);
        setTimeout(() => app.quit(), 300);
      }, 2500);
    }

    // 开发调试：--test-skin 依次切换全部皮肤并截图，校验切片/渲染是否正常
    if (process.argv.includes('--test-skin')) {
      setTimeout(async () => {
        const pw = win.getPetWin();
        if (!pw) { app.quit(); return; }
        const list = listSkins();
        const orig = store.get().skinId;
        for (const k of list) {
          store.setKey('skinId', k.id);
          tray.updateTrayIcon(appRoot, k.id);
          broadcastConfig();
          await new Promise((r) => setTimeout(r, 900));
          const img = await pw.webContents.capturePage();
          const out = `skin_${k.id}.png`;
          fs.writeFileSync(out, img.toPNG());
          const dbg = await pw.webContents.executeJavaScript('window.__petDebug ? JSON.stringify(window.__petDebug()) : "n/a"').catch(() => 'n/a');
          console.log('[test-skin]', k.id, '->', out, dbg);
        }
        store.setKey('skinId', orig);
        tray.updateTrayIcon(appRoot, orig);
        broadcastConfig();
        // 顺带截一张设置窗口，确认皮肤列表（预览图/名称）显示正常
        win.createOrShowSettings(appRoot);
        await new Promise((r) => setTimeout(r, 1200));
        const sw = win.getSettingsWin();
        if (sw) fs.writeFileSync('skin_settings.png', (await sw.webContents.capturePage()).toPNG());
        console.log('[test-skin] 恢复原皮肤:', orig);
        setTimeout(() => app.quit(), 400);
      }, 2500);
    }
    // 开发调试：--test-walk 启动后 4 秒触发一次走路事件，并每 500ms 打印窗口坐标
    if (process.argv.includes('--test-walk')) {
      // 捕获渲染端 console（定位渲染端逻辑断点）
      const pw0 = win.getPetWin();
      if (pw0) pw0.webContents.on('console-message', (_e, _lvl, msg) => console.log('[renderer]', msg));
      setTimeout(() => {
        playToPet({ id: 'test_walk', action: 'walk', move: true });
        console.log('[walk] 已推送 test_walk 事件');
      }, 4000);
      let n = 0;
      const t = setInterval(async () => {
        const pw = win.getPetWin();
        if (!pw) return;
        const b = pw.getBounds();
        let dbg = 'n/a';
        try {
          dbg = await pw.webContents.executeJavaScript('window.__petDebug ? JSON.stringify(window.__petDebug()) : "no-debug"');
        } catch (e) { /* ignore */ }
        console.log('[walk] t=', (n++ * 0.5).toFixed(1) + 's', 'x=', b.x, 'y=', b.y, 'renderer=', dbg);
        if (n > 44) { clearInterval(t); setTimeout(() => app.quit(), 300); }
      }, 500);
    }

    // 开发调试：--test-doze 启动后 3 秒触发一次打盹
    if (process.argv.includes('--test-doze')) {      setTimeout(() => {
        playToPet({ id: 'test_doze', action: 'doze' });
      }, 3000);
    }

    // 开发调试：--test-drag 启动后 5 秒模拟拖拽 80px，校验阈值改动没破坏拖拽
    if (process.argv.includes('--test-drag')) {
      setTimeout(async () => {
        const pw = win.getPetWin();
        if (!pw) return;
        const b0 = pw.getBounds();
        console.log('[test-drag] before x=', b0.x);
        try {
          await pw.webContents.executeJavaScript(`(() => {
            const c = document.getElementById('pet');
            const r = c.getBoundingClientRect();
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            const sx0 = window.screenX + cx, sy0 = window.screenY + cy;
            const mk = (type, sx, sy, buttons) => new MouseEvent(type, {
              bubbles: true, button: 0, buttons, clientX: cx, clientY: cy, screenX: sx, screenY: sy
            });
            c.dispatchEvent(mk('mousedown', sx0, sy0, 1));
            document.dispatchEvent(mk('mousemove', sx0 + 40, sy0, 1));
            setTimeout(() => {
              document.dispatchEvent(mk('mousemove', sx0 + 80, sy0, 1));
              document.dispatchEvent(mk('mouseup', sx0 + 80, sy0, 0));
            }, 250);
            return 'dispatched';
          })()`);
        } catch (e) { console.log('[test-drag] dispatch failed', e.message); }
        setTimeout(() => {
          const b1 = pw.getBounds();
          console.log('[test-drag] after  x=', b1.x, 'moved=', b1.x - b0.x);
          store.setKey('position', { x: b0.x, y: b0.y }); // 还原位置
          store.save();
          setTimeout(() => app.quit(), 300);
        }, 1200);
      }, 5000);
    }

    // 开发调试：--test-click 启动后 5 秒模拟点击桌宠，校验点击链路是否生效
    if (process.argv.includes('--test-click')) {
      setTimeout(async () => {
        const pw = win.getPetWin();
        if (!pw) return;
        const b = pw.getBounds();
        // 小鸡贴在窗口底部：按 16*scale 精灵区取中心（不是窗口中心）
        const scale = store.get().scale;
        const x = Math.round(b.width / 2);
        const y = Math.round(b.height - (16 * scale) / 2);
        // 点击前的动作快照（验证"点击不改变任何动作"）
        try {
          const pre = await pw.webContents.executeJavaScript('window.__petDebug ? JSON.stringify(window.__petDebug()) : "no-debug"');
          console.log('[test-click] action before', pre);
        } catch (e) { /* ignore */ }
        pw.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        pw.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
        // 点击有 260ms 延迟判定，等 900ms 抓渲染端当前动作（应已切到点击反应）
        setTimeout(async () => {
          try {
            const dbg = await pw.webContents.executeJavaScript('window.__petDebug ? JSON.stringify(window.__petDebug()) : "no-debug"');
            console.log('[test-click] renderer', dbg);
          } catch (e) { console.log('[test-click] debug failed', e.message); }
        }, 900);
        setTimeout(async () => {
          try {
            const img = await pw.webContents.capturePage();
            fs.writeFileSync(path.join(appRoot, 'test-click.png'), img.toPNG());
            console.log('[test-click] screenshot saved');
          } catch (e) { console.log('[test-click] capture failed', e.message); }
          setTimeout(() => app.quit(), 300);
        }, 2600);
      }, 5000);
    }

    // 开发调试：--test-affinity 校验好感规则（每日上限 / 跨天重置 / 满星封顶），结束后还原
    if (process.argv.includes('--test-affinity')) {
      setTimeout(() => {
        const log = (m) => console.log('[test-affinity]', m);
        const c = store.get();
        const orig = { affinity: c.affinity, affinityDate: c.affinityDate, affinityToday: c.affinityToday };
        store.setKey('affinity', 0);
        store.setKey('affinityToday', 0);
        store.setKey('affinityDate', affinity.todayKey());
        store.save();
        log('start ' + JSON.stringify(affinity.read(store)));
        for (let i = 1; i <= 3; i++) log('点击#' + i + ' ' + JSON.stringify(gainAffinity()));
        // 跨天：把日期改成很久以前，当天进度应清零、可再拿 0.5
        store.setKey('affinityDate', '2000-01-01');
        log('跨天 ' + JSON.stringify(affinity.read(store)));
        log('跨天后点击 ' + JSON.stringify(gainAffinity()));
        // 满星封顶
        store.setKey('affinity', 4.5);
        store.setKey('affinityToday', 0);
        store.setKey('affinityDate', affinity.todayKey());
        store.save();
        log('4.5 星点击 ' + JSON.stringify(gainAffinity()));
        log('满星再点 ' + JSON.stringify(gainAffinity()));
        // 还原原值（避免调试写入污染用户配置）
        store.setKey('affinity', orig.affinity);
        store.setKey('affinityDate', orig.affinityDate);
        store.setKey('affinityToday', orig.affinityToday);
        store.save();
        log('还原 ' + JSON.stringify(affinity.read(store)));
        setTimeout(() => app.quit(), 300);
      }, 2500);
    }

    // 开发调试：--test-hover 注入指针事件追踪，配合真实鼠标点击排查"下方有应用时点不动"
    if (process.argv.includes('--test-hover')) {
      setTimeout(async () => {
        const pw = win.getPetWin();
        if (!pw) return;
        console.log('[hover-test] bounds', JSON.stringify(pw.getBounds()));
        try {
          await pw.webContents.executeJavaScript(`(() => {
            window.__mv = 0;
            ['mousedown', 'mouseup', 'click', 'dblclick', 'mouseleave'].forEach((t) => {
              document.addEventListener(t, (e) => {
                console.log('[ptr]', t, 'screen', Math.round(e.screenX), Math.round(e.screenY),
                  'client', Math.round(e.clientX), Math.round(e.clientY), 'target', e.target && e.target.id);
              }, true);
            });
            document.addEventListener('mousemove', (e) => {
              if (window.__mv++ % 25) return;
              console.log('[ptr] mousemove', Math.round(e.screenX), Math.round(e.screenY),
                'client', Math.round(e.clientX), Math.round(e.clientY));
            }, true);
            return 'trace-installed';
          })()`);
        } catch (e) { console.log('[hover-test] install failed', e.message); }
        const t = setInterval(() => {
          const w = win.getPetWin();
          if (!w) return;
          const c = screen.getCursorScreenPoint();
          const b = w.getBounds();
          const inside = c.x >= b.x && c.x < b.x + b.width && c.y >= b.y && c.y < b.y + b.height;
          console.log('[hover-test] heartbeat cursor=', c.x + ',' + c.y, 'inside=', inside, 'bounds=', b.x + ',' + b.y + ' ' + b.width + 'x' + b.height);
        }, 1000);
        setTimeout(() => { clearInterval(t); app.quit(); }, 120000);
      }, 2500);
    }

    // 开发调试：--test-settings 打开设置窗口，逐页截图并打印贴合后的高度
    if (process.argv.includes('--test-settings')) {
      setTimeout(async () => {
        const sw = win.createOrShowSettings(appRoot);
        await new Promise((r) => setTimeout(r, 1400));
        const pages = ['appearance', 'affinity', 'behavior', 'about'];
        for (const p of pages) {
          await sw.webContents.executeJavaScript(`document.querySelector('.nav-item[data-page="${p}"]').click()`).catch(() => null);
          await new Promise((r) => setTimeout(r, 420));
          const [cw, ch] = sw.getContentSize();
          const need = await sw.webContents.executeJavaScript(`(() => {
            const pg = document.querySelector('.page.is-active');
            const c = document.getElementById('content');
            return Math.round(pg.getBoundingClientRect().bottom - c.getBoundingClientRect().top + c.scrollTop);
          })()`).catch(() => -1);
          const b = sw.getBounds();
          const wa = screen.getPrimaryDisplay().workArea;
          const offX = b.x + b.width / 2 - (wa.x + wa.width / 2);
          const offY = b.y + b.height / 2 - (wa.y + wa.height / 2);
          console.log('[test-settings] page', p, 'content', cw + 'x' + ch, 'pageHeight', need,
            'bounds', b.x + ',' + b.y + ' ' + b.width + 'x' + b.height,
            'centerOffset', Math.round(offX) + ',' + Math.round(offY));
          const img = await sw.webContents.capturePage();
          fs.writeFileSync(`settings_${p}.png`, img.toPNG());
        }
        // 滑杆填充（拉到 8x）
        await sw.webContents.executeJavaScript(`(() => {
          document.querySelector('.nav-item[data-page="appearance"]').click();
          const s = document.getElementById('scale');
          s.value = 8;
          s.dispatchEvent(new Event('input'));
        })()`).catch(() => null);
        await new Promise((r) => setTimeout(r, 420));
        fs.writeFileSync('settings_scale8.png', (await sw.webContents.capturePage()).toPNG());
        // 改名：把名字从当前值改成 b，看皮肤名与页面文案是否一起变
        await sw.webContents.executeJavaScript(`(() => {
          const el = document.getElementById('pet-name');
          el.focus(); el.value = '八个八个八个八个';
          el.dispatchEvent(new Event('input'));
          el.blur();
        })()`).catch(() => null);
        await new Promise((r) => setTimeout(r, 500));
        const labels = await sw.webContents.executeJavaScript(
          `Array.from(document.querySelectorAll('#skin-list span')).map((s) => s.textContent)`
        ).catch(() => []);
        console.log('[test-settings] skin labels after rename', JSON.stringify(labels));
        const texts = await sw.webContents.executeJavaScript(
          `Array.from(document.querySelectorAll('[data-tpl]')).map((e) => e.textContent)`
        ).catch(() => []);
        console.log('[test-settings] name texts after rename', JSON.stringify(texts));
        const desc = await sw.webContents.executeJavaScript(
          `document.getElementById('affinity-desc').textContent`
        ).catch(() => '');
        console.log('[test-settings] affinity desc after rename', desc);
        // 长名字下各页高度 vs 窗口高度：确认没有内容被裁（blur 后应已重新定高）
        const heights = await sw.webContents.executeJavaScript(`(() => {
          const pages = Array.from(document.querySelectorAll('.page'));
          const cur = document.querySelector('.page.is-active');
          const c = document.getElementById('content');
          const pb = parseFloat(getComputedStyle(c).paddingBottom) || 0;
          const out = {};
          for (const p of pages) {
            pages.forEach((x) => x.classList.toggle('is-active', x === p));
            out[p.id] = Math.round(p.getBoundingClientRect().bottom - c.getBoundingClientRect().top + c.scrollTop + pb);
          }
          pages.forEach((x) => x.classList.toggle('is-active', x === cur));
          return out;
        })()`).catch(() => ({}));
        const sz = sw.getContentSize();
        console.log('[test-settings] after long name heights', JSON.stringify(heights), 'content', sz.join('x'));
        fs.writeFileSync('settings_rename.png', (await sw.webContents.capturePage()).toPNG());
        console.log('[test-settings] captured all pages + scale8 + rename');
        setTimeout(() => app.quit(), 300);
      }, 2000);
    }

    // 显示器/分辨率变化时把桌宠拉回可视区（吸附时重新贴任务栏）
    screen.on('display-metrics-changed', () => {
      const pw = win.getPetWin();
      if (pw) {
        win.clampToScreen(pw, store.get().scale);
        if (store.get().taskbarSnap) snapPet();
      }
    });
  });

  app.on('window-all-closed', () => {
    // 托盘常驻，不随窗口关闭退出；由托盘"退出"结束进程
  });
}

function togglePet() {
  const pw = win.getPetWin();
  if (!pw) return;
  if (pw.isVisible()) pw.hide();
  else { pw.show(); }
}

// 任务栏吸附：把小鸡放回任务栏上沿并水平夹紧
function snapPet() {
  const pw = win.getPetWin();
  if (!pw) return;
  const scale = store.get().scale;
  const snap = win.taskbarSnapPos(scale);
  const b = pw.getBounds();
  const x = Math.min(Math.max(b.x, snap.xMin), snap.xMax);
  pw.setBounds({ x: Math.round(x), y: Math.round(snap.y), width: b.width, height: b.height });
}

// 走路结束（到时/撞边/渲染端通知）：夹回活动范围并保存坐标
function finishWalk() {
  const wasWalking = !!walkTimer;
  stopWalk();
  const pw = win.getPetWin();
  if (!pw) return;
  win.clampToScreen(pw, store.get().scale);
  if (store.get().taskbarSnap) snapPet();
  const nb = pw.getBounds();
  store.setKey('position', { x: nb.x, y: nb.y });
  // 提前结束（撞边界/无空间）要让渲染端立刻收掉走路动画，避免"动画在走人不动"
  if (wasWalking && !pw.isDestroyed()) pw.webContents.send('event:walkstop');
}

// 当前水平活动范围（吸附=任务栏宽度，否则=工作区）
function walkSpaceBounds() {
  if (store.get().taskbarSnap) {
    const snap = win.taskbarSnapPos(store.get().scale);
    return { xMin: snap.xMin, xMax: snap.xMax };
  }
  const { workArea } = screen.getPrimaryDisplay();
  return { xMin: workArea.x, xMax: workArea.x + workArea.width };
}

// 吸附时给水平坐标夹紧（拖拽/走路共用）
function snapClampX(x) {
  const snap = win.taskbarSnapPos(store.get().scale);
  return Math.min(Math.max(Math.round(x), snap.xMin), snap.xMax);
}

function stopWalk() {
  if (walkTimer) { clearInterval(walkTimer); walkTimer = null; }
}

function restartPet() {
  stopWalk(); // 旧窗口马上销毁：先停掉走路循环，避免定时器继续对已销毁窗口 setBounds
  dragging = false;
  const pw = win.getPetWin();
  if (pw && !pw.isDestroyed()) { pw.destroy(); }
  win.createPetWindow(store, appRoot);
}

// ---- 事件播放 ----
function playToPet(payload) {
  const pw = win.getPetWin();
  if (pw && !pw.isDestroyed()) pw.webContents.send('event:play', payload);
}

function petConfigPayload() {
  const c = store.get();
  return {
    scale: c.scale,
    skinId: c.skinId,
    locked: c.locked,
    taskbarSnap: c.taskbarSnap,
    actions: ACTIONS,
    skinDir: path.join(appRoot, 'assets', 'skins', c.skinId),
    // 点击气泡素材（全局共用，不随皮肤变化）
    emoteSrc: path.join(appRoot, 'assets', 'emotes', 'emote.png')
  };
}

function broadcastConfig() {
  const pw = win.getPetWin();
  if (pw && !pw.isDestroyed()) {
    pw.webContents.send('config:updated', petConfigPayload());
  }
}

// ---- 好感度 ----
// 点击后结算一次：能加就 +0.5（每天上限 0.5、总量上限 5 星）
function gainAffinity() {
  const a = affinity.gain(store);
  broadcastAffinity(a);
  return a;
}

// 好感变化同步到设置窗口与托盘提示
function broadcastAffinity(a) {
  const sw = win.getSettingsWin();
  if (sw && !sw.isDestroyed()) sw.webContents.send('affinity:updated', a);
  tray.updateTrayAffinity(a.value, a.max);
}

// ---- IPC ----
function setupIpc(assetsDir) {
  // 渲染端初始配置
  ipcMain.handle('pet:get-config', () => petConfigPayload());

  // 系统光标位置：渲染端判断 mouseleave 是"真离开"还是穿透转发造成的假离开
  ipcMain.handle('pet:cursor', () => screen.getCursorScreenPoint());

  // 像素命中 → 切换鼠标穿透（拖拽中保持可交互）
  ipcMain.on('pet:hover', (_e, active) => {
    const pw = win.getPetWin();
    if (!pw) return;
    if (dragging) return;
    if (process.argv.includes('--test-hover')) {
      console.log('[hover]', JSON.stringify({
        active,
        cursor: screen.getCursorScreenPoint(),
        bounds: pw.getBounds(),
        t: Date.now()
      }));
    }
    pw.setIgnoreMouseEvents(!active, { forward: !active });
  });

  // 拖拽
  ipcMain.on('pet:drag-start', (_e, { screenX, screenY }) => {
    const pw = win.getPetWin();
    if (!pw || store.get().locked) return;
    dragging = true;
    const b = pw.getBounds();
    dragOffset = { x: screenX - b.x, y: screenY - b.y };
    pw.setIgnoreMouseEvents(false, { forward: false });

    const ev = scheduler.pick('onDragStart');
    if (ev) playToPet(ev);
  });

  ipcMain.on('pet:drag-move', (_e, { screenX, screenY }) => {
    const pw = win.getPetWin();
    if (!pw || !dragging) return;
    const { w, h } = win.petSize(store.get().scale);
    const snapped = store.get().taskbarSnap;
    pw.setBounds({
      x: snapped ? snapClampX(screenX - dragOffset.x) : Math.round(screenX - dragOffset.x),
      y: snapped ? win.taskbarSnapPos(store.get().scale).y : Math.round(screenY - dragOffset.y),
      width: w,
      height: h
    });
  });

  ipcMain.on('pet:drag-end', () => {
    const pw = win.getPetWin();
    if (!pw || !dragging) return;
    dragging = false;
    const b = pw.getBounds();
    win.clampToScreen(pw, store.get().scale);
    if (store.get().taskbarSnap) snapPet();
    const nb = pw.getBounds();
    store.setKey('position', { x: nb.x, y: nb.y });
    // 恢复穿透由渲染端下一次 mousemove/hover 决定
    const ev = scheduler.pick('onDragEnd');
    if (ev) playToPet(ev);
  });

  // 单击/双击 → 抽随机事件 + 加好感
  ipcMain.handle('pet:interact', (_e, type) => {
    if (!['onClick', 'onDoubleClick'].includes(type)) return null;
    const ev = scheduler.pick(type);
    // 好感：一次点击手势只结算一次（双击时渲染端会取消 onClick 的定时器）
    const aff = gainAffinity();
    if (process.argv.includes('--test-click')) console.log('[test-click] interact', type, '-> picked', JSON.stringify(ev), 'affinity', JSON.stringify(aff));
    // 抽到事件要主动推给桌宠窗口（原来只 return 给渲染端，渲染端又丢弃了 → 点击永远没反应）
    if (ev) playToPet(ev);
    return { event: ev, affinity: aff };
  });

  // 水平可移动范围（渲染端选走路方向用）；xMax 已减去窗口宽度
  ipcMain.handle('pet:walk-space', () => {
    const { xMin, xMax } = walkSpaceBounds();
    const pw = win.getPetWin();
    const w = pw ? pw.getBounds().width : 0;
    return { x: pw ? pw.getBounds().x : xMin, xMin, xMax: xMax - w };
  });

  // 走路：按方向平移窗口，位置锁定时不移动；吸附时只沿任务栏上沿走
  // 注意：位置用内存浮点累加器驱动——DPI 缩放下逐 tick 读 getBounds 累加
  // 会因物理像素舍入原地打转（1.05 DIP/步会被舍回 0）
  ipcMain.on('pet:walk-start', (_e, { durationMs, dir }) => {
    const pw = win.getPetWin();
    const dbg = process.argv.includes('--test-walk');
    if (dbg) console.log('[walk] start dir=', dir, 'dur=', durationMs, 'locked=', store.get().locked, 'snap=', store.get().taskbarSnap);
    if (!pw || store.get().locked) {
      if (dbg) console.log('[walk] ABORT by locked/missing window');
      return;
    }
    stopWalk();
    const started = Date.now();
    const SPEED = 35; // px/秒（原 50 减速 30%，用户要求）
    const snapped = store.get().taskbarSnap;
    const { xMin, xMax } = walkSpaceBounds();
    const b0 = pw.getBounds();
    if (dbg) console.log('[walk] bounds xMin=', xMin, 'xMax=', xMax, 'x=', b0.x, 'width=', b0.width);
    // 该方向没有可走空间 → 直接把走路收掉（不能让动画播着人不动）
    const room = dir >= 0 ? (xMax - b0.width) - b0.x : b0.x - xMin;
    if (room < 12) {
      if (dbg) console.log('[walk] ABORT no room, room=', room);
      pw.webContents.send('event:walkstop');
      return;
    }
    let x = b0.x; // 浮点累加器（真值）
    const width = b0.width, height = b0.height;

    // 垂直方向：仅「未吸附任务栏」时考虑（位置固定已在上面拦截）。
    // 条件：只在水平走路的这次位移里，按一定概率附带一个小范围上下漂移。
    const wa = screen.getPrimaryDisplay().workArea;
    const yMin = wa.y;
    const yMax = wa.y + wa.height - height;
    let y = Math.min(Math.max(b0.y, yMin), yMax); // 垂直浮点累加器
    let vy = 0;
    if (!snapped && yMax > yMin) {
      const forceVertical = process.argv.includes('--test-walk-v'); // 调试强制启用
      if (forceVertical || Math.random() < WALK_VERTICAL_CHANCE) {
        const roomUp = y - yMin;
        const roomDown = yMax - y;
        let vyDir = Math.random() < 0.5 ? -1 : 1;
        // 贴近某侧边界时改走另一侧，避免一起步就撞边
        if (vyDir < 0 && roomUp < 8) vyDir = 1;
        else if (vyDir > 0 && roomDown < 8) vyDir = -1;
        const room = vyDir < 0 ? roomUp : roomDown;
        const maxTravel = Math.min(WALK_VERTICAL_MAX, room);
        if (maxTravel >= 8) {
          const durSec = Math.max(durationMs, 1) / 1000;
          // 速度同时受「水平速度比例」和「单次位移上限」约束 → 一定是小范围缓移
          const speed = Math.min(SPEED * WALK_VERTICAL_RATIO, maxTravel / durSec);
          vy = vyDir * speed;
        }
      }
    }
    if (dbg) console.log('[walk] vertical vy=', vy.toFixed(2), 'y0=', b0.y, 'range=', yMin + '~' + yMax);

    walkTimer = setInterval(() => {
      // 窗口可能在走路途中被销毁（重启桌宠、更新退出等）：停止循环，避免 setBounds 抛 Object has been destroyed
      if (pw.isDestroyed()) { stopWalk(); return; }
      x += (dir >= 0 ? 1 : -1) * SPEED * 0.03;
      if (store.get().taskbarSnap) {
        // 走路途中才打开吸附：立刻回到任务栏线并停掉垂直分量
        y = win.taskbarSnapPos(store.get().scale).y;
        vy = 0;
      } else if (vy !== 0) {
        y += vy * 0.03;
        // 撞到工作区上下沿：贴边并停掉垂直分量，水平继续走
        if (y <= yMin) { y = yMin; vy = 0; }
        else if (y >= yMax) { y = yMax; vy = 0; }
      }
      const clamped = Math.min(Math.max(x, xMin), xMax - width);
      if (clamped !== x) {
        // 撞到活动边界：贴边、落盘并提前结束（避免原地踏步）
        x = clamped;
        pw.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
        finishWalk();
        return;
      }
      pw.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
      if (Date.now() - started >= durationMs) {
        finishWalk();
      }
    }, 30);
  });

  ipcMain.on('pet:walk-stop', () => finishWalk());

  // 右键桌宠打开设置
  ipcMain.on('pet:open-settings', () => win.createOrShowSettings(appRoot));

  // ---- 设置窗口 ----
  ipcMain.handle('settings:get', () => {
    const c = store.get();
    return {
      config: {
        skinId: c.skinId,
        petName: c.petName,
        scale: c.scale,
        locked: c.locked,
        taskbarSnap: c.taskbarSnap,
        alwaysOnTop: c.alwaysOnTop !== false,
        autoLaunch: c.autoLaunch
      },
      skins: listSkins(),
      affinity: affinity.read(store),
      version: app.getVersion(),
      update: updater.getState()
    };
  });

  ipcMain.handle('settings:set', (_e, patch) => {
    const c = store.get();
    const skins = listSkins();

    if (patch.scale !== undefined) {
      // 平滑缩放：接受小数（保留 1 位），范围 1.0 ~ 8.0
      const s = Math.round(Number(patch.scale) * 10) / 10;
      if (Number.isFinite(s) && s >= 1 && s <= 8 && s !== c.scale) {
        if (walkTimer) finishWalk(); // 走路途中缩放：先结束旧尺寸的位移循环
        c.scale = s;
        win.applyScale(s, c.taskbarSnap);
        const pw = win.getPetWin();
        if (pw) {
          const nb = pw.getBounds();
          c.position = { x: nb.x, y: nb.y }; // 缩放用了新锚点，同步落盘位置
        }
        broadcastConfig();
      }
    }
    if (patch.skinId !== undefined && skins.some((k) => k.id === patch.skinId) && patch.skinId !== c.skinId) {
      c.skinId = patch.skinId;
      tray.updateTrayIcon(appRoot, c.skinId);
      broadcastConfig();
    }
    if (patch.petName !== undefined) {
      // 去空格、限 8 个字，空名字回落到默认名
      const name = String(patch.petName || '').trim().slice(0, PET_NAME_MAX) || PET_NAME_DEFAULT;
      if (name !== c.petName) {
        c.petName = name;
        broadcastConfig();
      }
    }
    if (patch.locked !== undefined) {
      c.locked = !!patch.locked;
      broadcastConfig();
    }
    if (patch.taskbarSnap !== undefined) {
      c.taskbarSnap = !!patch.taskbarSnap;
      if (c.taskbarSnap) snapPet(); // 开启后立即吸附到任务栏上沿
      broadcastConfig();
    }
    if (patch.alwaysOnTop !== undefined) {
      const onTop = !!patch.alwaysOnTop;
      if (onTop !== (c.alwaysOnTop !== false)) {
        c.alwaysOnTop = onTop;
        win.applyAlwaysOnTop(onTop); // 立即生效：取消置顶后落到普通窗口层，可被其他窗口遮挡
      }
    }
    if (patch.autoLaunch !== undefined) {
      c.autoLaunch = !!patch.autoLaunch;
      app.setLoginItemSettings({
        openAtLogin: c.autoLaunch,
        path: app.getPath('exe'),
        args: ['--hidden']
      });
    }
    // 滑杆拖动时事件很密：只改缩放就延迟落盘，其它设置照旧立即保存
    if (Object.keys(patch).length === 1 && patch.scale !== undefined) {
      clearTimeout(scaleSaveTimer);
      scaleSaveTimer = setTimeout(() => {
        scaleSaveTimer = null;
        try { store.save(); } catch { /* 忽略 */ }
      }, 250);
    } else {
      store.save();
    }
    return {
      ok: true,
      config: { skinId: c.skinId, petName: c.petName, scale: c.scale, locked: c.locked, taskbarSnap: c.taskbarSnap, alwaysOnTop: c.alwaysOnTop !== false, autoLaunch: c.autoLaunch }
    };
  });

  // 设置窗口高度贴合当前页内容：宽度固定，只改高度；改完重新居中
  ipcMain.on('settings:fit-height', (_e, h) => {
    const sw = win.getSettingsWin();
    if (!sw || sw.isDestroyed()) return;
    const target = Math.max(240, Math.min(Math.round(Number(h) || 0), 1000));
    const [w, curH] = sw.getContentSize();
    if (Math.abs(curH - target) >= 2) sw.setContentSize(w, target, false);
    // 位置固定：始终摆在所在屏幕正中（窗口不可拖动）
    const b = sw.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    const x = Math.round(wa.x + wa.width / 2 - b.width / 2);
    const y = Math.round(wa.y + wa.height / 2 - b.height / 2);
    if (b.x !== x || b.y !== y) sw.setBounds({ x, y, width: b.width, height: b.height });
    // 首次贴合完成后再显示窗口（创建时是隐藏的）
    if (!sw.isVisible()) { sw.show(); sw.focus(); }
  });

  ipcMain.on('app:quit', () => app.quit());

  // ---- 在线更新 ----
  ipcMain.handle('update:get', () => updater.getState());
  ipcMain.handle('update:check', () => { updater.check(); return updater.getState(); });
  ipcMain.handle('update:install', () => updater.quitAndInstall());
}

// 改名会换掉 userData 目录：新目录里还没有配置时，把老目录的配置搬过来
// （老版本打包名 DesktopPet，开发态包名 desktop-pet）
function migrateLegacyConfig(dataDir) {
  const target = path.join(dataDir, 'pet-config.json');
  if (fs.existsSync(target)) return;
  for (const legacy of ['DesktopPet', 'desktop-pet']) {
    const src = path.join(app.getPath('appData'), legacy, 'pet-config.json');
    if (src === target || !fs.existsSync(src)) continue;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.copyFileSync(src, target);
      console.log('[migrate] 配置已从', src, '迁移');
    } catch (e) {
      console.log('[migrate] 迁移失败', e.message);
    }
    return;
  }
}

function listSkins() {
  const manifestPath = path.join(appRoot, 'assets', 'skins', 'manifest.json');
  let manifest = { skins: [] };
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch { /* 空清单时用默认 */ }
  const skins = (manifest.skins || [])
    .filter((k) => fs.existsSync(path.join(appRoot, 'assets', 'skins', k.id || k.dir)))
    .map((k) => {
      const dir = path.join(appRoot, 'assets', 'skins', k.id || k.dir);
      // 预览图：优先 skin 自带的 preview.png（已按内容裁紧放大）；老皮肤回退待机帧
      const prefer = ['preview.png', 'idle1.png', 'idle.png', 'walkL.png', 'tray.png', 'walkR.png'];
      const hit = prefer.map((f) => path.join(dir, f)).find((p) => fs.existsSync(p));
      return {
        id: k.id || k.dir,
        name: k.name || k.id || k.dir,
        // 名字模板：{name} 会替换成小鸡当前的名字（如「棕棕坤」「白坤宝」）
        nameTemplate: k.nameTemplate || '',
        preview: hit || path.join(dir, 'idle1.png')
      };
    });
  return skins;
}

// ---- 定时器 ----
function startTimers() {
  // 自主行为：每 8~16 秒尝试一次（散步/啄食/发呆）
  (function idleLoop() {
    setTimeout(() => {
      const pw = win.getPetWin();
      if (pw && !pw.isDestroyed() && pw.isVisible() && !dragging) {
        const ev = scheduler.pick('onIdle');
        if (ev) playToPet(ev);
      }
      idleLoop();
    }, 8000 + Math.floor(Math.random() * 8000));
  })();

  // 退出前保存
  app.on('before-quit', () => {
    try { store.save(); } catch { /* 忽略 */ }
    // 退出时一并结束显示桌面守护进程
    win.stopDesktopGuard();
    // 更新安装前要释放托盘，避免安装器覆盖 exe 时文件被占用
    tray.destroyTray();
  });
}
