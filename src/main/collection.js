// 图鉴：清单来自 assets/collection/items.json（16×16 网格，跳过空白格）
// 垃圾桶每日抽取一次：在全部物品中等概率随机，已获得的物品仍可能再次抽到
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { todayKey } = require('./affinity');

let cachedRoot = null;
let cachedManifest = null;

function loadManifest(appRoot) {
  if (cachedManifest && cachedRoot === appRoot) return cachedManifest;
  const file = path.join(appRoot, 'assets', 'collection', 'items.json');
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  const items = Array.isArray(m.items) ? m.items : [];
  cachedManifest = {
    cols: Number(m.cols) || 0,
    rows: Number(m.rows) || 0,
    cell: Number(m.cell) || 16,
    total: items.length,
    items
  };
  cachedRoot = appRoot;
  return cachedManifest;
}

// 配置里的已获得列表可能混入旧数据/非法 ID：只保留清单里存在的整数 ID，去重排序
function normalizeOwned(raw, items) {
  const valid = new Set(items.map((it) => it.id));
  const owned = [];
  const seen = new Set();
  for (const v of Array.isArray(raw) ? raw : []) {
    const n = Number(v);
    if (Number.isInteger(n) && valid.has(n) && !seen.has(n)) {
      seen.add(n);
      owned.push(n);
    }
  }
  owned.sort((a, b) => a - b);
  return owned;
}

function getState(store, appRoot) {
  const manifest = loadManifest(appRoot);
  const c = store.get();
  const owned = normalizeOwned(c.collection, manifest.items);
  const today = todayKey();
  return {
    cols: manifest.cols,
    rows: manifest.rows,
    cell: manifest.cell,
    total: manifest.total,
    items: manifest.items,
    owned,
    date: today,
    canDraw: c.collectionDate !== today
  };
}

function draw(store, appRoot) {
  const manifest = loadManifest(appRoot);
  const c = store.get();
  const today = todayKey();
  const state = getState(store, appRoot);
  if (c.collectionDate === today) {
    return { ...state, ok: false, item: null, isNew: false };
  }
  // 全部物品等概率；已获得的照样会被抽到
  const pick = manifest.items[crypto.randomInt(manifest.items.length)];
  const owned = new Set(state.owned);
  const isNew = !owned.has(pick.id);
  if (isNew) owned.add(pick.id);

  c.collection = Array.from(owned).sort((a, b) => a - b);
  c.collectionDate = today;
  store.save();
  return { ...getState(store, appRoot), ok: true, item: pick, isNew };
}

module.exports = { getState, draw };
