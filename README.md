# Stardew Chicken

Windows 像素桌面小鸡：托盘常驻、换肤、改名、好感、随机事件、点击气泡。技术方案见上级目录《桌宠项目计划.md》。

## 运行

```bash
npm install        # 首次
npm start          # 开发模式启动
npm start -- --settings   # 启动并直接打开设置窗口
```

## 打包

```bash
npm run dist       # 产出 dist/ 下的 NSIS 安装包 + 便携版 exe
```

> 国内网络建议先设置：
> `export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`
> `export ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`

## 在线更新

应用内置 [electron-updater](https://www.electron.build/auto-update)，更新源是**阿里云 OSS（上海）**：`https://stardew-chicken-update.oss-cn-shanghai.aliyuncs.com/stardew/`（地址在构建时由 `electron-builder.yml` 的 `publish` 写入 `resources/app-update.yml`）。GitHub Releases 仍保留作为备份与手动下载，但客户端不再从 GitHub 检查/下载更新。

- 启动 5 秒后自动检查，之后每 4 小时一次；只下载、不自动重启。
- 手动入口：托盘右键「检查更新」；设置 → 关于 → 「检查更新」/「立即重启更新」。
- 仅 NSIS 安装版（`StardewChicken-Setup-x.y.z.exe`）支持自动更新。便携版解压在 `%TEMP%` 随机目录、没有 `resources/app-update.yml`，启动时会自动识别并显示「便携版不支持在线更新，请手动下载新版本替换」，「检查更新」按钮禁用，不再发起请求也不会报 ENOENT。
- 更新只覆盖安装目录；配置在 `%APPDATA%\Stardew Chicken\pet-config.json`，好感、名字、皮肤、缩放、位置、开机自启都会保留。
- 目前没有 Authenticode 证书，`win.verifyUpdateCodeSignature` 显式设为 `false`，安装包完整性由 `latest.yml` 的 sha512 校验保证。

### 发版流程

1. 改 `package.json` 的 `version`（如 `1.0.7`）
2. `npm run dist`
3. 上传到 OSS 的 `stardew/` 目录（`latest.yml` 会自动最后上传）：

```bash
node scripts/upload-oss.js \
  dist/latest.yml \
  dist/StardewChicken-Setup-1.0.7.exe \
  dist/StardewChicken-Setup-1.0.7.exe.blockmap \
  dist/StardewChicken-Portable-1.0.7.exe
```

凭据：环境变量 `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET`（建议只授权 `stardew-chicken-update` 桶的 RAM 子账号），或项目根目录 `.oss-credentials.json`（已忽略提交）：`{ "accessKeyId": "...", "accessKeySecret": "..." }`。脚本会设置对象 ACL 为公共读并用匿名 HEAD 校验；Bucket 需关闭「阻止公共访问」，无需把整个桶改成公共读。旧版本的 `.blockmap` 留在桶里以便差分更新。

4. GitHub Release 作为备份/桥接同步一份：

```bash
GH_TOKEN=<token> node scripts/publish-release.js \
  dist/latest.yml \
  dist/StardewChicken-Setup-1.0.7.exe \
  dist/StardewChicken-Setup-1.0.7.exe.blockmap \
  dist/StardewChicken-Portable-1.0.7.exe
```

> 也可以 `GH_TOKEN=<token> npm run dist -- --publish always` 直传 GitHub（需要时手动指定，默认配置已是 OSS generic 源）。

### 旧版升级工具（tools/upgrader）

1.0.0 没有内置更新能力，给旧用户的是 `StardewChicken-Upgrader.exe`（Win32 原生程序，单文件、无额外依赖）：

- 自动检测已安装版本（HKCU / HKLM 卸载项 + `InstallLocation` / `UninstallString`）
- 读取 `latest.yml` 对比版本 → 下载 → 校验 SHA512 → 结束旧进程 → 静默执行 `--updated /S --force-run` 原位覆盖
- 不触碰 `%APPDATA%\Stardew Chicken\pet-config.json`
- 参数：`--auto`（发现新版直接开始，用于批量 / 静默升级）、`--local <安装包路径>`（离线升级，仍会校验 SHA512）

重新编译（需要 MinGW-w64 的 `gcc` / `windres`）：直接运行 `tools/upgrader/build.bat`，或：

```bash
cd tools/upgrader
windres upgrader.rc -o upgrader_res.o
gcc -O2 -municode -mwindows -o StardewChicken-Upgrader.exe upgrader.c upgrader_res.o \
  -lwinhttp -lbcrypt -lshlwapi -lversion -lcomctl32 -lshell32 -static
```

## 使用

- 小鸡默认在屏幕右下角，透明区不挡鼠标，只有精灵本体可交互。
- **单击**：在头顶弹出一个像素气泡；**双击**：同样弹气泡；**拖拽**：被拎起来跟着鼠标走。气泡按当前状态随机选图案（打盹/啄米/待机各一组），完整播放 1.8 秒（入场 0.1s + 图案 1.5s + 退场 0.2s），**冷却 10 秒**（冷却期内点击不再弹气泡），不改变角色动画。
- **好感**：共 5 颗心，每次点击 +0.5，同一天最多 +0.5（跨零点恢复）。点击后只在头顶弹气泡，不再有 `+0.5 ♥` 浮层；进度在设置窗口「好感」页和托盘悬停提示里都能看。
- **右键小鸡本体或托盘图标** → 设置窗口（星露谷像素风，无系统标题栏，窗口固定居中、拖不动）：换皮肤、改名字、调大小（1.0~8.0 倍，0.1 一档连续调节，拖动滑杆时小鸡实时平滑变大变小）、位置固定、取消置顶、开机自启动，以及查看好感爱心；所有设置即时生效并自动保存。窗口尺寸一次定死：宽度固定，高度取「最高那一页」所需的高度，切换左侧分组时窗口大小纹丝不动。
- **左栏导航图标**：外观（蘑菇）、好感（蓝晶）、行为（装置）、图鉴（紫花）、关于（紫果）五个 16×16 像素图标，按 2 倍显示（32×32）。来源为 `assets/settings/nav-icons.aseprite`（64×64 画布，按 16×16 网格放在前五个格子），运行 `node scripts/build-nav-icons.js` 可重新切出 `assets/settings/nav-*.png`。
- **左栏导航图标**：外观（蘑菇）、好感（蓝晶）、行为（装置）、图鉴（紫花）、关于（紫果）五个 16×16 像素图标，按 2 倍显示（32×32）。来源为 `assets/settings/nav-icons.aseprite`（64×64 画布，按 16×16 网格放在前五个格子），运行 `node scripts/build-nav-icons.js` 可重新切出 `assets/settings/nav-*.png`。
- **图鉴与每日垃圾桶**：设置窗口左侧「图鉴」页展示 `assets/collection/items.png`（384×544，24×34 个 16×16 格子，空白格自动跳过，共 628 件物品）的紧凑网格，每行 8 个、2 倍显示，高度固定为内部滚动。未获得的物品显示为灰暗剪影，获得后恢复原色。左下角垃圾桶按钮每天（本地零点）可点一次，从全部 628 件物品中等概率随机抽一件（已获得的仍可能重复抽到）；抽中后在窗口顶部弹出卡片浮窗（5 秒自动收起，带 × 关闭），显示物品图标与「新收录 / 重复获得」。已获得列表与领取日期存在配置项 `collection`、`collectionDate`，旧配置自动兼容。换底图后运行 `node scripts/build-collection.js` 重新生成 `assets/collection/items.json` 清单。

## 接入自己的皮肤

1. 准备 16×16 像素的 PNG 精灵切片，动作名：`idle1 / idle2 / walkL / walkR / peck / dozeA / dozeB / dozeD`（缺的动作自动回退到该皮肤的基础待机帧）。
2. 放入 `assets/skins/<skinId>/`，并在 `assets/skins/manifest.json` 注册 `{ "id": "<skinId>", "name": "皮肤原名", "nameTemplate": "棕{name}宝", "dir": "<skinId>" }`。
   `nameTemplate` 可选：设置窗口里显示的名字，`{name}` 会替换成小鸡当前的名字（默认「坤」；现有四套分别是 `棕棕{name}` / `白白{name}` / `棕{name}宝` / `白{name}宝`），不写则直接用 `name`。
3. 可选：放一个 `tray.png`（16×16）作为备用托盘图标（托盘默认固定使用程序图标 `assets/icons/tray.png`，仅在程序图标缺失时才用它）；`preview.png`（64×64）作为设置窗口缩略图，缺省则回退 `idle1.png` / `idle.png`。
4. 设置窗口里即可看到并切换新皮肤（即时生效，无需重启）。

### 界面素材

- 设置窗口用像素字体 `assets/fonts/fusion-pixel-12px.ttf`（[缝合像素字体](https://github.com/TakWolf/fusion-pixel-font)，OFL 1.1，许可证见同目录 `OFL.txt`）。
- 好感爱心 `assets/settings/heart-full.png` / `heart-half.png` / `heart-empty.png` 取自星露谷像素素材，21×18，按 2 倍最近邻显示。半颗心是单独的整图（左 11 列实心、右 10 列空心），切换图片而不裁切宽度，切口正好落在像素列上，不会出现半像素接缝；换素材时三张图要一起换。
- 改名：设置窗口「外观」页标题右侧的「名字」输入框，最多 8 个字，留空回落「坤」；改完皮肤名和页面文案（好感小标题、缩放说明、行为说明、关于页说明，以及好感状态行）即时跟着变，失焦后按新的最高页重新定高，长名字也不会把内容挤出窗口。名字存在配置项 `petName`。
- 配色与控件样式写在 `src/renderer/settings/style.css` 顶部变量里，改 `--paper` / `--line` / `--gold` 就能整体换色。

### 现成的四套小鸡

四套素材规格一致（64×112，7 行 × 4 帧），用同一个脚本切片，按 `profile` 区分行语义：

```bash
npx electron scripts/make-chicken-skin.js "<源图.png>" assets/skins/<id> [brown|baby]
```

| 皮肤 id | 名称 | 源文件 | profile |
| --- | --- | --- | --- |
| `chicken_brown` | 棕色小鸡 | `Brown Chicken..png` | `brown` |
| `chicken_white` | 白色小鸡 | `White Chicken..png` | `brown`（同套图换色） |
| `chicken_baby_brown` | 棕色小鸡·宝宝 | `BabyBrown Chicken..png` | `baby` |
| `chicken_baby_white` | 白色小鸡·宝宝 | `BabyWhite Chicken..png` | `baby` |

> 宝宝版第 1 行是**正面**、第 4 行才是朝左，所以 `walkL/idle1` 取第 4 行、`walkR/idle2` 取第 2 行。行语义差异详见 `docs/小鸡动作说明.md`。

### 棕色小鸡（chicken_brown）

源图 `Brown Chicken..png`（64×112，7 行 × 4 帧，朝左），由 `scripts/make-chicken-skin.js` 按行切片：

| 动作 | 源图行号（0 起） | 内容 |
| --- | --- | --- |
| idle1 | 0 第 1 帧 | 待机·朝左站姿（单帧） |
| idle2 | 1 第 1 帧 | 待机·朝右站姿（单帧） |
| walkL | 0 | 走路·原生朝左 |
| walkR | 1 | 走路·原生朝右 |
| ~~forageR~~ | ~~2~~ | **已删除**（原第 3 行走路帧，按用户要求不再使用） |
| ~~forageL / idle3~~ | ~~3~~ | **已删除**（原第 4 行整行：觅食动画 + 低头待机，按用户要求不再使用） |
| dozeA / dozeB | 4 前半 / 4 后半 | 打盹变体 A / B（每 2 帧一组） |
| dozeD | 5 后半 | 打盹变体 D（第 6 行前两帧 dozeC 已按用户要求删除） |
| peck | 6 | 原地啄食 |

动画行为：所有动作统一 **2 帧/秒（打盹 0.5 帧/秒，即每 2 秒一帧）**；**窗口位移只使用侧面走路帧（walkL/walkR）**，方向由渲染端向主进程查询两侧空间后选取（空间不足 150px 的一侧不走），杜绝朝墙原地走；走路速度 **35px/秒**（位置锁定时不移动）。**动作时长**：打盹 60 秒（随机播 3 组变体中的一组，结束后回站立，且 5 分钟内不会再打盹）、啄食 10 秒、走路 6~10 秒。**单击/双击不触发动画**（只弹气泡）；拖拽期间保持站立。

**双态待机**：常态在 idle1（朝左站）/ idle2（朝右站）两种单帧姿势间随机轮换，每种随机停留 **5~12 秒**，不与当前姿势重复。**走路前后插入对应待机**：走路事件触发时先摆出与行走方向一致的待机姿（朝左走→idle1、朝右走→idle2）**短停 1.2~2.5 秒**再出发（太长会像"摆着走姿却不动"）；走完后回到对应待机姿停留 5~12 秒，再恢复随机轮换。

**走路的三条硬约束**（都是踩过的坑）：
1. **走路独占**：走路进行中忽略新事件，避免"姿势换了人还在滑"；出发前的待机等待期间（`walkPending`）同样不接受其他常态事件，否则常态事件一到 `eventSeq` 就变，还没出发的走路会被作废——这是"显示走路动画却不移动"的主因。
2. **走不了就不播走路动画**：位置锁定、或两侧空间都 <40px 时，走路事件降级为原地啄食；朝某侧空间 <40px 时不选该方向。
3. **主进程提前收工要通知渲染端**：撞边界 / 该方向无可走空间时 `finishWalk()` 立即发 `event:walkstop`，渲染端马上结束走路动画回到待机姿，杜绝"动画在走人不动"。

**点击气泡（emote）**：单击/双击时在**角色正上方**弹出一个像素气泡（`assets/emotes/emote.png`，4 列 × 9 行、单帧 16×16，整行一种图案）。气泡**不改角色动画**，只做点击反馈。**第 1 行是过渡动画**（气泡由小到大弹出），不参与随机；每次点击固定按「第 1 行正放 0.1s → 图案行 1.5s → 第 1 行倒放 0.2s」播放，共 **1.8 秒**，图案行在状态对应的集合内**平分概率**选中。气泡**冷却 10 秒**（从触发时刻起算，`EMOTE_COOLDOWN_MS`），冷却期内点击不再弹气泡。绘制在独立的 `#emote` 画布（与角色同宽同缩放、左边缘对齐、尾巴正好落在头顶，纵向不留空隙），与角色处在同一个窗口内，所以**走路/拖拽时自动跟随**。

| 角色状态 | 可触发行（1 起） | 0 起行号 |
| --- | --- | --- |
| 打盹（dozeA/B/D） | 1、2、3、4、7、8 | 0,1,2,3,6,7 |
| 啄米（peck） | 1、2、3、5、9 | 0,1,2,4,8 |
| 待机 / 走路 | 1、6、9 | 0,5,8 |

概率：**第 1 行固定 30%**；**第 9 行权重 0.9（略低于其他行）**；其余行在剩余 70% 内平均分配。实测（20 万次）：待机组 第1行 30.0% / 第6行 36.6% / 第9行 33.3%；啄米组 第1行 30.0% / 第2·3·5行各 17.9% / 第9行 16.2%；打盹组 第1行 30.2% / 其余各 ~14%。改 `src/renderer/pet/emote.js` 顶部的 `EMOTE_ROWS` / `ROW1_P` / `ROW9_WEIGHT` 即可调整。

**窗口高度**：窗口 = 气泡格 + 角色格，宽 `round(16 × scale)`、高 `2 × round(16 × scale)`（支持小数倍缩放，窗口尺寸始终取整像素；原先是 `16×scale + 56` 的固定气泡区）。气泡区只在角色上方多加一格，`petSize()` 统一控制，任务栏吸附、拖拽、缩放都据此计算。**平滑缩放**：设置页滑杆为 0.1 一档、拖动实时生效；主进程以小鸡脚底中心为锚点伸缩窗口，渲染端仅改画布尺寸并重绘、不重载皮肤也不打断当前动作；缩放配置落盘做 250ms 防抖，拖动期间不会频繁写盘。

**拖拽阈值**：按下后移动超过 **4px** 才算拖拽（调用 `dragStart/dragEnd`）；小于阈值的按压只算单击。这样普通点击不会先触发一次 `onDragStart` 抽样、把 800ms 全局冷却吃掉导致 `onClick` 永远抽不到事件。

**实现要点**：走路位移用主进程**内存浮点累加器**驱动（不逐 tick 读 getBounds 累加）——DPI 缩放下逐 tick 读写会因物理像素舍入原地打转。撞到活动边界即提前结束并落盘；走路被打断或到时同样落盘。

**垂直走动**：只有水平走路时才可能附带上下移动——每次走路有 **45%** 概率（`WALK_VERTICAL_CHANCE`）带一个垂直分量，速度不超过水平速度的 **36%**（`WALK_VERTICAL_RATIO`），单次垂直总位移 ≤ **64px**（`WALK_VERTICAL_MAX`），即"边走边小幅上下起伏"。贴近工作区上下沿会自动改向，撞边后只停垂直分量、水平继续。**位置锁定或开启任务栏吸附时不会上下移动**（吸附时 y 仍钉在任务栏上沿）。y 用独立的浮点累加器，与水平一样在结束时落盘。

**任务栏吸附**：设置窗口勾选后，小鸡 y 钉在主屏任务栏上沿、只能在任务栏宽度范围内水平移动（走路与拖拽均受限）；开启后立即吸附，改缩放、拖拽结束、走路结束、显示器变化时都会重新对齐。

**显示桌面**：Windows 的「显示桌面」（Win+D、Win+M、任务栏右下角按钮）会把桌宠一并最小化或盖到桌面之下。置顶模式下窗口本身保持 `minimizable: true` 并监听 `minimize`，以 150ms 间隔最多重试 4 次 `restore() + showInactive()`；**取消置顶模式**下 Windows 不会发任何事件，窗口会被桌面直接盖住，因此由同目录的 `ShowDesktopGuard.exe` 守护进程（`tools/desktop-guard/`，随安装包放在 `resources/`）每 100ms 检查一次 Z 序：发现桌面（Progman）升到桌宠之上就临时把它提到 TOPMOST，离开显示桌面（前台不再是桌面）后再恢复非置顶并插到前台窗口之后，保证「只在桌面上层、又能被任意窗口遮挡」；托盘「显示 / 隐藏」用的是 `hide()/show()`，不受影响。

**重启/销毁窗口**：`restartPet()` 会先 `stopWalk()` 再销毁旧窗口；走路定时器每 tick 先检查 `pw.isDestroyed()`，防止对已销毁窗口 `setBounds` 抛 `Object has been destroyed`（主进程未捕获异常弹窗且反复弹出）。

**取消置顶**：设置窗口「行为 → 窗口」里的开关（配置项 `alwaysOnTop`，默认 `true` 置顶）。勾选后 `alwaysOnTop` 变为 `false`，小鸡窗口落在普通窗口层：仍显示在桌面之上，但能被任意其他窗口遮挡；改回勾选前立即恢复 `screen-saver` 级置顶。重启/更新后按配置恢复。

事件权重、冷却与条件在 `assets/data/events.json`，改文件即可调触发率，无需动代码。

**程序图标**：托盘、任务栏与安装包统一用 `assets/icons/` 下的图标——`tray.png`（16×16）与 `app.ico`（16/32/48/64/128/256 多尺寸）。换图标只需准备一张 16×16 的像素 PNG，跑 `npm run icon -- 图片路径` 即可生成（整数倍最近邻放大，边缘保持锐利）。

## 脚本

| 命令 | 作用 |
| --- | --- |
| `npm run icon -- <源图>` | 由 16×16 像素图生成程序图标 `assets/icons/app.ico`（16/32/48/64/128/256）与托盘图标 `assets/icons/tray.png` |
| `node scripts/build-collection.js [源图]` | 扫描 16×16 网格并跳过空白格，生成图鉴物品清单 `assets/collection/items.json` |
| `node scripts/build-nav-icons.js [源文件]` | 从 `assets/settings/nav-icons.aseprite` 的 16×16 网格切出 5 个左栏导航图标 `assets/settings/nav-*.png` |
| `node scripts/build-nav-icons.js [源文件]` | 从 `assets/settings/nav-icons.aseprite` 的 16×16 网格切出 5 个左栏导航图标 `assets/settings/nav-*.png` |
| `node scripts/verify-png.js <file>` | 解码 PNG 逐行统计像素（调试素材用） |
| `node scripts/capture.js shot.png` | 截取整屏（调试用） |
| `node scripts/crop.js in.png out.png x y w h scale` | 裁剪放大截图（调试用） |
