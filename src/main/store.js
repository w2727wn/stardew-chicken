// 简易 JSON 配置存储：原子写入，无第三方依赖
const fs = require('fs');
const path = require('path');

function createStore(dataDir) {
  const file = path.join(dataDir, 'pet-config.json');
  const defaults = {
    skinId: 'chicken_brown',
    petName: '坤',      // 小鸡的名字：皮肤名按模板拼成「棕棕坤 / 白坤宝」这种
    scale: 4,
    locked: false,
    taskbarSnap: false, // 任务栏吸附：只在任务栏上沿水平移动
    alwaysOnTop: true,  // 窗口置顶：false 时只在桌面上层，可被其他窗口遮挡
    position: null, // {x,y}，null 表示用默认位置（主屏右下角）
    autoLaunch: false,
    affinity: 0,         // 好感度 0~5，每 0.5 一档
    affinityDate: '',    // 当日进度所属日期（YYYY-MM-DD）
    affinityToday: 0,    // 当日已获得的好感（每天上限 0.5）
    collection: [],      // 图鉴：已获得的物品 ID（原图格子编号 r*cols+c）
    collectionDate: ''   // 上次从垃圾桶领取物品的日期（YYYY-MM-DD）
  };
  let data;
  try {
    data = { ...defaults, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    data = { ...defaults };
  }
  // 旧版本遗留的状态数值（心情/好感/活力），功能已移除，读入即丢弃
  delete data.state;

  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  return {
    get: () => data,
    setKey(key, value) { data[key] = value; save(); },
    save,
    file
  };
}

module.exports = { createStore };
