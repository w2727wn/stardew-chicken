// 截屏验证脚本：electron capture.js <output.png>
const { app, desktopCapturer, screen } = require('electron');

app.whenReady().then(async () => {
  await new Promise((r) => setTimeout(r, 2000));
  const primary = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: primary.size.width, height: primary.size.height }
  });
  const fs = require('fs');
  const out = process.argv[2] || 'shot.png';
  fs.writeFileSync(out, sources[0].thumbnail.toPNG());
  console.log('saved:', out, sources.length, 'sources');
  app.quit();
});
