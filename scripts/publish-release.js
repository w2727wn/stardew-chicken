// 发布当前版本到 GitHub Releases
// 用法：GH_TOKEN=xxx node scripts/publish-release.js <文件...>
// 例：GH_TOKEN=xxx node scripts/publish-release.js dist/latest.yml dist/StardewChicken-Setup-1.0.1.exe ...
const fs = require('fs');
const path = require('path');

const TOKEN = process.env.GH_TOKEN;
if (!TOKEN) {
  console.error('缺少 GH_TOKEN 环境变量');
  process.exit(1);
}

const OWNER = 'w2727wn';
const REPO = 'stardew-chicken';
const pkg = require('../package.json');
const VERSION = pkg.version;
const TAG = 'v' + VERSION;
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.headers || {})
    }
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON */ }
  if (!res.ok) {
    const err = new Error(`${res.status} ${url} :: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

async function ensureRelease() {
  try {
    return await api(`${API}/releases/tags/${TAG}`);
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  const body = [
    `Stardew Chicken ${VERSION}`,
    '',
    '修复与改进',
    '- 检查更新/下载失败时改为显示简短可读的中文提示（如「更新服务器暂时不可用（502），请稍后重试」），不再显示原始 HTTP 报错与长链接',
    '- 设置页说明文字最多显示三行，避免异常文案撑破卡片或挤压按钮',
    '',
    '沿用功能（1.0.3）',
    '- 桌宠按需重绘：空闲时不再持续重绘画布与透明窗口，减少 GPU 占用',
    '- 走路位移节拍 40ms、穿透兜底轮询 500ms',
    '- 设置窗口先显示骨架再填充数据与贴合高度，缓存皮肤清单、记忆上次窗口高度',
    '',
    '功能与修复（1.0.2）',
    '- 走动时偶尔带小范围上下起伏；平滑连续缩放（0.1 倍步进）；「取消置顶」选项',
    '- 移除点击后的「+0.5 爱心」浮层；修复显示桌面桌宠消失、窗口销毁后错误弹窗、便携版更新报错',
    '',
    '在线更新',
    '- 启动后自动检查更新（GitHub Releases），设置页与托盘均可手动检查',
    '- 更新只覆盖程序文件，本地配置（好感、名字、皮肤、缩放、位置等）原样保留'
  ].join('\n');
  return api(`${API}/releases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag_name: TAG, name: VERSION, body, draft: false, prerelease: false })
  });
}

async function uploadAsset(release, filePath) {
  const name = path.basename(filePath);
  const existing = (release.assets || []).find((a) => a.name === name);
  if (existing) {
    console.log('[skip] 已存在', name);
    return existing;
  }
  const buf = fs.readFileSync(filePath);
  const url = `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(buf.length)
        },
        body: buf
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
      const asset = await res.json();
      console.log('[ok] 上传', name, asset.browser_download_url);
      return asset;
    } catch (e) {
      console.error(`[retry ${attempt}/3] ${name}: ${e.message}`);
      if (attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

(async () => {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('没有要上传的文件');
    process.exit(1);
  }
  const release = await ensureRelease();
  console.log('release:', release.html_url, 'id:', release.id);
  for (const f of files) {
    const abs = path.resolve(f);
    if (!fs.existsSync(abs)) { console.error('文件不存在:', abs); process.exit(1); }
    await uploadAsset(release, abs);
  }
  console.log('完成');
})().catch((e) => {
  console.error('发布失败:', e.message);
  process.exit(1);
});
