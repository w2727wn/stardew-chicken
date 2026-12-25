// 抓取所有窗口缩略图：electron scripts/capture-windows.js <outdir>
const { app, desktopCapturer } = require('electron');
const fs = require('fs');
const path = require('path');

app.whenReady().then(async () => {
  const outdir = process.argv[3] || '.';
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 256, height: 256 },
    fetchWindowIcons: true
  });
  fs.mkdirSync(outdir, { recursive: true });
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    const png = s.thumbnail.toPNG();
    if (png.length > 2000) {
      fs.writeFileSync(path.join(outdir, `win-${i}.png`), png);
      console.log(i, JSON.stringify(s.name), png.length);
    } else {
      console.log(i, JSON.stringify(s.name), '(tiny:', png.length + ')');
    }
  }
  app.quit();
});
