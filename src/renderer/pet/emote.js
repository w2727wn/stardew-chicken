// 点击气泡表情：emote.png（4 列 × 9 行，帧 16x16）
// 第 1 行（索引 0）不是独立图案，而是所有气泡的【登场 / 退场过渡】：气泡由 4x5 逐帧放大到满框
// 一次点击 = 入场 0.1s（正放第 1 行 4 帧）→ 主体 1.5s（所选行 4 帧）→ 退场 0.2s（倒放第 1 行）  合计 1.8s
// 绘制在角色正上方的一格内（与角色同为 16x16 格，左边缘对齐、纵向无间隙）
const EMOTE_COLS = 4;
const EMOTE_FRAME = 16;

const EMOTE_COOLDOWN_MS = 10000; // 气泡冷却 10 秒（播完/触发后，期间点击不再出气泡）

const TRANSITION_ROW = 0; // 第 1 行：过渡动画（由小到大弹出）
const TRANS_IN_MS = 100; // 入场 0.1 秒播完 4 帧（气泡弹出）
const TRANS_OUT_MS = 200; // 退场 0.2 秒播完 4 帧（气泡收回，倒放）
const BODY_MS = 1500; // 主体气泡 1.5 秒播完 4 帧
const EMOTE_TOTAL_MS = TRANS_IN_MS + BODY_MS + TRANS_OUT_MS; // 1.8 秒
const TRANS_IN_FRAME_MS = TRANS_IN_MS / EMOTE_COLS; // 25ms/帧
const TRANS_OUT_FRAME_MS = TRANS_OUT_MS / EMOTE_COLS; // 50ms/帧
const BODY_FRAME_MS = BODY_MS / EMOTE_COLS; // 375ms/帧

// 行号（0 起）→ 图案含义（第 1 行为过渡，不参与随机）
// 0 过渡  1 水滴  2 问号  3 乱线  4 感叹号  5 爱心  6 Zzz  7 汗滴  8 笑脸
const EMOTE_ROWS = {
  // 打盹中点击：第 2、3、4、7、8 行
  doze: [1, 2, 3, 6, 7],
  // 啄米中点击：第 2、3、5、9 行
  peck: [1, 2, 4, 8],
  // 待机 / 走路时点击：第 6、9 行
  idle: [5, 8]
};

// 概率：暂定为集合内平分（后续可在此加权）
function pickEmoteRow(rows) {
  const pool = rows.filter((r) => r !== TRANSITION_ROW);
  const list = pool.length ? pool : rows;
  return list[Math.floor(Math.random() * list.length)];
}

// 角色当前动作 → 可触发气泡集合
function emoteKeyForAction(action) {
  if (!action) return 'idle';
  if (action.startsWith('doze')) return 'doze';
  if (action === 'peck') return 'peck';
  return 'idle'; // idle1 / idle2 / walkL / walkR
}

// 时间轴 → 当前该画哪一行哪一帧
// 0~0.1s：第 1 行正放（0→3）；0.1~1.6s：主体行（0→3）；1.6~1.8s：第 1 行倒放（3→0）
function frameAt(elapsed, bodyRow) {
  if (elapsed < TRANS_IN_MS) {
    const i = Math.min(EMOTE_COLS - 1, Math.floor(elapsed / TRANS_IN_FRAME_MS));
    return { phase: 'in', row: TRANSITION_ROW, frame: i };
  }
  const t2 = elapsed - TRANS_IN_MS;
  if (t2 < BODY_MS) {
    const i = Math.min(EMOTE_COLS - 1, Math.floor(t2 / BODY_FRAME_MS));
    return { phase: 'body', row: bodyRow, frame: i };
  }
  const t3 = t2 - BODY_MS;
  const i = Math.min(EMOTE_COLS - 1, Math.floor(t3 / TRANS_OUT_FRAME_MS));
  return { phase: 'out', row: TRANSITION_ROW, frame: EMOTE_COLS - 1 - i };
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function fileUrl(p) {
  return 'file:///' + p.replace(/\\/g, '/').replace(/^\//, '');
}

class Emote {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.ctx.imageSmoothingEnabled = false;
    this.img = null;
    this.scale = 4;
    this.headTop = 0;
    this.bodyRow = 1; // 本次点击选中的主体行
    this.phase = 'in'; // in / body / out
    this.row = TRANSITION_ROW;
    this.frame = 0;
    this.active = false;
    this.startTs = 0;
    this.cooldownUntil = 0; // 冷却结束时间（performance.now 时间轴）
    this.imgRev = 0;        // 气泡素材版本，参与去重签名
    this.lastSig = '';      // 上次绘制状态签名：内容未变时跳过清屏/重绘
  }

  async load(src, scale) {
    this.scale = scale;
    this.resize(scale);
    if (!src) return;
    try {
      this.img = await loadImage(fileUrl(src));
      this.ready = true;
      this.imgRev++;
      this.lastSig = '';
    } catch {
      this.img = null;
      this.ready = false;
    }
    if (!this.active) this.clear();
  }

  resize(scale) {
    this.scale = scale;
    const w = Math.max(1, Math.round(EMOTE_FRAME * scale)); // 与主进程 round(16 * scale) 对齐
    this.canvas.width = w;
    this.canvas.height = w;
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = w + 'px';
    this.applyBottom();
    this.ctx.imageSmoothingEnabled = false;
    this.lastSig = ''; // 尺寸变化会清空画布，下一帧按需重画
  }

  // 头顶空白行数（素材格上部常有透明行）：气泡尾巴要正好落在头顶，纵向不留空隙
  setHeadOffset(top) {
    this.headTop = Math.max(0, Math.min(15, top | 0));
    this.applyBottom();
  }

  applyBottom() {
    // 角色画布高 = 气泡画布高 = round(16*scale)；内容顶部距窗口底部按实际画布高换算
    const w = this.canvas.width || Math.round(EMOTE_FRAME * this.scale);
    this.canvas.style.bottom = ((EMOTE_FRAME - this.headTop) * w / EMOTE_FRAME) + 'px';
  }

  // 播放一次完整气泡：入场 0.1s → 主体行 1.5s → 退场 0.2s
  play(row) {
    if (!this.ready) return;
    this.bodyRow = Math.max(0, Math.min(8, row));
    if (this.bodyRow === TRANSITION_ROW) this.bodyRow = EMOTE_ROWS.idle[0];
    this.active = true;
    this.startTs = 0; // 由首个 tick 填充，保证第 1 帧完整显示
    const s = frameAt(0, this.bodyRow);
    this.phase = s.phase;
    this.row = s.row;
    this.frame = s.frame;
    this.draw();
  }

  // 冷却剩余毫秒（0 = 可触发）
  cooldownLeft() {
    return Math.max(0, this.cooldownUntil - performance.now());
  }

  // 按当前角色动作随机挑一行并播放；冷却中直接跳过（不影响点击的其它逻辑）
  trigger(action) {
    const now = performance.now();
    const left = this.cooldownUntil - now;
    if (left > 0) return { key: emoteKeyForAction(action), row: -1, skipped: true, leftMs: Math.round(left) };
    const key = emoteKeyForAction(action);
    const rows = EMOTE_ROWS[key] || EMOTE_ROWS.idle;
    const row = pickEmoteRow(rows);
    this.play(row);
    this.cooldownUntil = now + EMOTE_COOLDOWN_MS; // 从触发时刻开始计时
    return { key, row, skipped: false, leftMs: EMOTE_COOLDOWN_MS };
  }

  tick(ts) {
    if (!this.active) return;
    if (!this.startTs) this.startTs = ts;
    const elapsed = ts - this.startTs;
    if (elapsed >= EMOTE_TOTAL_MS) {
      this.active = false;
      this.phase = 'in';
      this.frame = 0;
      this.clear();
      return;
    }
    const s = frameAt(elapsed, this.bodyRow);
    this.phase = s.phase;
    this.row = s.row;
    this.frame = s.frame;
  }

  clear() {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.lastSig = 'idle';
  }

  draw() {
    // 气泡未播放且画布已经清空 → 什么都不做（空闲时不产生任何绘制指令）
    const sig = (this.active && this.img)
      ? (this.imgRev + '|' + this.row + '|' + this.frame + '|' + this.canvas.width + 'x' + this.canvas.height)
      : 'idle';
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    if (!this.active || !this.img) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      return;
    }
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.drawImage(
      this.img,
      this.frame * EMOTE_FRAME, this.row * EMOTE_FRAME, EMOTE_FRAME, EMOTE_FRAME,
      0, 0, this.canvas.width, this.canvas.height
    );
  }
}

if (typeof window !== 'undefined') {
  window.__petEmote = { Emote, EMOTE_ROWS, pickEmoteRow, emoteKeyForAction, frameAt, TRANSITION_ROW, EMOTE_TOTAL_MS, EMOTE_COOLDOWN_MS };
} else if (typeof module !== 'undefined') {
  module.exports = { Emote, EMOTE_ROWS, pickEmoteRow, emoteKeyForAction, frameAt, TRANSITION_ROW, EMOTE_TOTAL_MS, EMOTE_COOLDOWN_MS };
}
