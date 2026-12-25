// 连续截屏并在每张中扫描红色鸡冠像素，输出小鸡 x 位置：electron scripts/track.js <次数> <间隔ms>
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

function captureScreen() {
  return new Promise((resolve) => {
    const { desktopCapturer } = require('electron');
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1920, height: 1080 } })
      .then((sources) => resolve(sources[0].thumbnail));
  });
}

// 只扫任务栏条带（y 870~1025）内的红色鸡冠像素，且要求相邻聚集 >=4 像素
function findChicken(img) {
  const size = img.getSize();
  const buf = img.toBitmap(); // BGRA
  const y0 = Math.max(0, 870), y1 = Math.min(size.height, 1025);
  let minX = -1, maxX = -1;
  const rows = {};
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      const b = buf[i], g = buf[i + 1], r = buf[i + 2], a = buf[i + 3];
      if (a > 200 && r > 150 && g < 90 && b < 90) {
        if (minX < 0 || x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  return { minX, maxX, w: size.width, h: size.height };
}

app.whenReady().then(async () => {
  const [,, countArg, gapArg] = process.argv;
  const count = parseInt(countArg || '10', 10);
  const gap = parseInt(gapArg || '2000', 10);
  for (let i = 0; i < count; i++) {
    const img = await captureScreen();
    const c = findChicken(img);
    const t = Math.round(i * gap / 1000);
    if (c.minX < 0) console.log(`t+${t}s: chicken NOT found (thumb ${c.w}x${c.h})`);
    else console.log(`t+${t}s: chicken x=[${c.minX}..${c.maxX}] (thumb ${c.w}x${c.h})`);
    await new Promise((r) => setTimeout(r, gap));
  }
  app.quit();
});
