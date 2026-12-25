// 裁剪截图指定区域并放大：electron scripts/crop.js <in.png> <out.png> [x y w h scale]
const { app, nativeImage } = require('electron');

app.whenReady().then(() => {
  const [,, inp, outp] = process.argv;
  const img = nativeImage.createFromPath(inp);
  const size = img.getSize();
  const args = process.argv.slice(3).filter((_, i) => i >= 1).map(Number);
  let x, y, w, h, factor;
  if (process.argv.length >= 9) {
    x = Number(process.argv[4]); y = Number(process.argv[5]);
    w = Number(process.argv[6]); h = Number(process.argv[7]);
    factor = Number(process.argv[8]) || 2;
  } else {
    w = Math.min(500, size.width); h = Math.min(360, size.height);
    x = size.width - w; y = size.height - h; factor = 2;
  }
  const crop = img.crop({ x, y, width: w, height: h });
  const resized = crop.resize({ width: w * factor, height: h * factor, quality: 'nearest' });
  require('fs').writeFileSync(outp, resized.toPNG());
  console.log('cropped', JSON.stringify({ x, y, w, h }), 'x' + factor);
  app.quit();
});
