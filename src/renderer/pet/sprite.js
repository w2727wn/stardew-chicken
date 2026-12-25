// 精灵加载与帧动画：16x16 帧，横排 sheet，支持小数倍连续缩放（最近邻保持像素风）
// 全部动作统一 2 帧/秒（用户要求）；事件动作按时长循环后回 idle
// 方向性动作：素材自带朝左/朝右帧（walkL/walkR），无需镜像翻转
// （源图第 3、4 行的走路/觅食帧已删除；第 6 行前两帧 dozeC 也已删除）
// 待机：2 种单帧姿势（idle1 朝左站 / idle2 朝右站），由渲染端状态机轮换
// 打盹：3 组变体（dozeA/dozeB/dozeD，每组 2 帧），一次打盹随机播一组
const ACTIONS_DEFAULT = ['idle', 'idle1', 'idle2', 'walkL', 'walkR', 'peck', 'dozeA', 'dozeB', 'dozeD'];
const FPS = {
  idle: 2, idle1: 2, idle2: 2, walkL: 2, walkR: 2, peck: 2,
  dozeA: 0.5, dozeB: 0.5, dozeD: 0.5  // 打盹：每 2 秒一帧（用户要求）
};
// 逻辑动作 → 按 dir(-1 左 / 1 右) 选实际 sheet；未命中按回退链
const DIR_ACTIONS = {
  walk: { left: 'walkL', right: 'walkR', fallback: 'idle1' }
};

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

class Sprite {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.ctx.imageSmoothingEnabled = false;
    // 采样画布：16x16，用于 alpha 命中检测
    this.sample = document.createElement('canvas');
    this.sample.width = 16;
    this.sample.height = 16;
    this.sampleCtx = this.sample.getContext('2d', { willReadFrequently: true });
    this.sheets = {};
    this.baseIdle = 'idle';   // 基础待机动作（loadSkin 时按皮肤实际内容确定）
    this.loaded = new Set();  // 皮肤实际提供的动作（缺帧的不算，供待机状态机筛选）
    this.action = 'idle';
    this.frame = 0;
    this.lastFrameTime = 0;
    this.once = false;
    this.loopsLeft = 1;
    this.doneReported = false;
    this.scale = 4;
    this.ready = false;
    this.skinRev = 0;   // 皮肤版本：参与绘制签名，换肤后强制重绘
    this.lastSig = '';  // 上一次实际绘制的状态签名（用于跳过无变化的重绘）
  }

  // skinDir: 皮肤目录绝对路径
  async loadSkin(skinDir, scale) {
    this.scale = scale;
    const urls = ACTIONS_DEFAULT.map((a) => fileUrl(skinDir + '/' + a + '.png'));
    const results = await Promise.allSettled(urls.map(loadImage));
    this.sheets = {};
    ACTIONS_DEFAULT.forEach((a, i) => {
      if (results[i].status === 'fulfilled') {
        this.sheets[a] = results[i].value;
        this.loaded.add(a);
      }
    });
    // 基础待机：新皮肤用 idle1，旧皮肤（如占位猫）回退 idle
    this.baseIdle = this.sheets.idle1 ? 'idle1' : (this.sheets.idle ? 'idle' : ACTIONS_DEFAULT[0]);
    // 缺帧回退到基础待机
    const idleImg = this.sheets[this.baseIdle];
    for (const a of ACTIONS_DEFAULT) {
      if (!this.sheets[a]) this.sheets[a] = idleImg;
    }
    this.ready = !!idleImg;
    this.skinRev++;
    this.lastSig = '';
    this.setAction(this.baseIdle);
    this.draw();
  }

  // once: 播完自动结束；loops: once 时循环次数（默认 1）
  // name 可为方向性逻辑动作（walk）+ dir(-1 左 / 1 右)，自动选对应朝向的 sheet
  setAction(name, opts = {}) {
    const once = !!opts.once;
    const loops = Math.max(1, opts.loops || 1);
    const dir = opts.dir || -1;
    if (DIR_ACTIONS[name]) {
      const d = DIR_ACTIONS[name];
      name = dir >= 0 ? d.right : d.left;
      if (!this.loaded.has(name)) name = this.loaded.has(d.fallback) ? d.fallback : this.baseIdle;
    }
    if (!this.loaded.has(name) && !this.sheets[name]) name = this.baseIdle;
    this.action = name;
    this.frame = 0;
    this.once = once;
    this.loopsLeft = loops;
    this.lastFrameTime = 0;
    this.doneReported = false;
  }

  frameCount(name) {
    const sheet = this.sheets[name] || this.sheets.idle;
    return sheet ? Math.max(1, Math.floor(sheet.width / 16)) : 1;
  }

  currentSheet() {
    return this.sheets[this.action] || this.sheets.idle;
  }

  // 帧推进；once 动作播完所有循环后返回 true（由调用方切回 idle）
  tick(ts) {
    if (!this.ready) return false;
    // 新动作的第一帧先完整展示一个间隔，再切到下一帧
    if (!this.lastFrameTime) this.lastFrameTime = ts;
    const fps = FPS[this.action] || 2;
    const interval = 1000 / fps;
    if (ts - this.lastFrameTime >= interval) {
      this.lastFrameTime = ts;
      this.frame++;
      const nFrames = this.frameCount(this.action);
      if (this.frame >= nFrames) {
        this.frame = 0;
        if (this.once) {
          this.loopsLeft--;
          if (this.loopsLeft <= 0 && !this.doneReported) {
            this.doneReported = true;
            return true;
          }
        }
      }
    }
    return false;
  }

  // 只改缩放不重载图片（设置页拖动滑杆时高频调用）
  setScale(scale) {
    this.scale = scale;
    this.draw();
  }

  draw() {
    if (!this.ready) return;
    const sheet = this.currentSheet();
    // 动作/帧/缩放/皮肤都没变时不重画，避免每帧产生无意义的合成
    const sig = this.skinRev + '|' + this.action + '|' + this.frame + '|' + this.canvas.width + 'x' + this.canvas.height;
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    // 画布宽高由主进程按 round(16 * scale) 设定，直接铺满保证与窗口严丝合缝
    this.ctx.drawImage(sheet, this.frame * 16, 0, 16, 16, 0, 0, this.canvas.width, this.canvas.height);
    // 更新采样帧
    this.sampleCtx.clearRect(0, 0, 16, 16);
    this.sampleCtx.drawImage(sheet, this.frame * 16, 0, 16, 16, 0, 0, 16, 16);
  }

  // 当前帧内容在 16x16 格内的顶部行号（气泡紧贴头顶用；素材格上部常有空白行）
  contentTop() {
    if (!this.ready) return 0;
    try {
      const d = this.sampleCtx.getImageData(0, 0, 16, 16).data;
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          if (d[(y * 16 + x) * 4 + 3] > 8) return y;
        }
      }
    } catch {
      return 0;
    }
    return 0;
  }

  // cssX/cssY：相对 canvas 左上角的 CSS 像素坐标
  hitTest(cssX, cssY) {
    if (!this.ready) return false;
    const w = this.canvas.width || (16 * this.scale);
    // 按画布实际像素反算 16x16 格坐标（支持小数倍缩放）
    const sx = Math.floor((cssX * 16) / w);
    const sy = Math.floor((cssY * 16) / w);
    if (sx < 0 || sy < 0 || sx > 15 || sy > 15) return false;
    try {
      const d = this.sampleCtx.getImageData(sx, sy, 1, 1).data;
      return d[3] > 0;
    } catch {
      return true; // 读取失败时保守放行
    }
  }
}

// 渲染端以普通 <script> 加载（无 module），优先挂 window；Node 环境下走 exports
if (typeof window !== 'undefined') {
  window.__petSprite = { Sprite, ACTIONS_DEFAULT, FPS };
} else if (typeof module !== 'undefined') {
  module.exports = { Sprite, ACTIONS_DEFAULT, FPS };
}
