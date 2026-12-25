// 随机事件调度：按交互类型分组的事件池，权重抽取 + 全局/单事件冷却
const fs = require('fs');
const path = require('path');

const GLOBAL_COOLDOWN_MS = 800;

function createScheduler(assetsDir) {
  const eventsJson = JSON.parse(
    fs.readFileSync(path.join(assetsDir, 'data', 'events.json'), 'utf8')
  );
  const events = eventsJson.events || [];
  const lastFire = Object.create(null);
  let lastGlobal = 0;

  // 返回 { id, action, move } 或 null
  function pick(type) {
    const now = Date.now();
    if (now - lastGlobal < GLOBAL_COOLDOWN_MS) return null;
    const pool = events.filter(
      (e) =>
        e.type === type &&
        (lastFire[e.id] || 0) + (e.cooldownMs || 0) <= now
    );
    if (!pool.length) return null;
    const total = pool.reduce((s, e) => s + (e.weight || 1), 0);
    let r = Math.random() * total;
    let chosen = pool[pool.length - 1];
    for (const e of pool) {
      r -= e.weight || 1;
      if (r <= 0) { chosen = e; break; }
    }
    lastFire[chosen.id] = now;
    lastGlobal = now;
    return {
      id: chosen.id,
      action: chosen.action || null,     // null 表示保持当前动作
      move: !!chosen.move,               // true 表示走路位移（必须透传给渲染端）
      durationMs: chosen.durationMs || null, // 事件级时长覆盖（点击反应需要短促）
      keepPose: !!chosen.keepPose        // true 表示播完回到原来的待机姿势（点击类）
    };
  }

  return { pick };
}

module.exports = { createScheduler };
