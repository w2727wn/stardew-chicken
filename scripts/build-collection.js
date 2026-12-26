// 生成图鉴物品清单：扫描 16×16 网格，跳过全透明空白格
// 用法：node scripts/build-collection.js [源图路径]
// 默认读取 assets/collection/items.png，输出 assets/collection/items.json
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CELL = 16;
const root = path.join(__dirname, '..');
const src = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'assets', 'collection', 'items.png');
const out = path.join(root, 'assets', 'collection', 'items.json');

function decodePng(buf) {
  const sig = buf.slice(0, 8).toString('hex');
  if (sig !== '89504e470d0a1a0a') throw new Error('不是 PNG 文件');
  let w = 0;
  let h = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  let off = 8;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.slice(off + 4, off + 8).toString('ascii');
    const data = buf.slice(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error(`仅支持 8 位 RGBA 非隔行 PNG（当前 bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}）`);
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = w * bpp;
  const pixels = Buffer.alloc(w * h * bpp);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const dst = y * stride;
    const prev = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? pixels[dst + x - bpp] : 0;
      const b = y > 0 ? pixels[prev + x] : 0;
      const c = (x >= bpp && y > 0) ? pixels[prev + x - bpp] : 0;
      let v = row[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      } else if (filter !== 0) {
        throw new Error('未知 PNG 滤波类型 ' + filter);
      }
      pixels[dst + x] = v & 0xff;
    }
  }
  return { width: w, height: h, pixels };
}

const { width, height, pixels } = decodePng(fs.readFileSync(src));
const cols = Math.floor(width / CELL);
const rows = Math.floor(height / CELL);
const items = [];
for (let r = 0; r < rows; r++) {
  for (let c = 0; c < cols; c++) {
    let opaque = 0;
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        const px = ((r * CELL + y) * width + (c * CELL + x)) * 4;
        if (pixels[px + 3] > 0) opaque++;
      }
    }
    if (opaque > 0) {
      // id 用原图格子编号（r*cols+c），已收集记录不受空白格过滤影响
      items.push({ id: r * cols + c, c, r });
    }
  }
}
const manifest = {
  image: 'items.png',
  cell: CELL,
  cols,
  rows,
  width,
  height,
  total: items.length,
  items
};
fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`[collection] ${width}x${height} 网格 ${cols}x${rows}，有效物品 ${items.length} 个 -> ${path.relative(root, out)}`);
