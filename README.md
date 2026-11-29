# 再生水演练规程的同步语义与闸组编译

`fixtures/program.txt` 保存源声明或示例规程。`fixtures/records.json` 保存与之对应的合成工位或业务记录。
本仓库在此之上提供一套**纯标准库、不接真实设备**的规程编译与解释工具，供值班员导入另一套点位表后继续桌面推演。

## 交换约定

每拍有固定拍号。`previous` 在当前拍读上一拍确证值，第一拍使用声明初值。反馈只模拟信号，不产生现场操作。
`confirmed` 记录实际闸状态，`ack` 只记录报文到达。资料字节由 `manifest.json` 的 SHA-256 校验，
读取入口 `input.mjs` 保持不变；新工具在 `src/workshop.mjs` 复用该校验。

## 规程语言（DSL）

```
plant <工位名>
signal <点名> = <布尔表达式> [when <守卫表达式>]
branch <点名> = <布尔表达式>
```

- 表达式：`and` / `or` / `not` / 括号 / `true` / `false` / 同拍点名 / `previous(点名[, 初值])`。
- **当前拍**：普通同拍引用，按 SCC 拓扑序求值；相互引用构成环时进入不动点分析。
- **带初值的延迟信号**：`previous(east, false)` 首拍取 `false`，之后取上一拍确证值。
- **守卫 `when g`**：`g` 为真时方程生效；`g` 为假时该信号保持上一拍值（首拍靠声明初值）。
- **上游停供**：如 `signal stop = inlet_loss`，停供信号可把互斥环压缩到唯一不动点。
- **可用分配**：`branch south = request_south and not stop` 是与闸环独立的支路。

## 同步语义与编译诊断

编译器（`src/compiler.mjs`）做符号解析、Tarjan 强连通分量、SCC 拓扑排序，并对每个成环 SCC
枚举外部条件下的全部不动点，逐行给出结论：

| 行状态 | 含义 |
| --- | --- |
| `fixed` | 该外部条件下方程唯一确定 |
| `held` | 每个保持值下唯一，结果取决于上一拍历史（守卫关闭时保持） |
| `ambiguous` | 同一外部条件存在多个不动点，语言语义无法裁定，运行时进入语义等待 |
| `contradiction` | 方程相互矛盾、无不动点（编译 error） |

诊断对象同时给出三类归因，回答“什么让这个反复依赖的拍无法安全解释”：

- `externals`：依赖的**外部条件**（现场输入点名）；
- `sources`：环外的**同拍源引用**（如 `stop`）；
- `initials` / `missingInitials`：相关 `previous` 的**声明初值**及缺失初值的环成员；
- `lines`：源稿行号，`table`：每个外部条件组合的判定与候选不动点。

**支路隔离**：一个环无法解释时，只把该 SCC 及其下游置为等待，完全独立的支路（如 `south`）照常求值，
不会因一处即时反馈失败而停掉另一条支路。

## 解释器与三类等待

`src/interpreter.mjs` 逐拍求值，等待原因固定为三类，便于值班员区分来源：

- `semantic`：语言语义本身无法裁定（多不动点 `CYCLE_AMBIGUOUS`、守卫关闭无初值、环矛盾）；
- `device`：设备转换尚未完成（命令/报文已到，`confirmed` 未到）；
- `readback`：读回证据不足（外部输入缺失、延迟信号首拍无初值）。

环内先求不动点：唯一即采用；多解时仅用**真实历史**（不用首拍初值冒充历史）逐成员过滤，
能缩到一个候选才采用，否则语义等待并附上全部候选。

## 目标模拟台：整组生效与逐项更新

`src/target.mjs` 评估一版闸位计划 `from -> to`：

- **整组生效（group, atomic）**：只校验最终状态，整组要么全生效要么全拒绝。
- **逐项更新（serial）**：按顺序逐闸动作，**每一个中间状态**都检查互锁与预留流量。
  临时打开两个互斥闸会让同一段预留流量被算两次（`FLOW_DOUBLE_COUNT`），
  即使最终状态正确也判不可接受；工具会枚举所有顺序并给出 `safeOrders`。

## 台账：意图、转换与无法定位的水量

`src/ledger.mjs` 在部分传感读数下区分三类记录：

- **打算发的动作** `intents`：状态 `dispatched / acked / confirmed / confirmed_mismatch`；
- **确实发生的转换** `transitions`：仅来自同值 `confirmed` 读回；
- **无法定位水量的区间** `unlocatableIntervals`：意图与确证之间、或始终无确证的拍区间。

异值 `confirmed` 属于其他动作，不能抵账当前意图。`planNextTick(期望状态)` 支持值班员按
实际确证状态重新下发下一拍；等待在 `replay(截止拍)` 时按证据到达时间判定，不提前透支未来读回。

## 点位表与资料目录

点位表（`src/pointTable.mjs`，JSON）维护抽象点名与实际点名的双向别名：

```json
{ "signals": { "east": "KV10_EAST" }, "cases": { "run": "SCENE_RUN" } }
```

导入另一套点位表后，同一份规程文本无需修改即可继续推演。备用工位示例见
`examples/alt-station/`（含独立 `manifest.json` 与 `points.json`）。

## 命令行

```bash
node --test                                   # 核对全部交换资料与语义测试
node input.mjs [资料目录]                      # 原读取入口：源声明大小与记录根字段
node src/cli.mjs compile [资料目录]            # 编译产物与环诊断
node src/cli.mjs explain [资料目录]            # 三类等待图例与 SCC/初值/外部条件
node src/cli.mjs run --target group           # 整组生效评估 + 逐拍仿真
node src/cli.mjs run --target serial --order west,east
node src/cli.mjs ledger [资料目录]             # 意图/转换/无法定位区间/重发建议
node src/cli.mjs run examples/alt-station --point-table examples/alt-station/points.json
```

无清单目录可在库 API 中用 `loadWorkshop(dir, { verify: false })` 读取。默认输出 JSON，
加 `--text` 输出同样结构的可读形式。所有模块仅使用 Node.js 标准库。

## 目录

```
input.mjs                 原 SHA-256 校验读取入口（未改动）
src/lexer.mjs  parser.mjs 词法/语法分析
src/eval3.mjs  scc.mjs    Kleene 三值求值、Tarjan 强连通分量
src/compiler.mjs          编译：符号表、SCC 拓扑、环不动点枚举与诊断
src/interpreter.mjs       逐拍解释、不动点求解、三类等待与支路隔离
src/target.mjs            整组/逐项目标评估，互锁与预留流量双计检测
src/ledger.mjs            意图/转换/无法定位区间台账与重发建议
src/pointTable.mjs        点位表别名映射
src/workshop.mjs          合成工位加载入口与时间线构造
src/cli.mjs               命令行
fixtures/                 被清单锁定的原始交换资料
examples/alt-station/     另一套点位表的可导入示例
test/                     node:test 测试
```
