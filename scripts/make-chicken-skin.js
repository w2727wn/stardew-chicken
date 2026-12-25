// 切片小鸡精灵图：electron scripts/make-chicken-skin.js <src.png> <outDir> [profile]
// 源图 64x112，7 行 x 4 帧，每帧 16x16（四套素材规格一致）
//
// profile 决定行映射——不同素材的行语义并不完全相同：
//   brown（默认）：第1行 走路·朝左，第2行 走路·朝右，第5/6行 打盹，第7行 啄食
//   baby        ：第1行 正面、第2行 朝右走、第3行 背面、第4行 朝左走 → 走左取第4行
// 共同点：打盹在第 5/6 行（各 2 组 × 2 帧），啄食在第 7 行
//
// 已按用户要求废弃、任何 profile 都不使用：第3行（brown 前进啄食·朝右）、
// 第4行（brown 前进啄食·朝左 / 低头待机）、第6行前两帧（打盹C）
const { app, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

// 名称 -> { row, x, w }（像素单位；整行 4 帧宽 64，一组打盹 2 帧宽 32）
const PROFILES = {
  brown: {
    idle1:  { row: 0, x: 0,  w: 16 },
    idle2:  { row: 1, x: 0,  w: 16 },
    walkL:  { row: 0, x: 0,  w: 64 },
    walkR:  { row: 1, x: 0,  w: 64 },
    dozeA:  { row: 4, x: 0,  w: 32 },
    dozeB:  { row: 4, x: 32, w: 32 },
    dozeD:  { row: 5, x: 32, w: 32 },
    peck:   { row: 6, x: 0,  w: 64 }
  },
  baby: {
    idle1:  { row: 3, x: 0,  w: 16 },  // 宝宝版第 4 行 = 朝左站姿
    idle2:  { row: 1, x: 0,  w: 16 },  // 宝宝版第 2 行 = 朝右站姿
    walkL:  { row: 3, x: 0,  w: 64 },
    walkR:  { row: 1, x: 0,  w: 64 },
    dozeA:  { row: 4, x: 0,  w: 32 },
    dozeB:  { row: 4, x: 32, w: 32 },
    dozeD:  { row: 5, x: 32, w: 32 },
    peck:   { row: 6, x: 0,  w: 64 }
  }
};

// 非透明包围盒（宝宝版只占格子下半部，托盘图标按内容裁紧才看得清）
function alphaBBox(img) {
  const { width: w, height: h } = img.getSize();
  const bmp = img.toBitmap();
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (bmp[(y * w + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, width: w, height: h };
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

// 设置窗口的预览图：内容裁紧 + 整数倍最近邻放大 + 居中到 64x64（避免宝宝版显示过小）
function makePreview(img16) {
  const box = alphaBBox(img16);
  const src = img16.crop(box);
  const sw = src.getSize().width, sh = src.getSize().height;
  const sBmp = src.toBitmap();
  const k = Math.max(1, Math.floor(64 / Math.max(sw, sh)));
  const dw = sw * k, dh = sh * k;
  const offX = Math.floor((64 - dw) / 2), offY = Math.floor((64 - dh) / 2);
  const out = Buffer.alloc(64 * 64 * 4);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const si = ((Math.floor(y / k)) * sw + Math.floor(x / k)) * 4;
      const di = ((offY + y) * 64 + (offX + x)) * 4;
      out[di] = sBmp[si];         // B
      out[di + 1] = sBmp[si + 1]; // G
      out[di + 2] = sBmp[si + 2]; // R
      out[di + 3] = sBmp[si + 3]; // A
    }
  }
  return nativeImage.createFromBuffer(out, { width: 64, height: 64 });
}

app.whenReady().then(() => {
  const [,, srcPath, outDir, profileArg] = process.argv;
  const profileName = profileArg || 'brown';
  const slices = PROFILES[profileName];
  if (!slices) {
    console.error('unknown profile:', profileName, '| 可选:', Object.keys(PROFILES).join(', '));
    app.exit(1);
    return;
  }
  const src = nativeImage.createFromPath(srcPath);
  if (src.isEmpty()) { console.error('source image failed to load'); app.exit(1); return; }
  fs.mkdirSync(outDir, { recursive: true });
  console.log(`profile=${profileName}  src=${path.basename(srcPath)}`);
  for (const [name, s] of Object.entries(slices)) {
    const img = src.crop({ x: s.x, y: s.row * 16, width: s.w, height: 16 });
    fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG());
    console.log(' ', name, `<- row ${s.row} x${s.x}`, img.getSize().width + 'x' + img.getSize().height);
  }
  // 托盘图标：待机朝左帧，按内容包围盒裁紧后等比放大到 16px 内
  const idleImg = src.crop({ x: slices.idle1.x, y: slices.idle1.row * 16, width: 16, height: 16 });
  const box = alphaBBox(idleImg);
  let tray = idleImg.crop(box);
  const ts = tray.getSize();
  const k = 16 / Math.max(ts.width, ts.height);
  if (k > 1.05) tray = tray.resize({ width: Math.round(ts.width * k), height: Math.round(ts.height * k), quality: 'good' });
  fs.writeFileSync(path.join(outDir, 'tray.png'), tray.toPNG());
  console.log('  tray.png', tray.getSize().width + 'x' + tray.getSize().height, `(内容 ${box.width}x${box.height})`);
  fs.writeFileSync(path.join(outDir, 'preview.png'), makePreview(idleImg).toPNG());
  console.log('  preview.png 64x64 (设置窗口用)');
  console.log('chicken skin saved to', outDir);
  app.quit();
});
