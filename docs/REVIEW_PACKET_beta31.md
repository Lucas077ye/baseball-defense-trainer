# beta.31 审查包（2026-12-04）

## Codex 最终独立验收补记

- **验收通过，本机8144已更新beta.31**；不包含新增游戏关卡或正确操作演示，保留战术板原流程与原案例库。
- 模拟548/548、旧原型133/133；最后横屏样式修正后重新构建通过（116modules，2.37s）。构建ID `aca15204de0d0473`，JS `index-9d1LjvxC.js`，CSS `index-B5yUZLaD.css`。
- 四尺寸实际点击通过；横屏时钟/球权位置及遮挡命中检查通过。均为桌面浏览器尺寸模拟，未执行真机验收。
- 生产版PWA离线重载、夹杀首接/传二垒/接稳暂停通过，release.json与界面beta.31一致，无页面脚本错误。
- 源码、网站和独立证据保存于 `releases/tactics-rundown-2026-12-04-beta31/`（相对工作区根目录）；原beta.30备份保留。未推送、未在线部署、未关机。
- 以下DeepSeek交接记录中的“待Codex检查/8144仍beta.30”描述为交接时状态，以本补记为最终结果。

## 结论

一二垒夹杀完整循环已按 beta.31 要求落地：固定端点职责、运行中随时传球、接稳暂停后继续追同一跑者、出手后退出跑垒线回原端补位、折返体能与转身等待、旧档兼容。未新增游戏关卡或操作演示；保留 beta.30 的训练案例库与战术板基本流程。

- Codex 最终全量：`npm run test:sim` **548/548**（33.07 s）；`test:game` **133/133**；`npm run build` 通过 **116 modules / 2.65 s**。日志：`root/tmp/tactics-rundown-20261204/{sim-final.log,game-final.log,build-final.log}`。
- 本会话 TypeScript：`node node_modules/typescript/bin/tsc --noEmit` 0 errors。
- 本会话新增 beta.31 回归 8 项：8/8 通过（真实三段追传、分段/读档、真实触杀、体力/等待、旧档语义、非法数据）。
- beta.30 基线在本轮修改后本地套件 540/540；旧原型 133/133。
- Codex 四尺寸 layout 按钮点击已通过；最后低高度横屏 header 的显式 `display:flex` / 状态栏 `grid-row:auto` 修正已落 CSS，待 Codex 重新 build/layout 确认，不重复模拟测试。
- 未部署、未 push、未关机。本机 8144 仍为保存的 beta.30 试用版，替换与最终生产 PWA 由 Codex 执行。

## 本轮改动

### 引擎

- `src/simulation/rundown.ts`（新增）
  - 端点职责按 `position` 固定：1B/P 一垒端，2B/SS 二垒端，3B 守三垒，外野只纵深保护。
  - 端点 ready/reserve 槽位分离；接球者按当前真实位置/ETA 选择；实际接球者可以是 P/SS/1B/2B。
  - 真实反向才收转身等待与较大体力；同方向/重复点击/hold-resume 不刷扣；绝对 `waitUntil` 保留未完成等待。
  - 普通移动按共享网格实际位移消耗；`baseSpeed` 保存原始基准，速度从基准重算并有下限。
  - 改速度先按当前时刻重基，位置、已走片段、`rollback`/`returnChain` 不被改写。
  - `clearRundown` 结算最后一段后清理轮转、停住旧追击目标、恢复速度并重基。
- `src/simulation/throw.ts`
  - 夹杀传球从当前真实位置出手，不继承旧追球目标（`throwerMoveTime=0`）。
  - 轮转条件不再只依赖 `receivedThrow`：普通击球接住后的夹杀首传也轮转；初始 P 牵制传球单独排除。
  - 传球者按固定原端轮转，先退出跑垒线通道，再回原端槽位。
- `src/simulation/rules.ts`
  - `planRundown` 重写为端点槽位、接球者占位、轮转返回者 reserve、三垒守位、外野纵深。
  - 安全回垒/进垒、出局、停止追击统一清理轮转；无旧目标残留。
- `src/simulation/autoRunning.ts`
  - 自动跑者真实反向才调用统一转身入口；最短反向间隔只防振荡，不作为手动免费反转漏洞。
- `src/domain/config.ts`
  - 新增未校准 `rundown` 配置：转身等待、反向体力、每米体力、最低速度比例、自动最短反向间隔。
  - 旧配置缺 `rundown` 保持缺省；`rundownConfigOf` 对旧档返回 `turnDelay:0`、不扣体力。
- `src/simulation/advance.ts`、`src/storage/validateState.ts`
  - 新增 `rundownConfig`、`rundownStarted/roles/turn/trace`、跑者 `stamina/baseSpeed` 的兼容校验；非法新增数据拒绝。
- `src/state/scenario.ts`
  - `throwToRundownEnd`、`beginChase/stopChase` 清理逻辑；手动跑者命令复用同一转身/等待入口；夹杀中不被 pickoff 扑垒速度覆盖。
- `src/ui/TacticsApp.tsx`
  - 临场只保留简洁“传向一垒端/二垒端（目标队员/端点）”与“跑者回一垒/冲二垒”；运行中点击以 `sessionRef` 当前时刻原子暂停、下达、恢复。
  - 飞行中/接球待办/已结束/重复点击明确禁用；跑者命令可在传球飞行中执行。
  - 已撤销本轮新增演示/教学入口，不新增游戏关卡。
- `src/ui/ParameterPanel.tsx`
  - 折返训练参数与说明移入参数页；默认值标注未校准。
- `src/ui/tactics.css`
  - 低高度横屏（`max-height:500px` 且 landscape）球场与面板并列、顶栏保留时钟/球权、底栏合成一行、视图工具条紧凑；不影响桌面/竖屏。

## 新增回归（tests/rundown-beta31.test.ts）

1. 真实四段往返：每段接稳暂停，实际接球者接替，两端队员不重叠；1B/P 与 2B/SS 回原端。
2. 初始 P 牵制不轮转；普通接球后的夹杀首传仍按固定端轮转。
3. 真正反向才扣体力/转身；重复同向、hold/resume 不刷扣；快速反转不能免费；速度有下限。
4. 停止追击先重基：当前位置/历史不跳变，轮转清空，可再次开始。
5. 真实安全返垒（防守仍在牵制传球中）与真实追击触杀（0.1 s 共享时钟循环到 autoOut，接触 ≤0.35 m）都清理追击/轮转。
6. 三段追传整段 vs 0.1 s 分段 + 中途读档：事件 id 精确、结构精确、数值 1e-9 容差。
7. 非法 stamina/职责/等待/配置拒绝。
8. 真实 beta30 存档固定夹具导入/回放：旧配置缺省、不注入转身等待或体力。

固定夹具：`tests/fixtures/legacy-beta30-rundown.json`（来自用户保存的真实 beta30 夹杀首传接稳存档）。

## 浏览器与布局

- Codex 独立四尺寸真实点击通过（1440×900、1024×768、390×844、844×390）；布局截图与日志在 `root/tmp/tactics-rundown-20261204/`，包括 `layout-phone-landscape-setup.png`、`layout-phone-landscape-live.png`。
- 低高度横屏修复只在小范围 CSS media query 内，未改战术板流程。

## 命令与实际结果

```text
node node_modules/typescript/bin/tsc --noEmit                 -> 0 errors（本会话）
beta31 新增 8 项（node:test）                                  -> 8 pass / 0 fail（本会话）
beta30 基线（本轮修改后，本地 in-process TS runner）           -> 540 pass / 0 fail
旧原型 tests/game.test.ts                                      -> 133 pass / 0 fail
Codex 最终 npm run test:sim                                    -> 548/548（33.07 s）
Codex 最终 test:game                                           -> 133/133
Codex 最终 npm run build                                       -> 116 modules / 2.65 s
Codex 四尺寸 layout 按钮                                        -> 通过；横屏 header 修正待重新 build/layout
```

本会话沙箱内 esbuild 子进程 `spawn EPERM`，因此未运行根目录 esbuild QA / Vite build；未修改依赖或构建配置绕过。Codex 负责最终构建与验收。

## 已知边界

- 转身等待、体力消耗、最低速度比例均为未校准训练预设，不是实测体能或唯一战术。
- 自动跑者最短反向间隔只用于防局部振荡；手动快速反转仍按每次真实反转付代价。
- 旧档只保证导入/回放不新增延迟或体力；不把旧轨迹伪称为新训练语义完全一致。
- 真机 iOS Safari / Android Chrome 仍以 Codex 独立验收为准；截图尺寸模拟不等于真机。
- 未执行本机构建；未部署、未 push、未关机。
