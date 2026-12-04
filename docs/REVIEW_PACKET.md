# Codex 最终验收补记 · beta.32

最终源码冻结后：模拟557/557、旧原型133/133、构建117modules/2.29s通过，buildId `7b133051ed06262a`。四尺寸生产版仅点击继续三段自动追传、每接稳暂停通过；PWA离线流程通过，无页面脚本错误。完整状态多步长与真实beta31旧档兼容通过。三端为桌面浏览器尺寸模拟，未执行真机验收。

已保存版本目录 `releases/tactics-rundown-2026-12-04-beta32/`（工作区根目录），保留beta31。未线上部署/推送/关机。下文为DeepSeek交接记录，最终证据以本补记及release/verification/ACCEPTANCE.md为准。

---
# beta.32 审查包（2026-12-04）

## 结论

默认未操作情况下的自动夹杀已落地：接稳后只点“继续”，未手动接管的持球者自动追击；按跑者真实逃向与到垒剩余时间自动传向对应端点，每段接稳仍暂停。自动传球复用现有 `issueThrowCommand`、共享时钟与 0.25 s 规划网格，不在 UI RAF/暂停中下令。

- 本会话 `tsc --noEmit`：0 errors。
- 本会话完整模拟套件：**557/557**（新增 beta32 9 项 + 保留 beta31/beta30 回归）。
- Codex 根端最终完整 `test:sim` **557/557**、旧原型 **133/133**；`npm run build` **117 modules / 2.34 s**，`ID 7b133051ed06262a`。
- Codex 三尺寸桌面真实验收通过（1440×900、1024×768、390×844）：仅继续三段自动传球与接稳暂停，无 pageerror。
- 本轮最后一次源码功能变更：`src/simulation/rundown.ts` 的 `chooseRundownReceiver` 在已有端点职责时只从 1B/P/2B/SS 接替组选人，避免把三垒/捕手拉入夹杀；随后 beta31/beta32 focused 17/17。若根端 `seq3074` 快照早于该变更，需重测；若晚于该变更则已包含。
- Codex 独立真实默认流程：只 start/continue + 每暂停存读档，实际 5 次自动传球 `1B→2B→1B→SS→P→2B`，每接稳暂停。真实 beta31 旧档 legacy-audit 通过。
- 未部署、未 push、未关机；生产 PWA 与 8144 最终替换由 Codex 执行。

## 确定性根因与修复

真实失败：整段推进最终时间 `9.727903071792431`，0.1 s 分段最终 `9.763086348630965`，首次分叉在第二次自动传球的接球者选择：整段选 P、分段选 1B。

根因不在 RAF，也不在体力数值：传球飞行期间，轮转返回者 1B 尚未完成退出/回位，却仍被 `planRundown` 列入 ready 候选。不同推进分段在规划网格上看到 1B 距离 ready 点的细微差别，导致 ready 在 P/1B 之间翻转；随后自动接球者、传球计划与第三段时机整体分叉。

修复：`src/simulation/rules.ts` 的 `planRundown` 在选 ready 时排除 `rundownRotations` 中尚未完成回位的队员，ready 只从真正可接替者产生；reserve 槽位仍由轮转返回者使用。另在 `chooseRundownReceiver` 增加 1e-6 的稳定排序 tie-break，避免浮点尾差翻转同 ETA 候选。

修复后完整状态在整段、0.016、0.05、0.1、0.25、0.037 步长、读档后均一致（数字 1e-9，结构/事件精确）。浏览器 RAF 只改变调用截止时间，规划仍只发生在共享网格。

## 自动夹杀行为

- 新局面 `autoRundown` 默认开启，独立于 `autoRunning`；旧准备/旧存档缺字段按人工传球，不自动注入。
- 接稳/暂停冻结；点继续后自动追传，无需另点持球追击或传球。
- 逃向二垒则传二垒端，反向回一垒则传一垒端，不固定二垒。
- 用跑者当前运动模型到垒剩余时间，与 `issueThrowCommand` 计划总时间 + `autoThrowMargin` 比较；能先触杀则不白传。
- 只选非手动、非出局、实际可接替的队员；未到位按真实速度等待，不瞬移/加速/强判。
- 自动传球一次一条 `rules.autoRundownLog`（时间、出手者、实际接球者、端点、中文原因），最多 50 条，不按帧堆积；接稳前不重复第二次。
- 用户主动防守传球、持球追击、停止追击或改持球者目标 → `rundownManual=true`，自动不抢改；暂停时可 `rundownAuto` 恢复。跑者手动回/冲只接管跑者。手动其他队员目标保留，自动不选其为接球者。
- 安全到垒、真实触杀、结束、停止追击清理追击与轮转；不向已出局跑者传球。
- 自动记录进入复盘可见的“自动夹杀记录”，不混标成用户手动指令。

## 新增回归（tests/rundown-beta32.test.ts）

1. 默认只点继续：首接后自动追传 3 段，日志每次 +1，正反两端都出现。
2. 能直接触杀时不白传。
3. 接球者未就位：自动传球等待真实移动，接稳位置=计划接应点。
4. 跑者手动只接管跑者；防守手动传球才转手动；恢复自动后继续。
5. 手动停止追击后无自动意图；暂停时可恢复自动。
6. 手动其他队员目标保留，自动选接者不覆盖。
7. 整段 vs 0.1 s 分段 + 中途读档一致。
8. 0.016/0.05/0.1/0.25/0.037 步长与整段完整状态一致。
9. 旧准备缺自动字段按人工传球，不注入自动指令。

旧 beta31 8 项、beta30 基线测试保留；仅旧 manual fixture 显式 `autoRundown:false`，断言未削弱。

## 文件

- `src/simulation/autoRundown.ts`：真实时间估计、触杀优先、接球者选择、自动日志。
- `src/simulation/drive.ts`：仅在 `applyGrid` 的共享网格调用自动夹杀。
- `src/simulation/rules.ts`：ready 排除未完成轮转者（确定性修复）。
- `src/simulation/rundown.ts`：接球者稳定排序、手动目标排除。
- `src/state/setup.ts`、`src/state/scenario.ts`：`autoRundown` 默认/旧档语义、手动优先、恢复自动、自动记录持久化。
- `src/storage/validateState.ts`：自动日志有界/字段校验。
- `src/ui/TacticsApp.tsx`、`ParameterPanel.tsx`：紧凑“自动夹杀/手动·恢复自动”、复盘自动记录、参数折叠说明。
- `docs/SIMULATION.md`、`docs/TRAINING_CASES.md`、本文件、`docs/IMPLEMENTATION_LOG_2026-12-04-beta32.md`。
- 上一轮完整审查：`docs/REVIEW_PACKET_beta31.md`（保留）。

## 验证状态

```text
本会话 tsc --noEmit                         -> 0 errors
本会话完整 test:sim                          -> 557/557
Codex 根端最终 test:sim                      -> 557/557
Codex 旧原型 test:game                       -> 133/133
Codex beta32 npm run build                   -> 117 modules / 2.34 s，ID 7b133051ed06262a
Codex 三尺寸真实仅继续三段自动传球           -> 通过，无 pageerror
Codex 真实默认流程 + 每暂停存读档            -> 5 次自动传球通过
Codex beta31 旧档 legacy-audit               -> 通过
```

Codex 已完成 native build/三尺寸浏览器验收；本会话未重复执行构建。

