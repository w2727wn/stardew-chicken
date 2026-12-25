// PNG 自验证：解析 IHDR/IDAT，inflate 后逐行统计非透明像素
const fs = require('fs');
const zlib = require('zlib');

function parse(file) {
  const buf = fs.readFileSync(file);
  let off = 8;
  let ihdr = null;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      ihdr = {
        w: data.readUInt32BE(0),
        h: data.readUInt32BE(4),
        depth: data[8],
        color: data[9],
        interlace: data[12]
      };
    }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  console.log(file.split(/[\\/]/).pop(), 'IHDR:', JSON.stringify(ihdr), 'IDAT chunks:', idat.length);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const { w, h } = ihdr;
  const stride = w * 4 + 1;
  console.log('raw bytes:', raw.length, 'expected:', stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * stride];
    let opaque = 0;
    for (let x = 0; x < w; x++) {
      const i = y * stride + 1 + x * 4;
      if (raw[i + 3] > 0) opaque++;
    }
    console.log(`row ${y}: filter=${filter} opaque=${opaque}`);
  }
}

parse(process.argv[2]);
