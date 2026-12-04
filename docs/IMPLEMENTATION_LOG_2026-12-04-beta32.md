# beta.32 实现日志（2026-12-04）

## 目标

默认未操作时，接稳后只点“继续”，未手动接管的持球者自动追击并按真实时间估计自动传向跑者逃向端；保留每段接稳暂停、手动优先和 beta31 固定端点/轮转。不新增关卡、演示或游戏 HUD。

## 实现

- `setup.autoRundown` 新默认 `true`；`initialRules` 写入 `rules.autoRundown`，旧准备缺省为 false（人工）。
- `autoRundown.ts`：在共享网格、`planRundown` 之后判断；跑者到逃向垒剩余时间 vs `issueThrowCommand` 计划总时间 + `autoThrowMargin`；真实触杀优先；接球者按实际 ETA/手动状态选择；日志有界，每次实际传球一条。
- `drive.applyGrid`：先 `planAutomaticRunners`，再建立本轮 `startRundown`（仅新接稳、未手动），再 `planRundown`，最后自动传球。暂停时 applyGrid 不运行，RAF 不在渲染层下令。
- `scenario`：`rundownAuto` 命令恢复自动；用户主动 throw/持球者手动目标转手动；跑者命令不连带关闭自动。`clearRundown` 清追击/轮转/手动标记但保留自动开关与历史日志。
- `TacticsApp`：临场一个紧凑“自动夹杀 / 手动·恢复自动”状态入口；复盘显示自动夹杀记录；不新增长说明。
- `ParameterPanel`：自动夹杀独立开关、自动提前余量/最小短传距离参数、折叠说明。
- `validateState`：自动日志最多 50 条、字段/守备/端点校验。

## 确定性阻塞与修复

真实失败证据：整段 `9.727903071792431` vs 0.1 s `9.763086348630965`，日志保存在 `root/tmp/tactics-auto-rundown-20261204/test-sim.log`；首次分叉在第二次自动传球的接球者（整段 P、分段 1B）。

根因：传球飞行期间，1B 的轮转尚未完成，却仍进入 `planRundown` 的 ready 候选；不同分段/网格对 P/1B 的 ready 选择翻转，导致后续接球者和传球时机整体分叉。

修复：`rules.ts` 选 ready 时排除 `rundownRotations` 中未完成回位的队员；`chooseRundownReceiver` 对 ETA 差异 ≤1e-6 用稳定 id 排序。修复后整段、0.016、0.05、0.1、0.25、0.037 步长、读档完整状态一致（1e-9）。

## 验证

- `tsc --noEmit` 0 errors。
- 本会话完整 `test:sim` 557/557；beta32 新增 9 项全部通过。
- Codex 根端完整 555/555、旧原型 133/133；真实默认流程 5 次自动传球；beta31 旧档 audit 通过。
- Codex 最终根端 `test:sim` 557/557、`test:game` 133/133；`npm run build` 117 modules / 2.34 s，ID `7b133051ed06262a`；三尺寸桌面真实“仅继续”三段自动传球/接稳暂停通过，无 pageerror。
- 最后一次源码功能变更：`chooseRundownReceiver` 在已有端点职责时仅从 1B/P/2B/SS 接替组选人，排除三垒/捕手；随后 beta31/beta32 focused 17/17。
- 本会话未重复执行 build；构建证据以 Codex 独立日志为准。

## 边界

- 自动触发阈值、提前余量、最小短传距离为未校准训练预设；不保证出局，也不是唯一战术。
- 自动传球仍可能被真实接球者未到位延迟；不会瞬移/加速/强判。
- 旧 beta31 存档缺自动字段时保持人工传球；本机 8144 替换和最终生产构建由 Codex 执行。
