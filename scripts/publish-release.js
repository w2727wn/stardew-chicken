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
    '性能优化',
    '- 桌宠渲染改为按需重绘：空闲时不再持续重绘画布与透明窗口，仅在换帧/气泡播放/缩放时更新',
    '- 气泡空闲时不再每帧清屏，精灵与气泡绘制增加状态去重',
    '- 走路位移节拍由 30ms 调整为 40ms，速度保持不变，减少窗口重合成次数',
    '- 穿透兜底轮询由 250ms 放宽至 500ms',
    '- 设置窗口改为先显示骨架再填充数据与贴合高度，并缓存皮肤清单、记忆上次窗口高度，减少右键唤起等待',
    '',
    '沿用功能（1.0.2）',
    '- 走动时偶尔带小范围上下起伏（未固定且未任务栏吸附时生效）',
    '- 缩放改为平滑连续调节（0.1 倍步进，以脚底中心为锚点）',
    '- 行为设置新增「取消置顶」：只在桌面上层，可被任意窗口遮挡',
    '- 移除点击后的「+0.5 爱心」浮层，仅保留气泡与好感结算',
    '- 修复便携版检查更新报错、窗口销毁后错误弹窗、取消置顶下显示桌面桌宠消失',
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
