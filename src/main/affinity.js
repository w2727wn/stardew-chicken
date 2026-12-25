// 好感度：5 颗星，每 0.5 一档（共 10 档）
// 规则：每次点击桌宠 +0.5；同一天累计最多 +0.5（跨过零点自动解除）
const MAX = 5;
const STEP = 0.5;
const DAILY_MAX = 0.5;

// 本地日期键（YYYY-MM-DD）：用本地时间，跨零点即视为新的一天
function todayKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

// 对齐到 0.5 档，并把浮点误差收干净（避免 2.0000000000000004 这种值进配置）
function snap(v) {
  return Math.round(v / STEP) * STEP;
}

// 读取当前好感快照，顺带把脏数据/跨天状态规整成合法值（不落盘）
function read(store) {
  const c = store.get();
  let value = Number(c.affinity);
  if (!Number.isFinite(value)) value = 0;
  value = clamp(snap(value), 0, MAX);

  const today = todayKey();
  const sameDay = c.affinityDate === today;
  let todayGained = sameDay ? Number(c.affinityToday) : 0;
  if (!Number.isFinite(todayGained)) todayGained = 0;
  todayGained = clamp(snap(todayGained), 0, DAILY_MAX);

  const dailyLeft = Math.min(DAILY_MAX - todayGained, MAX - value);
  return {
    value,
    max: MAX,
    step: STEP,
    dailyMax: DAILY_MAX,
    todayGained,
    dailyLeft: snap(Math.max(0, dailyLeft)),
    full: value >= MAX,
    gainedToday: todayGained >= DAILY_MAX,
    date: today,
    desc: describe({ value, full: value >= MAX, gainedToday: todayGained >= DAILY_MAX }, c.petName)
  };
}

// 点击一次：能加就加 0.5 并落盘，返回带 gained 的快照
function gain(store) {
  const before = read(store);
  if (before.full || before.gainedToday) {
    return { ...before, gained: 0 };
  }
  const value = clamp(snap(before.value + STEP), 0, MAX);
  const todayGained = clamp(snap(before.todayGained + STEP), 0, DAILY_MAX);
  store.setKey('affinity', value);
  store.setKey('affinityDate', before.date);
  store.setKey('affinityToday', todayGained);
  store.save();
  return { ...read(store), gained: snap(value - before.value) };
}

// 启动时校正：把越界/非 0.5 倍数的旧值写回，跨天则清空当日进度
function sync(store) {
  const c = store.get();
  const now = read(store);
  const dirty =
    c.affinity !== now.value ||
    c.affinityDate !== now.date ||
    Number(c.affinityToday || 0) !== now.todayGained;
  if (!dirty) return now;
  store.setKey('affinity', now.value);
  store.setKey('affinityDate', now.date);
  store.setKey('affinityToday', now.todayGained);
  store.save();
  return now;
}

// 文案：设置页里的状态说明（统一在这里维护，避免多处不一致）
// name 是小鸡当前的名字（设置里可改），空则用默认名
function describe(a, name) {
  const pet = String(name || '').trim() || '坤';
  if (a.full) return '五颗心都满了，谢谢你的陪伴。';
  // 今天已经摸过：今天的小鸡是满足的
  if (a.gainedToday) return `今天${pet}很开心`;
  // 今天还没摸：直接招呼主人来
  return `主人来摸摸${pet}`;
}

module.exports = { MAX, STEP, DAILY_MAX, todayKey, read, gain, sync, describe };
