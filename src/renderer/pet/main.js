// 桌宠渲染端主逻辑：动画循环、像素命中、单击/双击/拖拽
// 注意：sprite.js 以普通 script 加载，class 已是全局词法绑定，解构需换名
const petSpriteMod = window.__petSprite;
const petEmoteMod = window.__petEmote;

const canvas = document.getElementById('pet');
const sprite = new petSpriteMod.Sprite(canvas);
const emoteCanvas = document.getElementById('emote');
const emote = new petEmoteMod.Emote(emoteCanvas);

let cfg = { scale: 4, skinId: '', skinDir: '', locked: false };
let dragging = false;
let clickTimer = null;

// ---------- 帧动画循环（按需调度）----------
// 角色只有 2 帧/秒（打盹 0.5 帧/秒），气泡仅点击后 1.8 秒内播放：
// - 空闲时用定时器对齐到下一帧，不再常驻 requestAnimationFrame；
// - 气泡播放期间才用 rAF 驱动 25ms 级过渡帧；
// - 精灵/气泡绘制做过状态签名去重，内容不变时不会重画。
let walking = false;    // 当前事件带移动（走路）
let lastWalkDir = -1;   // 最近一次走路的方向（走路前后插对应待机用）
let pendingPose = null; // 事件结束后要恢复的待机姿势（点击类事件保持原姿势）

let rafId = 0;
let frameTimer = 0;
let inFrame = false;

function frame(ts) {
  rafId = 0;
  frameTimer = 0;
  inFrame = true;
  const now = typeof ts === 'number' ? ts : performance.now();
  const done = sprite.tick(now);
  if (done) {
    if (walking) {
      walking = false;
      window.petAPI.walkStop();
      // 走路结束 → 回到对应朝向的待机姿（用户要求）
      enterIdle(lastWalkDir < 0 ? 'idle1' : 'idle2');
    } else if (dragging) {
      cancelIdleTimer();
      sprite.setAction(currentIdlePose || sprite.baseIdle);
    } else if (pendingPose) {
      const p = pendingPose;
      pendingPose = null;
      enterIdle(p); // 点击反应播完 → 回到原来那个待机姿势
    } else {
      enterIdle();
    }
  }
  sprite.draw();
  emote.tick(now);
  emote.draw();
  inFrame = false;
  scheduleNext(now);
}

// 排下一帧：气泡播放中走 rAF；否则按当前动作帧率用一个定时器等到下一帧
function scheduleNext(now) {
  if (emote.active) {
    if (!rafId) rafId = requestAnimationFrame(frame);
    return;
  }
  if (!sprite.ready) {
    if (!frameTimer) frameTimer = setTimeout(() => { frameTimer = 0; frame(performance.now()); }, 250);
    return;
  }
  const fps = (window.__petSprite.FPS && window.__petSprite.FPS[sprite.action]) || 2;
  const interval = 1000 / fps;
  const nowMs = performance.now();
  const last = sprite.lastFrameTime || nowMs;
  let delay = last + interval - nowMs;
  if (!(delay > 0)) delay = 16;
  delay = Math.max(16, Math.min(delay, interval));
  if (!frameTimer) {
    frameTimer = setTimeout(() => { frameTimer = 0; frame(performance.now()); }, delay);
  }
}

// 外部状态变化（换动作/换皮肤/气泡触发等）后立即推进一帧并重排定时器；
// 在 frame 内部调用时由 frame 尾部统一调度，避免递归
function kick() {
  if (inFrame) return;
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  if (frameTimer) { clearTimeout(frameTimer); frameTimer = 0; }
  frame(performance.now());
}

// ---------- 待机状态机 ----------
// 2 种单帧待机姿势：idle1 朝左站 / idle2 朝右站，随机停留 5~12 秒轮换
const IDLE_VARIANTS = ['idle1', 'idle2'];
const IDLE_MS = [5000, 12000];
let idleTimer = null;
let currentIdlePose = null;
let eventSeq = 0; // 事件代数：走路前待机被新事件/拖拽打断时作废定时器

function cancelIdleTimer() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
}

// 进入待机：preferPose 指定姿势（走路前后用对应朝向），否则随机换一个（不与当前重复）
function enterIdle(preferPose) {
  cancelIdleTimer();
  const avail = IDLE_VARIANTS.filter((v) => sprite.loaded && sprite.loaded.has(v));
  if (!avail.length) {
    // 皮肤没有三态待机（如占位猫）→ 用基础待机帧
    currentIdlePose = null;
    sprite.setAction(sprite.baseIdle);
    kick();
    return;
  }
  let pose = preferPose && avail.includes(preferPose) ? preferPose : null;
  if (!pose) {
    const pool = avail.filter((v) => v !== currentIdlePose);
    pose = pool.length ? pool[Math.floor(Math.random() * pool.length)] : avail[0];
  }
  currentIdlePose = pose;
  sprite.setAction(pose);
  kick();
  idleTimer = setTimeout(() => { idleTimer = null; enterIdle(); }, randMs(IDLE_MS));
}

// 恢复待机但保持当前姿势不变（点击/拖拽结束用：点击不触发任何反馈，用户要求）
function resumeIdle() {
  cancelIdleTimer();
  if (currentIdlePose && sprite.loaded.has(currentIdlePose)) {
    sprite.setAction(currentIdlePose);
    kick();
    idleTimer = setTimeout(() => { idleTimer = null; enterIdle(); }, randMs(IDLE_MS));
  } else {
    enterIdle();
  }
}

// ---------- 初始化 / 配置更新 ----------
async function applyConfig(c) {
  const prev = cfg;
  cfg = c;
  const px = Math.max(1, Math.round(16 * c.scale));
  canvas.width = px;
  canvas.height = px;
  canvas.style.width = px + 'px';
  canvas.style.height = px + 'px';

  // 只有换皮肤（或首次加载）才读图片并重置待机状态机；
  // 拖动缩放滑杆只改画布尺寸/重绘，不重载皮肤、不打断当前动作
  const skinChanged = !sprite.ready || c.skinDir !== prev.skinDir;
  if (skinChanged) {
    await sprite.loadSkin(c.skinDir, c.scale);
    cancelIdleTimer();
    currentIdlePose = null;
    enterIdle();
  } else {
    sprite.setScale(c.scale);
  }

  // 气泡画布尺寸/位置随缩放同步（紧贴角色头顶，纵向无间隙）
  emote.resize(c.scale);
  emote.setHeadOffset(sprite.contentTop());
  if (!emote.ready) await emote.load(c.emoteSrc, c.scale);

  updateCursor();
  kick();
}

function updateCursor() {
  canvas.classList.toggle('grabbable', !cfg.locked);
  canvas.classList.toggle('grabbing', dragging);
}

// ---------- 像素命中 → 穿透切换 ----------
// 窗口默认穿透，DOM 的 mousemove 靠 Electron 的 forward 机制转发。
// 解除穿透（ignore=false）的瞬间，Chromium 会把真实光标（此刻仍属于下层窗口）
// 判成"已离开本窗口"，立刻合成一次 mouseleave：如果直接据此关掉交互，窗口就会在
// 命中/穿透之间抖动，真实点击正好掉进穿透空档穿到下面的应用（"下方有应用时点不动"）。
// 因此 mouseleave 只做延时复核，最终以"系统光标是否仍压在角色像素上"为准。
function hitAt(e) {
  const rect = canvas.getBoundingClientRect();
  return sprite.hitTest(e.clientX - rect.left, e.clientY - rect.top);
}

// 系统光标（屏幕坐标）是否压在角色像素上
function hitAtScreen(p) {
  const rect = canvas.getBoundingClientRect();
  return sprite.hitTest(p.x - window.screenX - rect.left, p.y - window.screenY - rect.top);
}

let leaveTimer = null;
let hoverSeq = 0; // 命中状态代数：异步复核期间如果有更新的 mousemove，就丢弃旧结果

function cancelLeaveCheck() {
  if (leaveTimer) { clearTimeout(leaveTimer); leaveTimer = null; }
}

async function checkLeave() {
  leaveTimer = null;
  if (dragging) return;
  const seq = hoverSeq;
  let p = null;
  try { p = await window.petAPI.cursorPos(); } catch { /* 取不到按真离开处理 */ }
  if (seq !== hoverSeq || dragging) return; // 期间有新的鼠标事件，让它们决定
  // 光标仍在角色身上 → 假离开，保持可交互（否则下一次点击会穿到下层应用）
  window.petAPI.hover(p ? hitAtScreen(p) : false);
}

document.addEventListener('mousemove', (e) => {
  hoverSeq++;
  cancelLeaveCheck();
  if (dragging) {
    window.petAPI.dragMove({ screenX: e.screenX, screenY: e.screenY });
    return;
  }
  // 已按下但还没越过阈值：超过 4px 才升级为拖拽（否则算单击）
  if (downPoint) {
    const dx = e.screenX - downPoint.x;
    const dy = e.screenY - downPoint.y;
    if (Math.hypot(dx, dy) > DRAG_THRESHOLD) startDrag(e);
    return;
  }
  window.petAPI.hover(hitAt(e));
});

document.addEventListener('mouseleave', () => {
  if (dragging) return;
  cancelLeaveCheck();
  // 40ms 后再定夺：真离开（光标已不在角色像素上）才恢复穿透
  leaveTimer = setTimeout(checkLeave, 40);
});

// 兜底复核：交互状态下定期用系统光标位置校正穿透，避免快速划出/焦点切换漏掉
// mouseleave 后窗口一直挡住下层应用（或反过来该交互时还是穿透）
setInterval(async () => {
  if (dragging || downPoint) return;
  const seq = hoverSeq;
  let p = null;
  try { p = await window.petAPI.cursorPos(); } catch { return; }
  if (seq !== hoverSeq || dragging) return;
  window.petAPI.hover(hitAtScreen(p));
}, 500);

// ---------- 拖拽 ----------
// 只有真正拖动才通知主进程 dragStart/dragEnd：
// 否则普通单击会先被当成 onDragStart 抽一次事件，把全局冷却吃掉，导致 onClick 永远抽不到事件
const DRAG_THRESHOLD = 4; // px
let downPoint = null;     // 按下时的屏幕坐标（未升级为拖拽前保留）

function startDrag(e) {
  // 拖拽打断走路/当前动作/待机轮换；素材无挣扎帧，拖拽期间保持当前站立姿
  if (walking) {
    walking = false;
    window.petAPI.walkStop();
  }
  eventSeq++; // 作废走路前待机的启动定时器
  walkPending = false;
  pendingPose = null;
  cancelIdleTimer();
  sprite.setAction(currentIdlePose || sprite.baseIdle);
  kick();
  dragging = true;
  updateCursor();
  // 用按下点作为拖拽起点，窗口不会因为阈值位移而跳一下
  window.petAPI.dragStart({ screenX: downPoint.x, screenY: downPoint.y });
  window.petAPI.dragMove({ screenX: e.screenX, screenY: e.screenY });
}

canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || cfg.locked) return;
  if (!hitAt(e)) return;
  downPoint = { x: e.screenX, y: e.screenY }; // 先记录，移动超阈值才真拖
});

document.addEventListener('mouseup', () => {
  downPoint = null;
  if (!dragging) return; // 普通单击：不走 dragEnd，交给 click 处理
  dragging = false;
  updateCursor();
  window.petAPI.dragEnd();
  resumeIdle(); // 保持当前姿势，不切换
});

// ---------- 单击 / 双击（延迟区分）----------
// 只弹头顶气泡 + 结算好感数值（气泡不改角色动画，用户要求）；
// 桌宠身上不显示任何 "+0.5" 浮层，好感变化只在设置页/托盘里看
canvas.addEventListener('click', (e) => {
  if (dragging || !hitAt(e)) return;
  emote.trigger(sprite.action); // 立即出气泡，不等双击判定
  kick();
  clearTimeout(clickTimer);
  clickTimer = setTimeout(() => {
    window.petAPI.interact('onClick');
  }, 260);
});

canvas.addEventListener('dblclick', (e) => {
  if (dragging || !hitAt(e)) return;
  emote.trigger(sprite.action);
  kick();
  clearTimeout(clickTimer);
  window.petAPI.interact('onDoubleClick');
});

// ---------- 右键 → 设置 ----------
document.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.petAPI.openSettings();
});

// ---------- 主进程推来的事件（常态自主行为）----------
// 各逻辑动作的持续时间（毫秒区间）：打盹 60s、啄食 10s、走路 6~10s（用户要求整体加长）
const ACTION_MS = {
  walk: [6000, 10000],
  peck: [10000, 10000],
  doze: [60000, 60000]  // 打盹 60 秒（原 20s × 3，用户要求）
};
const DOZE_VARIANTS = ['dozeA', 'dozeB', 'dozeD'];

function randMs([lo, hi]) {
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

// 开始播具体动作（once），走路事件同时让窗口位移
function startEventAction(name, dir, ev) {
  cancelIdleTimer();
  // 点击类事件（keepPose）播完回到原待机姿势；其他事件播完随机换姿势
  pendingPose = ev.keepPose ? (currentIdlePose || null) : null;
  sprite.setAction(name, { once: true, dir });
  kick();
  const frames = sprite.frameCount(sprite.action);
  // 按动作实际帧率折算单轮时长（打盹 0.5 帧/秒，每帧 2 秒）
  const fps = (window.__petSprite.FPS && window.__petSprite.FPS[sprite.action]) || 2;
  const cycleMs = frames * (1000 / fps);
  // 目标时长：事件自带 durationMs 优先（点击反应要短促），否则用动作默认时长
  const targetMs = ev.durationMs ? randMs(ev.durationMs) : randMs(ACTION_MS[ev.action] || [4000, 8000]);
  sprite.loopsLeft = Math.max(1, Math.round(targetMs / cycleMs));
  const durationMs = sprite.loopsLeft * cycleMs;
  if (ev.move && frames > 1 && !cfg.locked) {
    walking = true;
    lastWalkDir = dir;
    window.petAPI.walkStart({ durationMs, dir });
  }
}

// 走路待存期间（摆好姿势、等出发的那一小段）忽略其他常态事件，
// 否则常态事件一到 eventSeq 就变，还没出发的走路会被作废（"摆走姿却不移动"的主因）
let walkPending = false;
// 出发前的待机只停留一拍，避免长时间"站着像在走路但不动"
const PREWALK_MS = [1200, 2500];

// action: 逻辑动作；move: 窗口随朝向位移；方向优先选空间宽的一侧
async function playEvent(ev) {
  if (!ev) return;
  if (dragging) return; // 拖拽中不响应新事件动画
  if (!ev.action) return;
  if (walking) return;  // 走路独占：走完再响应新事件，避免"人还在滑、姿势已换"
  if (walkPending) return; // 走路已排队，别被常态事件抢走
  const seq = ++eventSeq; // 新事件接管，作废之前挂起的定时器
  let name = ev.action;
  if (name === 'doze') name = DOZE_VARIANTS[Math.floor(Math.random() * DOZE_VARIANTS.length)];
  let dir = Math.random() < 0.5 ? -1 : 1;
  let canMove = !!ev.move && !cfg.locked; // 位置锁定时不移动，也不播走路动画
  if (ev.move) {
    // 向主进程查询两侧空间：空间不足的一侧不走，两侧都不足则改为原地动作
    try {
      const s = await window.petAPI.walkSpace();
      const leftRoom = s.x - s.xMin;
      const rightRoom = s.xMax - s.x;
      if (leftRoom < 40 && rightRoom < 40) canMove = false;
      else if (leftRoom < 40) dir = 1;
      else if (rightRoom < 40) dir = -1;
      else if (leftRoom < 150 && rightRoom >= 150) dir = 1;
      else if (rightRoom < 150 && leftRoom >= 150) dir = -1;
    } catch { /* 查询失败保持随机 */ }
    if (!canMove) name = 'peck'; // 走不了就原地啄食，绝不出现"走路动画不位移"
  }
  if (ev.move && canMove) {
    // 走路触发前 → 先摆出对应朝向的待机姿（用户要求），短停一拍再出发
    walkPending = true;
    cancelIdleTimer();
    currentIdlePose = dir < 0 ? 'idle1' : 'idle2';
    sprite.setAction(currentIdlePose);
    kick();
    setTimeout(() => {
      walkPending = false;
      if (seq !== eventSeq || dragging) return; // 已被拖拽/新事件打断
      startEventAction(name, dir, ev);
    }, randMs(PREWALK_MS));
    return;
  }
  startEventAction(name, dir, ev.move ? Object.assign({}, ev, { move: false }) : ev);
}

window.petAPI.onEvent(playEvent);

// 主进程提前收掉走路（撞边界/无空间）→ 立刻结束走路动画，回到对应待机姿
window.petAPI.onWalkEnd(() => {
  if (!walking) return;
  walking = false;
  walkPending = false;
  cancelIdleTimer();
  enterIdle(lastWalkDir < 0 ? 'idle1' : 'idle2');
});

// 调试探针：主进程 --test-click 时读取当前动作，验证点击反应是否生效
window.__petDebug = () => ({
  action: sprite.action,
  pose: currentIdlePose,
  walking,
  dragging,
  ready: sprite.ready,
  emote: {
    active: emote.active,
    phase: emote.phase,
    row: emote.row,
    frame: emote.frame,
    bodyRow: emote.bodyRow,
    cdMs: Math.round(emote.cooldownLeft()),
    ready: !!emote.ready
  }
});

// 调试探针：强制播放指定行气泡（--test-emote 用）
window.__petEmotePlay = (row) => {
  emote.play(row);
  kick();
  return { bodyRow: emote.bodyRow, phase: emote.phase, row: emote.row, frame: emote.frame };
};

// 调试探针：按当前动作随机触发一次气泡，返回选中的行
window.__petEmoteTrigger = () => { const r = emote.trigger(sprite.action); kick(); return r; };

// 调试探针：清空气泡冷却（--test-emote 统计分布 / 连续触发用）
window.__petEmoteCdClear = () => {
  emote.cooldownUntil = 0;
  return emote.cooldownLeft();
};

window.petAPI.onConfig((c) => {
  applyConfig(c);
});

// ---------- 启动 ----------
(async () => {
  const c = await window.petAPI.getConfig();
  await applyConfig(c);
  window.__petReady = true;
})();
