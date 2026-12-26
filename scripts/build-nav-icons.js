// 生成设置页左侧导航图标：从 .aseprite 源文件按 16×16 格子切出 5 个图标
// 用法：node scripts/build-nav-icons.js [源文件路径]
// 默认读取 assets/settings/nav-icons.aseprite，输出 assets/settings/nav-*.png
//
// 源文件布局（64×64 画布，16×16 网格，读取顺序与左栏顺序一致）：
//   (0,0) 蘑菇 → 外观    (16,0) 蓝晶 → 好感    (32,0) 装置 → 行为
//   (48,0) 紫花 → 图鉴   (0,16) 紫果 → 关于
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CELL = 16;
const root = path.join(__dirname, '..');
const src = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'assets', 'settings', 'nav-icons.aseprite');
const outDir = path.join(root, 'assets', 'settings');
const targets = [
  { name: 'nav-appearance.png', page: 'appearance', label: '外观', cx: 0, cy: 0 },
  { name: 'nav-affinity.png', page: 'affinity', label: '好感', cx: 16, cy: 0 },
  { name: 'nav-behavior.png', page: 'behavior', label: '行为', cx: 32, cy: 0 },
  { name: 'nav-collection.png', page: 'collection', label: '图鉴', cx: 48, cy: 0 },
  { name: 'nav-about.png', page: 'about', label: '关于', cx: 0, cy: 16 }
];

// ---------- PNG 编码（RGBA8，无隔行） ----------
function crc32(buf) {
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    let c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([len, typed, crc]);
}
function encodePng(w, h, rgba) {
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // 滤波：None
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// ---------- 解析 .aseprite 并合成首帧 ----------
function decodeAseprite(file) {
  const d = fs.readFileSync(file);
  if (d.length < 128 || d.readUInt16LE(4) !== 0xa5e0) throw new Error('不是合法的 .aseprite 文件');
  const frames = d.readUInt16LE(6);
  const w = d.readUInt16LE(8);
  const h = d.readUInt16LE(10);
  const depth = d.readUInt16LE(12);
  if (depth !== 32) throw new Error(`仅支持 32 位 RGBA（当前 ${depth}）`);
  if (frames < 1) throw new Error('文件没有帧数据');

  const full = Buffer.alloc(w * h * 4);
  let off = 128;
  for (let f = 0; f < frames; f++) {
    if (off + 16 > d.length) throw new Error('帧数据被截断');
    const frameSize = d.readUInt32LE(off);
    const oldChunks = d.readUInt16LE(off + 6);
    const newChunks = d.readUInt32LE(off + 12);
    const count = newChunks || oldChunks;
    let c = off + 16;
    for (let i = 0; i < count; i++) {
      const chunkSize = d.readUInt32LE(c);
      const chunkType = d.readUInt16LE(c + 4);
      const data = d.subarray(c + 6, c + chunkSize);
      if (chunkType === 0x2005) { // Cel
        const x = data.readInt16LE(2);
        const y = data.readInt16LE(4);
        const opacity = data.readUInt8(6);
        const celType = data.readUInt16LE(7);
        const cw = data.readUInt16LE(16);
        const ch = data.readUInt16LE(18);
        if (celType !== 2) throw new Error('仅支持 zlib 压缩的普通 Cel 图层（当前类型 ' + celType + '）');
        const raw = zlib.inflateSync(data.subarray(20, 20 + cw * ch * 4));
        if (raw.length !== cw * ch * 4) throw new Error('Cel 像素数据长度不符');
        for (let yy = 0; yy < ch; yy++) {
          for (let xx = 0; xx < cw; xx++) {
            const dx = x + xx;
            const dy = y + yy;
            if (dx < 0 || dy < 0 || dx >= w || dy >= h) continue;
            const si = (yy * cw + xx) * 4;
            const di = (dy * w + dx) * 4;
            const a = raw[si + 3] * (opacity / 255);
            if (a <= 0) continue;
            const fa = a / 255;
            const da = full[di + 3] / 255;
            const outA = fa + da * (1 - fa);
            for (let k = 0; k < 3; k++) {
              full[di + k] = Math.round((raw[si + k] * fa + full[di + k] * da * (1 - fa)) / outA);
            }
            full[di + 3] = Math.round(outA * 255);
          }
        }
      }
      c += chunkSize;
    }
    off += frameSize;
  }
  return { w, h, rgba: full };
}

const { w, h, rgba } = decodeAseprite(src);
for (const t of targets) {
  if (t.cx + CELL > w || t.cy + CELL > h) throw new Error(`${t.label} 的格子超出画布`);
  const cell = Buffer.alloc(CELL * CELL * 4);
  let opaque = 0;
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      const si = ((t.cy + y) * w + t.cx + x) * 4;
      rgba.copy(cell, (y * CELL + x) * 4, si, si + 4);
      if (rgba[si + 3] > 0) opaque++;
    }
  }
  if (opaque === 0) throw new Error(`${t.label} 对应的格子是空的`);
  fs.writeFileSync(path.join(outDir, t.name), encodePng(CELL, CELL, cell));
  console.log(`${t.name}  <- (${t.cx},${t.cy})  ${t.label}  不透明像素 ${opaque}`);
}
console.log('完成：已生成', targets.length, '个导航图标（16×16）');
