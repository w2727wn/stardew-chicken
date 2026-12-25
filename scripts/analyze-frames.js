// 逐帧像素分析：裁剪每帧，输出包围盒、不透明像素数、与前一帧的差异
const { app, nativeImage } = require('electron');

app.whenReady().then(() => {
  const src = nativeImage.createFromPath(process.argv[2]);
  const bmp = src.toBitmap(); // BGRA
  const W = src.getSize().width;
  const idx = (x, y) => (y * W + x) * 4;

  function frameInfo(row, f) {
    const ox = f * 16, oy = row * 16;
    let minX = 99, maxX = -1, minY = 99, maxY = -1, count = 0;
    const px = [];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const a = bmp[idx(ox + x, oy + y) + 3];
        px.push(a > 0 ? 1 : 0);
        if (a > 0) {
          count++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    // 底部两行（脚部）的水平分布
    let foot = '';
    for (let x = 0; x < 16; x++) {
      let on = false;
      for (let y = 13; y <= 15; y++) if (bmp[idx(ox + x, oy + y) + 3] > 0) on = true;
      foot += on ? '#' : '.';
    }
    // 顶部三行（头冠/头顶高度）最左侧不透明x
    let headTop = -1;
    for (let y = 0; y < 16 && headTop < 0; y++) {
      for (let x = 0; x < 16; x++) if (bmp[idx(ox + x, oy + y) + 3] > 0) { headTop = y; break; }
    }
    return { minX, maxX, minY, maxY, count, px, foot, headTop };
  }

  for (let row = 0; row < 7; row++) {
    const frames = [0, 1, 2, 3].map((f) => frameInfo(row, f));
    console.log(`\n=== row ${row} (第${row + 1}行) ===`);
    frames.forEach((fi, i) => {
      const diff = i === 0 ? '-' : frames[i - 1].px.reduce((s, v, k) => s + (v !== fi.px[k] ? 1 : 0), 0);
      console.log(
        `  f${i}: bbox x[${fi.minX}-${fi.maxX}] y[${fi.minY}-${fi.maxY}] 像素=${fi.count} 顶=${fi.headTop} 脚=${fi.foot} 与前一帧差异px=${diff}`
      );
    });
  }
  app.quit();
});
