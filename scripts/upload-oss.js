// 上传更新文件到阿里云 OSS（内网/公网均可，本脚本直连公网端点）
// 用法：node scripts/upload-oss.js dist/latest.yml dist/StardewChicken-Setup-1.0.7.exe dist/StardewChicken-Setup-1.0.7.exe.blockmap [dist/StardewChicken-Portable-1.0.7.exe]
// 顺序会自动调整：安装包/blockmap/便携版 先传，latest.yml 最后传（避免客户端读到新清单时文件还没到位）。
//
// 凭据读取顺序：
//   1. 环境变量 OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET
//      （也兼容 ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET）
//   2. 项目根目录或用户目录下的 .oss-credentials.json：
//      { "accessKeyId": "...", "accessKeySecret": "..." }
// 建议使用只对 stardew-chicken-update 桶有读写权限的 RAM 子账号，不要用主账号 AK。
//
// 对象权限：上传时给每个对象设置 x-oss-object-acl: public-read（公共读），
// 需要 Bucket 未开启「阻止公共访问」；上传后脚本会用匿名 HEAD 校验可访问性。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BUCKET = process.env.OSS_BUCKET || 'stardew-chicken-update';
const ENDPOINT = process.env.OSS_ENDPOINT || 'oss-cn-shanghai';
const HOST = `${BUCKET}.${ENDPOINT}.aliyuncs.com`;
const PREFIX = (process.env.OSS_PREFIX == null ? 'stardew' : process.env.OSS_PREFIX).replace(/^\/+|\/+$/g, '');
const PUBLIC_BASE = `https://${HOST}`;

function loadCreds() {
  let id = process.env.OSS_ACCESS_KEY_ID || process.env.ALIBABA_CLOUD_ACCESS_KEY_ID || '';
  let secret = process.env.OSS_ACCESS_KEY_SECRET || process.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET || '';
  if (!id || !secret) {
    const homes = [path.join(__dirname, '..'), process.env.USERPROFILE || process.env.HOME || ''];
    for (const dir of homes) {
      const f = path.join(dir, '.oss-credentials.json');
      if (!dir || !fs.existsSync(f)) continue;
      try {
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        id = id || j.accessKeyId || j.AccessKeyID || '';
        secret = secret || j.accessKeySecret || j.AccessKeySecret || '';
      } catch (e) {
        console.error(`[warn] 读取 ${f} 失败：${e.message}`);
      }
    }
  }
  if (!id || !secret) {
    console.error('缺少 OSS 凭据。请设置环境变量 OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET，');
    console.error('或在项目根目录放置 .oss-credentials.json（已加入 .gitignore）：');
    console.error('  { "accessKeyId": "...", "accessKeySecret": "..." }');
    process.exit(1);
  }
  return { id, secret };
}

function encodeKey(key) {
  return key.split('/').map(encodeURIComponent).join('/');
}

function contentTypeOf(name) {
  if (/\.(ya?ml|json|txt)$/i.test(name)) return 'text/plain; charset=utf-8';
  if (/\.html?$/i.test(name)) return 'text/html; charset=utf-8';
  return 'application/octet-stream';
}

// OSS V1 签名（PUT Object）
function buildAuth({ key, contentType, contentMd5, date, acl, id, secret }) {
  const ossHeaders = `x-oss-object-acl:${acl}\n`;
  const resource = `/${BUCKET}/${key}`;
  const stringToSign = `PUT\n${contentMd5}\n${contentType}\n${date}\n${ossHeaders}${resource}`;
  const sig = crypto.createHmac('sha1', secret).update(stringToSign).digest('base64');
  return `OSS ${id}:${sig}`;
}

async function putObject({ id, secret }, key, buf, contentType) {
  const url = `${PUBLIC_BASE}/${encodeKey(key)}`;
  const contentMd5 = crypto.createHash('md5').update(buf).digest('base64');
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const date = new Date().toUTCString();
    const acl = 'public-read';
    const auth = buildAuth({ key, contentType, contentMd5, date, acl, id, secret });
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          Date: date,
          'Content-Type': contentType,
          'Content-MD5': contentMd5,
          'x-oss-object-acl': acl,
          Authorization: auth
        },
        body: buf,
        signal: AbortSignal.timeout(300000)
      });
      if (!res.ok) {
        const text = await res.text();
        const e = new Error(`${res.status} ${text.slice(0, 300)}`);
        e.status = res.status;
        throw e;
      }
      return;
    } catch (e) {
      lastErr = e;
      if (e.status && e.status >= 400 && e.status < 500) break; // 4xx 不重试
      console.error(`  [retry ${attempt}/3] ${path.basename(key)}: ${e.message}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw lastErr;
}

async function verifyPublic(key, expectSize) {
  const url = `${PUBLIC_BASE}/${encodeKey(key)}`;
  const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000) });
  if (res.status !== 200) {
    let body = '';
    try { body = (await (await fetch(url, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(15000) })).text()).slice(0, 200); } catch { /* ignore */ }
    throw new Error(`匿名访问校验失败（HTTP ${res.status}）：${url}\n${body}\n请确认 Bucket 未开启「阻止公共访问」，且当前 RAM 账号有 oss:PutObject/oss:PutObjectAcl 权限。`);
  }
  const len = Number(res.headers.get('content-length') || 0);
  if (expectSize != null && len && len !== expectSize) {
    throw new Error(`匿名访问大小不一致：期望 ${expectSize}，实际 ${len}（${url}）`);
  }
  return url;
}

(async () => {
  const inputs = process.argv.slice(2);
  if (!inputs.length) {
    console.error('用法：node scripts/upload-oss.js <文件...>');
    process.exit(1);
  }
  const creds = loadCreds();
  const files = inputs
    .map((f) => ({ abs: path.resolve(f), name: path.basename(f) }))
    .sort((a, b) => (a.name === 'latest.yml' ? 1 : 0) - (b.name === 'latest.yml' ? 1 : 0));
  for (const it of files) {
    if (!fs.existsSync(it.abs)) {
      console.error('文件不存在:', it.abs);
      process.exit(1);
    }
  }
  console.log(`Bucket: ${HOST}  前缀: ${PREFIX || '(根目录)'}  文件: ${files.length}`);
  for (const it of files) {
    const key = PREFIX ? `${PREFIX}/${it.name}` : it.name;
    const buf = fs.readFileSync(it.abs);
    const type = contentTypeOf(it.name);
    process.stdout.write(`上传 ${key} (${buf.length} 字节)... `);
    await putObject(creds, key, buf, type);
    const pub = await verifyPublic(key, buf.length);
    console.log('OK ->', pub);
  }
  console.log('完成：全部上传并匿名可读（latest.yml 最后上传）。');
})().catch((e) => {
  console.error('上传失败:', e.message);
  process.exit(1);
});
