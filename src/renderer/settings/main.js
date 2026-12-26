// 设置窗口：读取配置渲染界面，改动即时生效
const $ = (id) => document.getElementById(id);

// 像素字体只有「字号 × 显示缩放」正好是设计尺寸(12px)的整数倍时才不发虚。
// 150% 缩放下 12px 会落到 18 设备像素（1.5 倍），改用 16px（24 设备像素，2 倍）反而清晰。
(function fitPixelFont() {
  const dpr = window.devicePixelRatio || 1;
  let fs = 12;
  for (const k of [1, 2, 3]) {
    const s = (12 * k) / dpr;
    if (s >= 11 && s <= 17) { fs = s; break; }
  }
  document.documentElement.style.setProperty('--fs', fs + 'px');
})();

let skins = [];
let currentSkinId = null;
let petName = '坤';            // 小鸡的名字（主进程里限制 8 个字，空则回落「坤」）
const PET_NAME_DEFAULT = '坤';
const SCALE_MIN = 1;
const SCALE_MAX = 8;

function fileUrl(p) {
  return 'file:///' + p.replace(/\\/g, '/').replace(/^\//, '');
}

// ---------- 好感爱心 ----------
let lastAffinityDesc = '';   // 好感状态文案（含小鸡名字，改名时要跟着替换）

function fmtAffinity(v) {
  const n = Number(v) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

// a.value 是 0~5、0.5 一档；每颗心按 整颗 / 半颗 / 空心 三张整图切换，
// 不做宽度裁切，切口永远落在整数像素列上（见 style.css .heart）
function renderAffinity(a) {
  if (!a) return;
  const wrap = $('affinity-stars');
  wrap.innerHTML = '';
  for (let i = 0; i < a.max; i++) {
    const ratio = Math.max(0, Math.min(1, a.value - i));
    const heart = document.createElement('span');
    heart.className = 'heart' + (ratio >= 1 ? ' is-full' : ratio >= 0.5 ? ' is-half' : '');
    wrap.appendChild(heart);
  }
  $('affinity-value').textContent = fmtAffinity(a.value) + ' / ' + a.max;
  lastAffinityDesc = a.desc || '';
  $('affinity-desc').textContent = lastAffinityDesc;
}

// ---------- 图鉴与每日垃圾桶 ----------
let collectionState = null;
const collectionEls = new Map(); // 物品 id -> 网格格子元素
let rewardTimer = 0;
let collectionDayTimer = 0;

function itemBgPos(item) {
  return `${-item.c * 32}px ${-item.r * 32}px`;
}

// 渲染/更新图鉴：首次构建 708 个格子，之后只切换已获得状态
function renderCollection(state) {
  if (!state) return;
  collectionState = state;
  const grid = $('collection-grid');
  const items = state.items || [];
  if (!collectionEls.size) {
    const frag = document.createDocumentFragment();
    for (const it of items) {
      const el = document.createElement('div');
      el.className = 'collection-item';
      el.style.backgroundPosition = itemBgPos(it);
      el.dataset.id = String(it.id);
      collectionEls.set(it.id, el);
      frag.appendChild(el);
    }
    grid.appendChild(frag);
  }
  const owned = new Set(state.owned || []);
  for (const [id, el] of collectionEls) el.classList.toggle('is-owned', owned.has(id));
  $('collection-progress').textContent = `已收集 ${owned.size} / ${state.total}`;
  updateTrashButton(!!state.canDraw);
}

function updateTrashButton(canDraw) {
  const btn = $('trash-btn');
  if (!btn) return;
  btn.disabled = !canDraw;
  btn.title = canDraw ? '每日礼物：点击随机获得一件物品' : '今天已经领过了，明天再来';
}

function hideReward() {
  clearTimeout(rewardTimer);
  rewardTimer = 0;
  const card = $('reward-card');
  if (!card) return;
  card.hidden = true;
  card.classList.remove('is-show');
}

// 窗口顶部悬浮卡片：显示抽到的物品与「新收录 / 重复获得」，5 秒后自动收起
function showReward(item, isNew) {
  const card = $('reward-card');
  if (!card || !item) return;
  $('reward-icon').style.backgroundPosition = itemBgPos(item);
  $('reward-text').textContent = isNew ? '新收录' : '重复获得';
  card.classList.toggle('is-new', !!isNew);
  card.hidden = false;
  card.classList.remove('is-show');
  void card.offsetWidth;
  card.classList.add('is-show');
  clearTimeout(rewardTimer);
  rewardTimer = setTimeout(hideReward, 5000);
}

// 设置窗口开着跨过零点时，自动刷新垃圾桶的可领取状态
function scheduleCollectionDayRefresh() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2);
  clearTimeout(collectionDayTimer);
  collectionDayTimer = setTimeout(async () => {
    try {
      const state = await window.settingsAPI.collectionGet();
      if (state) renderCollection(state);
    } catch { /* 忽略，下一次打开设置会重新读取 */ }
    scheduleCollectionDayRefresh();
  }, Math.max(1000, next.getTime() - now.getTime()));
}

async function setupCollection() {
  try {
    const state = await window.settingsAPI.collectionGet();
    if (state) renderCollection(state);
  } catch { /* 图鉴读取失败不影响其它设置 */ }
  scheduleCollectionDayRefresh();

  $('trash-btn').addEventListener('click', async () => {
    const btn = $('trash-btn');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const res = await window.settingsAPI.collectionDraw();
      if (res) {
        renderCollection(res);
        if (res.ok && res.item) showReward(res.item, res.isNew);
      } else {
        updateTrashButton(!!(collectionState && collectionState.canDraw));
      }
    } catch {
      updateTrashButton(!!(collectionState && collectionState.canDraw));
    }
  });
  $('reward-close').addEventListener('click', hideReward);
}

// ---------- 在线更新 ----------
let updateState = null;

function renderUpdate(s) {
  if (!s) return;
  const prevStatus = updateState && updateState.status;
  updateState = s;
  const btn = $('check-update');
  $('update-desc').textContent = s.detail || '启动时自动检查，也可以手动检查。';
  if (s.status === 'downloaded') {
    btn.textContent = '立即重启更新';
    btn.disabled = false;
  } else if (s.status === 'checking') {
    btn.textContent = '检查中…';
    btn.disabled = true;
  } else if (s.status === 'downloading' || s.status === 'available') {
    btn.textContent = '下载中…';
    btn.disabled = true;
  } else if (s.status === 'dev' || s.status === 'unsupported') {
    btn.textContent = '检查更新';
    btn.disabled = true;
  } else {
    btn.textContent = '检查更新';
    btn.disabled = false;
  }
  // 状态切换时文案可能换行，重新贴合高度（下载进度的百分比变化不重算）
  if (prevStatus !== s.status) fitSoon();
}

function fmtScale(v) {
  return Number(v).toFixed(1) + 'x';
}

function renderScale(v) {
  const s = Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round(Number(v) * 10) / 10));
  $('scale').value = s;
  $('scale-label').textContent = fmtScale(s);
  // 滑杆已填充部分的比例（直角样式用渐变模拟 Win10 的蓝色填充）
  const ratio = ((s - SCALE_MIN) / (SCALE_MAX - SCALE_MIN)) * 100;
  $('scale').style.setProperty('--fill', ratio + '%');
}

// 皮肤显示名：清单里给了 nameTemplate 就用它拼（棕棕{name} / 棕{name}宝），否则用原名
function skinLabel(k) {
  const tpl = k.nameTemplate || '';
  return tpl ? tpl.replace(/\{name\}/g, petName) : k.name;
}

// 页面文案里的 {name} 占位（好感小标题、缩放说明、行为说明、关于页……）
function applyNameTexts() {
  document.querySelectorAll('[data-tpl]').forEach((el) => {
    el.textContent = el.dataset.tpl.replace(/\{name\}/g, petName);
  });
}

// 改名的统一收口：页面文案 + 皮肤名 + 好感状态行（主进程生成的文案里也带名字）
function applyNameChange(oldName, newName) {
  applyNameTexts();
  updateSkinLabels();
  if (lastAffinityDesc) {
    if (oldName) lastAffinityDesc = lastAffinityDesc.split(oldName).join(newName);
    $('affinity-desc').textContent = lastAffinityDesc;
  }
}

// 改名时只改文字，不重建整个网格（避免预览图反复重载闪一下）
function updateSkinLabels() {
  Array.from($('skin-list').children).forEach((item, i) => {
    const k = skins[i];
    if (!k) return;
    const label = skinLabel(k);
    const span = item.querySelector('span');
    if (span) span.textContent = label;
    item.title = label;
  });
}

function renderSkins(currentId) {
  const list = $('skin-list');
  currentSkinId = currentId;
  list.innerHTML = '';
  for (const k of skins) {
    const item = document.createElement('div');
    item.className = 'skin-item' + (k.id === currentId ? ' is-active' : '');
    item.title = skinLabel(k);
    const img = document.createElement('img');
    img.src = fileUrl(k.preview);
    img.onerror = () => { img.style.visibility = 'hidden'; };
    const name = document.createElement('span');
    name.textContent = skinLabel(k);
    item.appendChild(img);
    item.appendChild(name);
    item.addEventListener('click', () => {
      window.settingsAPI.set({ skinId: k.id }).then((res) => {
        if (res && res.config) renderSkins(res.config.skinId);
      });
    });
    list.appendChild(item);
  }
}

// 高度贴合当前页内容：把窗口下方多余空白收掉（切页时同步）
// 结构：body 6px 外边距 → .window 3px 边框 → 标题栏 → 内容区
function pageHeight(page) {
  const content = $('content');
  const pb = parseFloat(getComputedStyle(content).paddingBottom) || 0;
  const cRect = content.getBoundingClientRect();
  const pRect = page.getBoundingClientRect();
  return pRect.bottom - cRect.top + content.scrollTop + pb;
}

// 窗口高度固定为「最高那一页」的高度：切页不再缩放窗口，尺寸一次算定。
// 量高的做法：逐页临时切成可见、量完立刻还原，全在同一帧内完成，不会闪。
function fitFixedHeight() {
  const pages = Array.from(document.querySelectorAll('.page'));
  if (!pages.length) return;
  const current = document.querySelector('.page.is-active') || pages[0];
  let tallest = 0;
  for (const p of pages) {
    pages.forEach((x) => x.classList.toggle('is-active', x === p));
    tallest = Math.max(tallest, pageHeight(p));
  }
  pages.forEach((x) => x.classList.toggle('is-active', x === current));

  const titlebar = document.querySelector('.titlebar');
  const chrome = 12 + 6; // body 上下 6px + .window 上下 3px
  window.settingsAPI.fitHeight(Math.ceil(chrome + titlebar.offsetHeight + tallest) + 1);
}

// 等一帧再量：字体已按 DPI 校正、皮肤图与导航都渲染完，量出来才准
function fitSoon() {
  requestAnimationFrame(() => requestAnimationFrame(fitFixedHeight));
}

// 左侧导航切换页面（Win10 单窗口多页）：只换内容、滚动归零，窗口大小不变
function setupNav() {
  const items = Array.from(document.querySelectorAll('.nav-item'));
  items.forEach((item) => {
    item.addEventListener('click', () => {
      items.forEach((i) => i.classList.toggle('is-active', i === item));
      document.querySelectorAll('.page').forEach((p) => {
        p.classList.toggle('is-active', p.id === 'page-' + item.dataset.page);
      });
      $('content').scrollTop = 0;
    });
  });
}

// 改名输入框：打字即时改预览名，停手 200ms 落盘；清空则回落到默认名
function setupNameInput() {
  const input = $('pet-name');
  const normalize = (v) => String(v || '').trim().slice(0, 8) || PET_NAME_DEFAULT;
  input.value = petName;
  let timer = null;

  input.addEventListener('input', () => {
    const v = normalize(input.value);
    if (v !== petName) { const old = petName; petName = v; applyNameChange(old, v); }
    clearTimeout(timer);
    timer = setTimeout(() => window.settingsAPI.set({ petName }), 200);
  });
  // 回车/失焦时收口：输入框里显示规范后的名字
  input.addEventListener('blur', () => {
    const v = normalize(input.value);
    input.value = v;
    if (v !== petName) { const old = petName; petName = v; applyNameChange(old, v); }
    clearTimeout(timer);
    window.settingsAPI.set({ petName: v });
    // 名字变长可能让文案多占一行：收口后按新的最高页重新定高，避免内容被窗口裁掉
    fitSoon();
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
}

async function init() {
  setupNav();
  setupCollection();

  const data = await window.settingsAPI.get();
  skins = data.skins || [];
  const c = data.config;

  petName = String(c.petName || '').trim() || PET_NAME_DEFAULT;
  applyNameTexts();
  renderSkins(c.skinId);
  setupNameInput();
  renderScale(c.scale);
  renderAffinity(data.affinity);
  $('app-version').textContent = data.version || '';
  renderUpdate(data.update || { status: 'idle', detail: '启动时自动检查，也可以手动检查。' });
  $('locked').checked = c.locked;
  $('taskbarSnap').checked = c.taskbarSnap;
  // 「取消置顶」勾选 = 不置顶（alwaysOnTop: false）
  $('notOnTop').checked = c.alwaysOnTop === false;
  $('autoLaunch').checked = c.autoLaunch;

  // 改动即时生效：缩放是 0.1 一档的连续值，拖动过程中实时改变小鸡大小
  $('scale').addEventListener('input', (e) => {
    const v = Math.round(parseFloat(e.target.value) * 10) / 10;
    renderScale(v);
    window.settingsAPI.set({ scale: v });
  });

  $('locked').addEventListener('change', (e) => {
    window.settingsAPI.set({ locked: e.target.checked });
  });

  $('taskbarSnap').addEventListener('change', (e) => {
    window.settingsAPI.set({ taskbarSnap: e.target.checked });
  });

  $('notOnTop').addEventListener('change', (e) => {
    window.settingsAPI.set({ alwaysOnTop: !e.target.checked });
  });

  $('autoLaunch').addEventListener('change', (e) => {
    window.settingsAPI.set({ autoLaunch: e.target.checked });
  });

  $('quit').addEventListener('click', () => window.settingsAPI.quitApp());

  // 在线更新：状态由主进程推送；按钮在「已下载」时变成重启安装
  window.settingsAPI.onUpdateState(renderUpdate);
  $('check-update').addEventListener('click', () => {
    if (updateState && updateState.status === 'downloaded') window.settingsAPI.updateInstall();
    else window.settingsAPI.updateCheck();
  });

  // 自绘标题栏：关闭按钮（窗口是无边框的）
  $('close').addEventListener('click', () => window.close());

  // 窗口开着时点击桌宠 → 爱心实时更新
  window.settingsAPI.onAffinity(renderAffinity);

  // 首屏渲染完成后定高：像素字体加载完行高才准确，提前量会偏小
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(fitSoon, fitSoon);
  } else {
    fitSoon();
  }
}

init();
