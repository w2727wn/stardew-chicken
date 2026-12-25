// 采样 shot3.png 指定区域像素颜色：electron scripts/sample.js <in.png> <x> <y> <w> <h>
const { app, nativeImage } = require('electron');

app.whenReady().then(() => {
  const img = nativeImage.createFromPath(process.argv[2]);
  const x = Number(process.argv[3]), y = Number(process.argv[4]);
  const w = Number(process.argv[5]), h = Number(process.argv[6]);
  const buf = img.getBitmap(); // BGRA
  const size = img.getSize();
  console.log('image size:', size.width, size.height);
  const out = {};
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const i = (yy * size.width + xx) * 4;
      const key = `rgba(${buf[i+2]},${buf[i+1]},${buf[i]},${buf[i+3]})`;
      out[key] = (out[key] || 0) + 1;
    }
  }
  const sorted = Object.entries(out).sort((a, b) => b[1] - a[1]).slice(0, 8);
  for (const [k, n] of sorted) console.log(k, n);
  // 非透明像素包围盒
  let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
  for (let yy = 0; yy < size.height; yy++) {
    for (let xx = 0; xx < size.width; xx++) {
      const i = (yy * size.width + xx) * 4;
      if (buf[i + 3] > 0) {
        if (xx < minX) minX = xx; if (xx > maxX) maxX = xx;
        if (yy < minY) minY = yy; if (yy > maxY) maxY = yy;
      }
    }
  }
  console.log('opaque bbox:', { minX, minY, maxX, maxY });
  app.quit();
});
