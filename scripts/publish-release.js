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
    '更新源迁移到阿里云 OSS',
    '- 在线更新源从 GitHub Releases 切换为阿里云 OSS 国内节点（上海，公开读）：检查更新只需请求一次 latest.yml，下载走国内链路，解决原先检查久、下载只有几 KB/s 的问题',
    '- 1.0.6 及更早版本首次升级仍从 GitHub 获取本版本（1.0.7 同步发布到 GitHub Release 作为桥接）；升级到 1.0.7 后自动改用阿里云 OSS',
    '- 更新流程不变：启动 5 秒后自动检查、每 4 小时一次，只下载不自动重启，仍保留 sha512 完整性校验',
    '',
    '沿用 1.0.6 改动',
    '- 图鉴页底部新增说明文字「垃圾桶每日只会刷新一次喔。」',
    '- 设置左栏五个导航按钮整体略靠下、按钮间距由 4px 加大到 12px，排列更舒展',
    '- 右上角关闭按钮重绘为清晰的矢量 X（对称、圆头线条），解决像素图标缩放发虚与右下角缺口；保留原有底色与悬停/按下换色效果',
    '',
    '图鉴与垃圾桶（1.0.5）',
    '- 设置页新增「图鉴」：物品底图按 16×16 网格扫描、跳过空白格共 628 件，紧凑排列（每行 8 个、32px），页面内滚动；未获得为灰暗剪影，已获得恢复原色并加深灰色背景块',
    '- 左栏底部新增每日垃圾桶：每天（本地零点）可点一次，从全部物品中等概率随机抽取一件；已获得的物品仍可重复抽到，抽中后实时更新图鉴与收集进度',
    '- 抽中后在设置窗口顶部弹出奖励浮窗，显示物品图标与「新收录 / 重复获得」，5 秒自动收起或点 × 关闭；跨零点自动恢复可领取状态',
    '- 左栏五个导航图标重新设计（外观/好感/行为/图鉴/关于），取自 Aseprite 图标源文件，按 2 倍显示；垃圾桶按钮水平居中靠下，与左栏两侧及底部等距',
    '',
    '数据兼容',
    '- 配置新增 collection（已获得物品 ID）与 collectionDate（上次领取日期）；旧配置自动补齐默认值，不影响现有设置',
    '',
    '沿用功能（1.0.4）',
    '- 检查更新/下载失败时显示简短可读的中文提示；设置页说明文字最多显示三行',
    '',
    '性能优化（1.0.3）',
    '- 桌宠按需重绘、绘制去重、走路节拍 40ms、穿透兜底轮询 500ms；设置窗口先显示骨架再贴合高度',
    '',
    '功能与修复（1.0.2）',
    '- 走动偶尔小范围上下起伏；平滑连续缩放（0.1 倍步进）；「取消置顶」选项',
    '- 移除点击后的「+0.5 爱心」浮层；修复显示桌面桌宠消失、窗口销毁后错误弹窗、便携版更新报错',
    '',
    '在线更新',
    '- 启动后自动检查更新（GitHub Releases），设置页与托盘均可手动检查',
    '- 更新只覆盖程序文件，本地配置（好感、名字、皮肤、缩放、位置、图鉴等）原样保留'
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
