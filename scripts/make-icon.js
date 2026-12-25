// 生成应用图标：从单张像素 PNG 产出多尺寸 ICO + 托盘 PNG
//   用法: node scripts/make-icon.js [源图路径]
//   默认源图: assets/icons/tray.png（即当前托盘图标本身）
//   产出: assets/icons/app.ico（16/32/48/64/128/256，DIB 编码）
//        assets/icons/tray.png（16×16 原样）
//        assets/icons/app-256.png / tray-32.png（预览与 2x 托盘用）
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// ---------- PNG 解码（8bit RGB/RGBA，非隔行） ----------
function decodePNG(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = 0, idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.slice(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9];
      if (data[12] !== 0) throw new Error('interlaced PNG unsupported');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8) throw new Error('bit depth ' + bitDepth + ' unsupported');
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!ch) throw new Error('color type ' + colorType + ' unsupported');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const out = Buffer.alloc(w * h * 4);
  const prev = Buffer.alloc(stride);
  let rp = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[rp++];
    const line = Buffer.from(raw.slice(rp, rp + stride));
    rp += stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? line[i - ch] : 0;
      const b = prev[i];
      const c = i >= ch ? prev[i - ch] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      }
      line[i] = v & 0xff;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      out[o] = line[x * ch];
      out[o + 1] = line[x * ch + 1];
      out[o + 2] = line[x * ch + 2];
      out[o + 3] = ch === 4 ? line[x * ch + 3] : 255;
    }
    line.copy(prev);
  }
  return { w, h, px: out };
}

// ---------- PNG 编码（RGBA8） ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePNG(w, h, px) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    px.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

// ---------- 最近邻整数放大 ----------
function upscale(src, factor) {
  const w = src.w * factor, h = src.h * factor;
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = (y / factor) | 0;
    for (let x = 0; x < w; x++) {
      const si = (sy * src.w + ((x / factor) | 0)) * 4;
      const di = (y * w + x) * 4;
      px[di] = src.px[si]; px[di + 1] = src.px[si + 1];
      px[di + 2] = src.px[si + 2]; px[di + 3] = src.px[si + 3];
    }
  }
  return { w, h, px };
}

// ---------- ICO 容器（DIB/BMP 编码） ----------
// 注意：PNG 压缩的图标资源在 rcedit 写入 exe 后，Windows 资源管理器会退回通用图标，
// 只有 256 档之外全用 DIB 才能正常显示，因此这里统一用 DIB。
function toDIB(img) {
  const { w, h, px } = img;
  const hdr = Buffer.alloc(40);
  hdr.writeUInt32LE(40, 0);
  hdr.writeInt32LE(w, 4);
  hdr.writeInt32LE(h * 2, 8);      // XOR + AND 两张图的高度
  hdr.writeUInt16LE(1, 12);
  hdr.writeUInt16LE(32, 14);
  hdr.writeUInt32LE(0, 16);
  hdr.writeUInt32LE(w * h * 4, 20);
  const xor = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = h - 1 - y;          // DIB 自下而上
    for (let x = 0; x < w; x++) {
      const si = (sy * w + x) * 4, di = (y * w + x) * 4;
      xor[di] = px[si + 2]; xor[di + 1] = px[si + 1]; xor[di + 2] = px[si]; xor[di + 3] = px[si + 3];
    }
  }
  const maskRow = Math.ceil(w / 32) * 4;
  const and = Buffer.alloc(maskRow * h);
  for (let y = 0; y < h; y++) {
    const sy = h - 1 - y;
    for (let x = 0; x < w; x++) {
      if (px[(sy * w + x) * 4 + 3] === 0) and[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([hdr, xor, and]);
}

function makeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(entries.length, 4);
  let offset = 6 + 16 * entries.length;
  const dirs = [];
  for (const { size, data } of entries) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e[2] = 0; e[3] = 0;
    e.writeUInt16LE(1, 4);           // planes
    e.writeUInt16LE(32, 6);          // bit count
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    dirs.push(e);
  }
  return Buffer.concat([header, ...dirs, ...entries.map(e => e.data)]);
}

// ---------- 主流程 ----------
const root = path.join(__dirname, '..');
const srcPath = process.argv[2] || path.join(__dirname, '..', 'assets', 'icons', 'tray.png');
const iconDir = path.join(root, 'assets', 'icons');
fs.mkdirSync(iconDir, { recursive: true });

const src = decodePNG(fs.readFileSync(srcPath));
console.log('source:', srcPath, src.w + 'x' + src.h);

// 托盘图标：原样 16×16（不缩放，保持像素锐利）
if (src.w !== 16 || src.h !== 16) throw new Error('源图需为 16×16 像素图标');
const trayOut = path.join(iconDir, 'tray.png');
if (path.resolve(srcPath) !== path.resolve(trayOut)) fs.copyFileSync(srcPath, trayOut);

// 应用图标：整数倍最近邻放大，档位全部是 16 的整数倍（非整数倍会被 Windows 拉伸）
const sizes = [16, 32, 48, 64, 128, 256];
const entries = sizes.map(size => {
  const factor = size / src.w;
  if (!Number.isInteger(factor)) throw new Error('非整数倍: ' + size);
  const big = upscale(src, factor);
  return { size, data: toDIB(big), png: encodePNG(big.w, big.h, big.px) };
});
fs.writeFileSync(path.join(iconDir, 'app.ico'), makeIco(entries));
fs.writeFileSync(path.join(iconDir, 'app-256.png'), entries.find(e => e.size === 256).png);
fs.writeFileSync(path.join(iconDir, 'tray-32.png'), entries.find(e => e.size === 32).png);

console.log('written:', ['tray.png', 'app-256.png', 'tray-32.png', 'app.ico'].join(', '));
console.log('ico entries:', entries.map(e => e.size + '(' + e.data.length + 'B)').join(' '));
