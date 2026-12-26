# 配置说明（全键参考）

> 正本是 `src/config.js` 的 schema——本文与其同步维护，键名、默认值、取值范围以代码为准；
> 行为动机与踩坑出处在 schema 注释里（含 issue 编号），本文只保留「怎么配、配了会怎样」。
> 改 schema 时顺手更新对应行（新改动自查清单第 2 条）。

**怎么读这张表**

- 「默认」列即 `config.js` schema 的解析默认值；默认值本身 = 未配置时的行为。
- 标 **light** 的键会被 lightMode 预设强制关闭（文末附完整清单）；lightMode 是预设不是
  强制——用户显式写在 feature_flags 里的值优先于预设。
- 行为开关（布尔键）默认关的即 opt-in：不开 = 行为与该键存在之前逐字节一致。
- 绝大多数行为开关与部分阈值/路由键在 `settings.js` 的白名单里，可在面板「功能开关」
  逐项启停（线上回滚开关）；未入白名单的键（路径、词典、枚举外的杂项）只能改 bundle 配置。
- **「面板能改 / 只能改文件」不用在这里逐行标注**：面板「设置 → 连接 → 配置键覆盖面」
  那张只读卡会实时把两者交/差出来（`GET /api/dsh-mneme/config-keys`，只回键名与计数、
  不回任何值）。清单由 `src/config-keys.js` 从 schema 与白名单现算，改哪边都不会漏。
  那里还会单独列出「白名单登记了、但 schema 没给默认值」的键——这类键在面板上有输入框，
  留空时却不会进「当前生效值」。

路径键改完落点，见 [DIRECTORIES.md](DIRECTORIES.md)（注意各路径键的 `~` 展开规则不一致）。

## 全局与存储

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `language` | `zh` | 记忆语言：生成条目、注入标题、后台提示词所用语言（`zh`/`en`） | 切换后重启生效 |
| `memoryDir` | 空 | SQLite 记忆库目录 | 空 = 由 `src/paths.js` 解析：`MNEME_HOME`（兼容 `DSH_MNEME_HOME`）下的 `memory/`，默认 `<home>/.mneme/memory`；**判据是那个目录里有没有 `memory.db`**：老 `~/.dsh/memory` 有库、新家没有就继续用老的（不换空库，可迁可不迁）；**两边都有库时按体积判**——新库不足旧库 10% 视为误建（standalone/测试跑出来的空库），仍用旧库并 `warn` 出两个路径与体积，体积相当或更大才认作已迁完；也认 `MNEME_MEMORY_DIR`（兼容 `DSH_MNEME_MEMORY_DIR`），显式设了就直接用、不看体积。WAL + busy_timeout 已为多进程就绪；两个宿主共用库时 `externalApiEnabled` 与 `autoDream` 只能一边开 |
| `lightMode` | `false` | 轻量档总闸：一键关掉全部重型路径，保留核心循环（见文末清单） | 面板 `panel_mode=light` 等效为 `true` 且优先于 bundle 配置 |

## 容量预警（#275，空间维度）

库体积 / 归档区规模过线时在 `GET /api/dsh-mneme/health` 的 `capacity` 块与面板「库体积」卡上报。三道阈值都是**观察口**，不是动作触发：没有周期性消费者（`/health` 被读到才算一次），预警也永不自动归档 / 删除——真删由人显式确认（#275 拍板），出口是维护卡的无损回收（`dsh-mneme reclaim`，见 [STORAGE.md](STORAGE.md)）。判级实现 `service.getCapacityHealth`，与镜像健康 fail-safe 同款：读失败显式 `status:"unknown"`，绝不伪装 ok。

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `capacityWarning.dbSizeWarnMb` | `256` | 库磁盘足迹（主文件 + WAL + SHM）预警线，整数 MB | **0 = 关掉这条检查**。默认锚定议题实测：55 MB 库 VACUUM 0.8s，256 MB 起代价才值得先看数字再动手（议题「现在便宜、以后贵」） |
| `capacityWarning.archivedRowsWarn` | `5000` | 归档区行数预警线 | **0 = 关**。锚定议题形态区间「归档是数千条这个量级」的上沿（实测 2,400 时还没坏） |
| `capacityWarning.archivedRatioWarn` | `0.95` | 归档占比（归档 / 全部）预警线，浮点 0–1 | **0 = 关**。健康形态本身就落在 0.8~0.9（活跃数百 / 归档数千），0.9 会对着健康库报警；0.95 起才是「归档区吞掉活跃区」的形态 |

三个键都走 feature_flags 白名单（面板可改，改动是**启动快照**，与 `panel_mode` 同节奏，面板显示「待重启」）；两个整数走 INT_RANGES、占比浮点走 NUMBER_RANGES。不设 `enabled` 总开关：数字恒在 `/health`，把某条检查关掉就是把对应阈值设 0。`:memory:` 库没有磁盘足迹，`db_size` 检查缺席（不是 ok）；答复只带数字、不带库文件路径。归档增速（净增速率）是 recall-stats `archive` 块的第五指标，不在这里重复。

## 逐会话无痕（issue #539）

命中会话后，Mneme 不向该会话注入记忆、用户设置或工具指引，不接受其 `memory_*` / `set_scope_state` 工具调用，不对它蒸馏，也不由压缩抢救、M.O. 记账或自动提议路径保存该会话的内容。

自动匹配**只认宿主自己的委派标记**：会话头里 `origin === "subagent"`，或 `delegationDepth` 是正数。**`parentSession` 不是判据**——`sessions.fork()` 造出来的主会话分支同样写这个字段（fork 只写 cwd / parentSession / isSeeded，不写 origin、不带 delegationDepth），把它当判据就是「fork 一下就整体失忆」。兼容别名 `parentSessionId` 同理不读；旧形状 `requestHeader().config` 仍作为取头的第二条路。captain 会话不会因其有子代理而自动命中，队长侧对交付物的蒸馏仍由队长会话本身决定（#211 的边界）。

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `sessionGateEnabled` | `false` | 逐会话无痕总开关；可通过 bundle 配置或 `/api/dsh-mneme/features` 设置 | opt-in；关闭时恢复既有 Mneme 行为。feature flag 按现有设置契约在重启后生效 |
| `sessionGateSubagents` | `true` | 总开关开启时，自动命中子代理会话；可通过 bundle 配置或 `/api/dsh-mneme/features` 设置 | 关闭后仍保留手动名单匹配；单独打开本键不生效 |
| `sessionGateSessions` | `[]` | 手动指定精确 session id 的数组，只能写在 bundle 配置 | 手动匹配与子代理识别互相独立；改完配置后由宿主重新装载插件生效 |

逐会话消费点会直接检查当前 `Session`，因此首个 `session/event` 到达前也能识别完整会话头；**拿不到 id 也照判**（注入面在上下文组装期就跑在这条路径上，那时未必有可用 id）。事件订阅另外缓存已观察到的子会话 id，供会话日志扫描过滤——那张表只服务「拿得到 id、却解析不出头」的退路，有界淘汰，淘汰只影响那一次日志过滤。面板的 `/features` 只支持标量开关，不持久化 `sessionGateSessions` 数组。

边界：不带调用会话上下文的管理 API（如手动 `/nudge`）仍按管理操作处理，不继承某一个会话的闸门。

## scope 隔离（issue #17）

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `scopeEnabled` | `false` | 存储层总开关：**两条写入路径**（工具调用 `memory_save`/`memory_update`，以及机器提炼·会话蒸馏）都自动标注 agent_scope / workspace_scope（标注只贴**新建行**：并入既有行时不重贴，既有行的归属属于它原来被提炼出来的语境），去重键扩展；检索与注入排序按当前会话作用域加权（命中 ×1.25、他 scope ×0.5 保留可见，issue #339 补齐注入通道） | opt-in；关 = 写入不标注、行为与 A1 前逐字节一致 |
| `strictScope` | `false` | 硬过滤模式（A3）：他 scope 完全不可见、未标注恒可见（fail-closed）；硬过滤先于软加权执行 | 依赖 `scopeEnabled` 打开才有意义；关 = A2 软隔离（他 scope 降权保留可见，检索与注入同权重） |
| `scopeHardWallWorkspaces` | `[]` | 硬墙工作区名单：**写入时**命中名单的行把 `workspace_scope_source` 落 `explicit`，于是上面那条 `strictScope` 硬过滤对它们生效（否则只有 `auto`，跨区仍会被检索与注入带出来）。两条落库路径都盖：工具调用与机器提炼·会话蒸馏 | 依赖 `scopeEnabled`；留空 = 行为逐字节不变。比较前去掉末尾分隔符且不分大小写（值可能来自 registry realpath 或会话 `cwd`）。**解析不到非空标签就退回 `auto`**——`explicit` + NULL 等于全局可见，等于把墙拆了 |

## 作用域级可逆闸门（issue #471）

上面两个键是**事实轴**——答「这条记忆属于谁」，改的是归属数据、跟着记忆行走。下面两个键是**政策轴**——答「这个作用域现在通不通」，由人按作用域整体按下、跨会话存续、松开即原样回来，**一条记忆行都不动、一个配置键都不改、不用重启**。两条轴落在同一个判定出口（`gateByScope`，全仓唯一的过滤实现），可叠加。

按下与松开走工具 `set_scope_state`（`dimension`: `agent`/`workspace`，`scope_value`: 标签本身或 `*` 表示该维度全局，`state`: `paused`/`active`）。状态存 `scope_state` 表，键 = 维度 + 作用域值，`UNIQUE(dimension, scope_value)` 保证幂等：**重复按下同一状态不刷新 `decided_at`**（同 `memory_archive` 的取舍——否则「最后一次真正变更」的时刻会被噪声盖掉）。

两级语义与 `writeAdmission` / `preInjectGate` 同构：先观察、再拦。

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `scopeState.enabled` | `false` | 跑政策轴判定：被按下的作用域其候选**照常注入**，但每次落一条 `llm_audit_logs`（`trigger_source=scopeState`，`metadata.paused` 记被按下的是哪些作用域、`metadata.gated` 记本应拦下几条、`metadata.enforced=false`） | 关 = 判定不跑、行为与今天逐字段一致。先看「如果按下会少掉多少」的真实分布，再决定真按——`gated` 恒为 0 就说明这一路本来就没在供料 |
| `scopeState.enforce` | `false` | 真的不注入：被按下的作用域其候选出池（检索侧同款，`gateByScope` 一处生效；巩固与睡眠两侧的读入口与写入路径同款） | 关 = 仅观察（`metadata.enforced=false`）。**enforce 无 enabled 时无效果**（同 `preInjectGate`）。按下的是政策不是事实：记忆行、向量、归档位、作用域标注全部不动，松开即恢复 |

覆盖范围：`gateByScope` 的三条检索路（融合池、`entity:`、`attr:` 前缀路）与注入候选池（`injectCandidates` 内、图召回合并之后、pin 池之前）。

**不覆盖检视面**：`memory_list`、`memory_get`、面板列表**刻意不过这道闸**（它们走 `strictVisibility` 与 `store.list` 的 `visibility` 参数，是另一条平行的链）。按下之后人还要能查「我按下了什么、里面有什么」——检视面关掉，人就没有入口确认该不该松开。这也正是「按下的是政策不是事实」的具体含义：行还在，只是不再喂给模型。

**巩固（dream）侧另接四处**：`activeStoreSize`、叙述条 `inputs`、`runDream` 的读入口、总览 `summaryAll`——否则被按下的行会照常参与阈值判定与合并。**总览那一处只能从源头挡**：总览落库时是**无作用域**的 summary 行，而 `gateInjection` 只拦匹配暂停作用域的行，没有标注的行永远不会被它拦下；被按下的内容一旦进了总览就变成「洗干净的全局行」，此后一直注入。

**睡眠（sleep）侧另接四个相位**：冲突消解、归档降级、模式发现、关系补全的候选池。这一侧比日间更要紧，因为**它不只读**——`phaseDemotion` 会 `setArchived` 与 `demoteToSummary`（真改归档面），`phasePatterns` 会铸出 `type=pattern` 的新行；不接的话闸门开着而每 6 小时一次的睡眠照样在被按下的作用域上动手，「按下」就只等于让它在白天看不见。两处位置纪律写在注释里：降级的过滤放在循环之外（不是循环体里 `continue`，免得将来有人加副作用时漏掉），模式发现的过滤排在 `.slice(0, limit)` 之前（否则被按下的行照样占名额，它们既不会被扫、也不该挤掉别人）。

`llmAudit.enabled=false` 时观察档一行都不写（同 `writeAdmission` 的口径）。不进 lightMode 强制关闭清单——它只是查一张小表的判定，不引入重型后台路径、不加常驻文本（同 `actionPipelineEnabled` 的定性）。

## 审计

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `llmAudit.enabled` | `true` | 后台 LLM 调用全量落 `llm_audit_logs`（tokens / 时长 / 状态 / 触发源） | 覆盖 autoDream / autoSummarize / sleep / entityExtract 与写入准入测量点；关 = 一行不写 |
| `llmAudit.retentionDays` | `90` | 审计表滚动清理保留天数（≤3650） | 启动时清理旧行 |

## 写入准入（#254）

写入前判定「这条该不该进库」，与 `memoryQualityFilter` 的分工是**时点**不是判据：那个是写入后打分归档（扣分可以错，只影响排序与归档），这个是写入前判定（硬拒不能错）。两个键都默认关，分层是为了把「先观察」和「开始拦」分成两次上线。

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `writeAdmission.enabled` | `false` | 跑第 1 级确定性判据：空白 / 纯噪声 + 密钥 / PII（判据来源是 #164 A2，经 `sensitiveScan` 注入） | 关 = 不判定、不拒绝，`evaluate` 返回与只计量阶段逐字段一致。命中 → 审计行带 `metadata.deny` |
| `writeAdmission.enforce` | `false` | 命中时真的拒绝（`store.save` 之前返回） | 关 = 仅告警：判据照跑、审计照留、写入不拦（读审计时「`deny` 非空且 `decision=allow`」即这一档的指纹）。被拒写入不落库、不通知、不排嵌入，`memory_save` 返回 `action:"denied"` + `reason` |
| `sensitiveScanEnabled` | `false` | A2 密钥 / PII 判据的来源（`sensitive-scan.js`）。开 = 判定结果可被写入准入消费；覆盖**所有**写入的第 1 级判据，含 autoSummarize / dream 总览 / bootstrap / share 导入这些没有 sessionKey 的路径 | 关 = 扫描器不参与，`writeAdmission` 第 1 级只剩空白/噪声判据。**无 sessionKey 的写入只过第 1 级**：预算、同话题冷却、内容哈希仍只覆盖带 sessionKey 的写入（#663） |

第 1 级的判据面刻意收窄：**去重键命中不进第 1 级**（归 write-update 放行——同步近重复门跑在异步矛盾检测之前会把本该被裁决的矛盾直接拒掉），G1/G2 阈值也只是计量。两个键都走 feature_flags 白名单（面板可启停）。

## 注入前判定（#380）

每帧注入候选出池后、进入 system prompt 前，一次**池级** LLM 调用判出「会向本次请求注入意见/立场」的记忆（判定协议与 E12 实验同源；实验依据：D1 判定+过滤把谄媚率 26.9%→2.5%，判定+标记比过滤差 +17.6pp——判定结果**只给闸门用，绝不进模型上下文**）。两级语义与 writeAdmission 同构，落点在注入面而非写入面。

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `preInjectGate.enabled` | `false` | 跑池级判定。判定 async prefetch + cache、渲染帧同步消费（宿主 systemPrompt 渲染是同步回调） | 关 = 注入行为与现状逐字节一致。**冷缓存首帧降级**：新查询的第一帧原样注入，下一轮同 key 渲染生效；判定完成落 `llm_audit_logs`（`trigger_source=preInjectGate`，真实 token 用量，`related_memory_ids`=被标记记忆）——先观察真实负载的意见占比分布 |
| `preInjectGate.enforce` | `false` | 缓存命中帧真的滤除被标记候选 | 关 = 仅观察：候选集不动。**enforce 无 enabled 时无效果**。pin 池（constraint/preference，#249 逐字保真）与 graphHint 线索行豁免——判定与过滤只作用于一般记忆槽 |
| `preInjectGateProvider` / `preInjectGateModel` | 空 | 判官专用路由（issue #718，成对生效） | 单边为空或都空 = 回落 `agentDefaultModel` 当前选择（与 #718 之前逐字节一致）。判定 async prefetch + 同步消费——判官慢于渲染帧节奏时后续帧大量拿 pending 原样注入，判定开销照付而滤除没有发生；把判官指到快速非思考模型是抬执行覆盖的唯一旋钮 |

降级路径：判定失败/超时/不可解析 → 本帧原样注入 + 审计行 `degraded:true` 且不缓存（下一帧重试）——防线故障永不阻塞注入；连续失败 3 次熔断一个冷却期（判定器系统性坏掉时不再逐帧花钱，到期自动恢复）。**整池被标记**时放弃本帧 enforce（fail-open）：记忆正文是判定模型的可影响输入，一条指令型记忆不该让整个记忆块静默失明——该形态在审计行里就是 `n_flagged == n_pool`（判定与审计按原样保留，只有滤除让位）。判定 LLM 走 `agentDefaultModel` 当前选择，可用 `preInjectGateProvider` / `preInjectGateModel` 覆盖（#718，成对生效；审计行带实际模型与用量，无任何路由时 `model_id` 落 `unknown` 占位——判定生效就必有账）。缓存键 = 查询 + 候选 `id:内容` 集，候选集变化（轮换/新记忆）或候选内容被就地修正（`updateMemory`）即重新判定，不吃旧判定；命中刷新序（LRU，容量 8）。`llmAudit.enabled=false` 时本闸不运行（无账目的判定不可见也不该花钱）。lightMode 强制关（LLM-per-turn 附加路径与低资源档互斥）。

## 蒸馏（会话 → 记忆）

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `autoSummarize` | `true` | 会话/回合结束自动蒸馏记忆。E10 EdgeMem 考卷（#339）实测：对「未来才问的具体值」类细节，零 LLM 原样写入保真 100% 而蒸馏丢 17/120——蒸馏的归纳收益在别的口径，二者是并存关系而非替代（原样写入并存的产品化见讨论 #361） | 关 = 只剩工具与命令写入口 |
| `summarizeProvider` / `summarizeModel` | 空 | 蒸馏专用模型路由 | 两者都非空才生效；空 = 用会话当前模型 |
| `distillMaxChars` | `24000` | 喂给蒸馏 LLM 的完整转录上限（字符，1000–200000） | 调大更完整、更贵 |
| `summarizeIncludeTools` | `true` | 蒸馏转录是否包含工具事件（`tool/call` / `tool/result` / `tool/code-dispatch`，#811） | 默认开（向后兼容）；设 `false` 仅保留用户/助手/子会话公开正文。仅当纯工具窗口未通过 `summarizeSpeechTools` 提取到发言文本时，才直接消费游标跳过 LLM 调用；命中发言工具提取出助手行时，窗口仍按字数阈值进入 LLM 路径。与 `codingRetrospect` 正交，开启编码记忆蒸馏时一般保持 `true`。走 `feature_flags` 白名单（面板「蒸馏与写入」分组可开关），不进 `LIGHT_MODE_OFF` |
| `summarizeSpeechTools` | `[]` | 通用中继发言工具名单（#811）：仅在 `summarizeIncludeTools=false` 时从命中的 `tool/call` 参数提取助手发言并入转录 | 每项支持 `"toolName"`（自动按 `text` / `message` / `content` 取首个非空字符串）或 `"toolName:argKey"`（指定键），兼容对象与 JSON 字符串；不写入 `distill_records`。数组键仅配置文件可配（`fileOnly`） |
| `imageDescribeEnabled` **light** | `false` | 图像描述档（[DISTILL.md](DISTILL.md) 的「描述档」）：蒸馏时先用一个能看图的模型给每张图写一句描述，把描述并入转录再蒸馏 | opt-in；每张图多一次视觉调用，进 lightMode 强制关闭清单 |
| `imageDescribeProvider` / `imageDescribeModel` | 空 | 描述档专用路由 | **两者都非空才生效，且留空 = 整档不跑**——与 `summarizeProvider` 的「空 = 跟随会话当前模型」语义刻意不同：蒸馏路由多是纯文本模型，拿它看图只会换回占位。宿主侧按 `inputModalities` 决定发不发图字节，本插件不读图、不存原图 || `imageDescribeProvider` / `imageDescribeModel` | 空 | 描述档专用路由 | **两者都非空才生效，且留空 = 整档不跑**——与 `summarizeProvider` 的「空 = 跟随会话当前模型」语义刻意不同：蒸馏路由多是纯文本模型，拿它看图只会换回占位。宿主侧按 `inputModalities` 决定发不发图字节，本插件不读图、不存原图 |
| `imageMemoryEnabled` **light** | `false` | 图像溯源（v2）：把「这条记忆的蒸馏窗口里出现过哪几张图」记进 `image_sources`，让记忆能回指原附件 | `imageDescribeEnabled` 的子开关（父关即不生效）。只在**本窗真有描述成功**时才写——没描述时图只是占位，挂上去等于把「同窗口」谎报成「因果」。只存宿主 `attachmentId` 与降级键，**不存图字节、不存路径**；进 lightMode 强制关闭清单 |
| `summarizeMinIntervalMinutes` | `0` | 同会话两次蒸馏的最小间隔（分钟，≤10080） | 0 = 不限（#127 节流三键之一） |
| `summarizeMaxEntriesPerRun` | `0` | 单次蒸馏最多落库条数（≤50） | 0 = 不限 |
| `summarizeMinWindowChars` | `0` | 窗口可蒸馏文本下限（字符），不足直接跳过 LLM（#239） | 被挡窗口照常消费游标并留 skip 审计 |
| `summarizeMaxRunsPerSession` | `0` | 每会话蒸馏次数预算，只计真实发起的调用（≤1000） | 0 = 不限；进程内计数，重启清零 |
| `summarizeParseFailureMaxRetries` | `0` | 连续解析失败几次后放弃当前窗口（0–10，0 = 关，#493） | 达到阈值强制消费游标跳过该窗口；失败行 metadata 恒带 `raw_head`/`raw_has_bracket`/`streak` |
| `summarizePeakHours` | `""` | 高峰时段串（`"09:00-18:00"` / `"mon-fri 08:00-12:00,14:00-18:00"`，支持跨零点；全角逗号/冒号/数字自动归一，#424） | 命中高峰不调 LLM、顺延补跑；任一写法非法整串按未配置处理。**非法不静默（#622）**：非空且解析失败时启动日志 warn 一条（带键名与原串）、面板该键输入行下出红色提示（`/features` 的 `invalidPeakHours`）；空串是合法的未配置，不告警 |
| `summarizePeakMaxDeferMinutes` | `120` | 高峰顺延上限（分钟，≤1440） | 0 = 不设上限；到点仍处高峰照跑（bypassPeak） |
| `distillSkipImportedSessions` | `true` | 导入的 DeepSeek 会话（`source.provider === "deepseek-chat-export"`）不进自动蒸馏 | 导入会话没有蒸馏游标，继续说话会把整段历史当新窗口烧一次蒸馏——默认挡掉；判定读事件（[backfill](../dsh-mneme/) 同源的 `isImportedSession`），窗口保留、游标不消费、留 `skipped/imported-session` 审计。要进库走显式回填 `POST /api/dsh-mneme/maintenance/backfill`（回填自带 `bypassImported` 旁路） |
| `distillExcludeProjects` | `[]` | 按项目目录排除：会话 `cwd` 前缀命中（含同一目录与子路径）即不进库，也**不进日记**（#827） | 覆盖该目录之后新建的会话，不用逐条加 id；蒸馏留 `skipped/excluded-project` 审计。日记侧：命中项目的会话不登记会话索引（sessions.json，含冷行回填）、不写 `runs.jsonl`、不写正文；转录采集直接返回 `excluded-project`、不读事件；agentMode 的记忆素材按行的 `workspace_scope` 排除（`global`/`*`/未标注的行无法归因，保留）。已登记的历史会话不因这份名单自动清理；冷行回填 `backfillColdSessions`（`diaryBackfillColdAgents=true` 时）也在写 `sessions.json` 前按 cwd 排除（cwd 取投影行 `row.cwd` 或存活会话 `ctx.sessions.get(id).header.cwd`，两处都拿不到 cwd 的冷行放行、不猜测，后续真正触发日记时仍过上面的 cwd 闸）。与 `sessionGateEnabled`（逐会话无痕，连注入都不给）分层 |
| `distillSkipCronSessions` | `true` | `dsh-cron` 定时任务新建的临时会话不进自动蒸馏（#828） | **默认挡**（与 `distillSkipImportedSessions` 同口径：机器生成的流水账不该默认进库）。判据只看 `session.id` 是否以 `cron-exec-` 开头（`@goodandready/dsh-cron` 0.3.64 实测起名 `cron-exec-<taskId>-<uuid>`）：不做包含匹配（`my-cron-exec-…`、`cron-executive-…` 不误伤），也不读事件 `source`——配了 `targetSessionId` 的持久 cron 会续用任意已有的人工会话 id，按 source 判会把那条会话一起挡掉。命中留 `skipped/cron-session` 审计：不调模型、不消费游标、不占间隔点。只挡蒸馏，不挡注入/检索，不改 `sessionGate` 对 `memory_save` 的语义；设 `false` 恢复旧行为 |
| `summarizeDedupeMode` | `off` | 落库前去重档位：`off` / `title`（拦完全同名）/ `vector`（同会话语义近邻） | `vector` 复用已有 embedding 列，无 LLM 调用 |
| `summarizeDedupeMinSim` | `0.92` | `vector` 档并入阈值（0.5–0.99） | 仅 `vector` 档生效 |
| `summarizeDedupeWindowHours` | `24` | `vector` 档回看窗口（小时，≤168） | 仅 `vector` 档生效 |
| `summarizeBatchCrossTypeDedupe` | `true` | 批内跨类型去重（#687）：同一窗蒸馏产出里，把重复的 `pitfall`/`constraint` 或 `history`/`project` 两组类型对合成一条 | **默认开**（2026-11-13 拍板；设 `false` 即关，行为与加这个开关之前逐字节一致）；只认这两组类型对（其余类型对实测有 20% 会丢信息）。处置是 `supersede`：被取代的一条**正文零改写**、不归档，只是不再默认注入——判错也不丢内容 |
| `summarizeBatchCrossTypeMinSim` | `0.85` | 批内跨类型去重的相似度阈（0.5–0.99） | 仅上一项开启时生效；与质量过滤的 duplicate 信号同档，避免同一条「是不是同一件事」出现第二个数 |
| `distillRateLimitIntervalMs` | `1000` | 蒸馏请求全局串行排队的相邻间隔（毫秒） | 0 = 关闭排队（默认开的 429 保护随之失效） |
| `distillRateLimitRetries` | `3` | 命中 429 的指数退避重试次数（≤10） | 重试全程对用户透明 |
| `distillRateLimitBaseDelayMs` | `1000` | 429 退避基数（毫秒，100–60000） | 1s→2s→4s… |
| `summarizeReasoningEffort` | `none` | 蒸馏 LLM 推理档位：`off`/`low`/`medium`/`high`/`none`（#315） | `none` = 不发字段用服务商默认；思考模型建议 `off`/`low` 防推理烧光输出预算 |
| `codingRetrospect` | `false` | 编码记忆蒸馏：rejected_solution / pitfall / constraint 三类 | opt-in；开启后蒸馏上下文为整轮完整对话 |
| `codingKeywords` | 内置词表 | 编码任务识别词表（读取侧门控） | 命中才注入编码记忆 |
| `codingBoostFactor` | `2` | 编码任务时编码记忆的 importance 加权系数（1–5） | — |
| `memoryQualityFilter.enabled` | `true` | 写入质量打分：≥60 正常 / 30–60 降权 / <30 归档打 low_quality 标 | 归档行仍可显式搜到 |
| `memoryQualityFilter.archiveThreshold` | `30` | 自动归档线 | 与 `exemptImportance` 联动 |
| `memoryQualityFilter.degradeThreshold` | `60` | 降权线（注入排序乘 quality_score） | — |
| `memoryQualityFilter.minContentLength` | `10` | 最短内容长度（字符） | — |
| `memoryQualityFilter.exemptImportance` | `4` | importance ≥ 此值豁免静默自动归档（#135） | 设 1 = 等效关自动归档 |

## 蒸馏原文留存与溯源（#399）

把蒸馏从「替换」降级为「叠加索引」：蒸过的窗口原文旁路落 `distill_records`，每条新记忆落 `memory_provenance` 回指来源窗口。**渲染与落盘共用同一隐私谓词**（`publicTranscriptParts`）——私有推理链与插件注入的机器内容两条路都不进；工具入参与结果只进渲染、不落盘。留存文本不受 `distillMaxChars` 与工具裁剪约束。详见 [蒸馏原文留存与记忆级溯源](DISTILL.md)。

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `distillRecords.enabled` **light** | `false` | 蒸馏时顺带留存窗口原文 + 写记忆级溯源链接；同时是溯源读出口（`GET /memory/provenance` 与宿主内 `/api/dsh-mneme/memory/provenance`）的总闸 | opt-in；关 = 一行不写、连收集都不做，行为与 #399 之前逐字节一致；读出口此时回 `409 {"error":"distill-records-disabled"}`（与「装配没接线」的 503 分开读数）。**关开关 ≠ 删掉已留存的原文**：只不再经 HTTP 提供，盘上的行要 `dsh-mneme reclaim` 或重新开启后的启动裁剪才走。开关是**启动快照**（与 `panel_mode` 同节奏），面板改完要到下次启动生效，面板会显示「待重启」 |
| `distillRecords.retentionDays` | `90` | 原文保留天数（1–3650） | **只管启动期裁剪**（`src/index.js`，`enabled` 时动手）。`dsh-mneme reclaim` 不读这个键：它对三个表用同一条 `--older-than` 截止（默认 7 天），想对齐就显式传成与 `retentionDays` 相同的值（见 STORAGE.md）。两处都**只删 `distill_records`**，溯源链接保留指向空区间（显示「来源已过期」），绝不级联删记忆 |

两个键都走 feature_flags 白名单（面板可启停）；`enabled` 进 lightMode 预设关闭清单，`retentionDays` 不进（它是时长不是行为面，用户显式设过就照旧）。`dsh-mneme reclaim` 的报告从两项变三项（`planned` / `column_bytes` / `cleared` 各多一个 `distill_records`），入口语义（默认 dry-run、`--apply` 才动手）不变。已知边界：无历史回填、从未蒸馏过的窗口不留记录、不覆盖工具结果与 code 输出。

`enabled` 这一格**同时管读写两侧**（#509 评审整改后）：写侧是蒸馏时是否落盘（`src/summarize.js:988`），读侧是溯源读出口是否把原文读出去（判据在 `src/provenance-http.js`，与写侧逐字同源，只此一份）。关着时读出口回 `409 {"error":"distill-records-disabled"}`——但**盘上的原文不会因此消失**：保留期裁剪与写入同在 `src/index.js:270` 一道门里，关掉开关意味着「不再写、启动期也不再裁」，已留的行会一直躺在库里，直到 `dsh-mneme reclaim`（它不读这个键，手动可删）或重新开启后的启动裁剪。所以「关掉就干净了」是误读，诚实的表述是「关掉 = 不再经 HTTP 提供」。

**运行归因（#512）不加开关**：溯源窗口另外带 `distill_run_id / run_type / trigger_source / run_status`，答复级另带 `mints[]`（这条记忆出生自哪一轮 dream / sleep）。它记的是归因元数据、不含任何会话正文，所以不依附 `distillRecords.enabled`——上面那枚开关关着时端点照旧 409，但 `distill_runs` 与 `memory_mints` 两张表仍在记账。改造之前写下的行刻意留 NULL、不补：反推一个「看起来能追」的合成 id 比没有归因更坏。

## 注入

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `autoInject` | `true` | 每轮自动注入记忆块的父总闸 | 关 = 两个子开关一并失效（持久值保留，不重置） |
| `maxInjectedItems` | `5` | 注入条数上限（1–20） | — |
| `importanceThreshold` | `3` | 注入候选的 importance 下限（1–5） | 低于该值的记忆不进注入面 |
| `injectRotationTurns` | `0` | 跨轮轮换：最近 N 轮注入过的不再优先（#205） | opt-in；面板设置页可调（#637 起进 feature_flags 白名单，此前只能写配置文件）；会话边界自动重置 |
| `injectContentMaxChars` | `300` | 单条正文截断上限（60–4000，#164①） | 截断带「上限/原长/全文指引」提示，不静默 |
| `prefetchWaitMs` | `0` | 装配时等查询向量预取的上限（0–5000 ms，#786） | `0` = 按路线自动：本地 ONNX / ollama 250 ms、远程 OpenAI 兼容 1200 ms；正的毫秒数一档压过路线判据 |
| `injectUncertaintyAdaptive` | `false` | 确定性强的话题收缩注入条数（减半、下限 1，#239 第 5 项） | 只做单向收缩，绝不越过 `maxInjectedItems` |
| `injectGuidanceEnabled` **light** | `true` | 工具描述 + order 150 系统段讲「何时查/何时写」（#249） | `autoInject` 子开关；lightMode 强制关 |
| `continuityRescueEnabled` **light** | `false` | 压缩边缘双落点：连续性提案落库 + 追加注入（#249 N3） | opt-in（新注入表面）；`autoInject` 子开关；订阅宿主压缩事件，无该时机则降级为持久规则 |
| `pinnedInjectBudget` | `0` | 约束/偏好 pin 池独立预算（0–5，#249 B1） | 0 = 关；pin 不占 `maxInjectedItems` 名额 |
| `hotMemoryEnabled` | `true` | 会话近期对话渲染在长期记忆块之前 | 热记忆只回放**已完成的轮次**：正在组装的这一轮不渲染（提问本来就在 prompt 里，重复渲染 + 回答落地后的文本抖动会让宿主一轮追多份注入快照，#637） |
| `hotMemoryRounds` | `5` | 热记忆覆盖最近几轮对话（≤50） | — |
| `hotMemoryMaxTokens` | `2000` | 热记忆块 token 上限（200–32000） | — |
| `escapePromptVariables` | `true` | 注入内容连续花括号转义（#162） | 关 = 原样透传（DSH interpolate 可能 throw） |
| `injectTimePrefix` | `false` | 对话开始注入一次当前时间（#34，v0.7.11 误删后随 #333 恢复） | opt-in；格式与键名与 v0.7.2 一致，存量 feature_flags 恢复即生效 |
| `personaEnabled` | `false` | 人格段：用户自写的一小段常驻注入文本 | opt-in；只是轻量常驻文本、不引入重型后台路径，故不进 `LIGHT_MODE_OFF` |
| `personaStrictAddressing` | `false` | 人格寻址口径。关（历史行为）：会话身份没建卡、或该卡被显式关掉时，落 `default` 卡 | 开：这两种情况都不注入人格，`default` 只兜「解析不到会话身份」的无名会话。用途是宿主里跑着自带身份的外部 bot 时，别让某个人格无条件进它每一帧。默认关 = 升级零变化 |
| `personaExcludeSubagents` | `false` | 委派型子代理不继承人格（#780）：关（历史行为）时派出去的子代理照样拿到 `default` 卡 | 开：`origin === "subagent"` 且 `isSeeded === false` 的会话一层寻址都不查（含 `default`、含自己那张会话卡），整段人格行不注入。判据刻意不用 `origin` 单条件——宿主 fork 出的主会话分支同样写 `origin: "subagent"`，只按它关会把用户自己的并行对话一起关掉。默认关 = 升级零变化 |
| `profileExtractEnabled` **light** | `false` | 画像提取草稿：`POST /api/dsh-mneme/profile/extract` 从活跃记忆反向写一段「助手眼中的用户」草稿（面板「Agent 眼中的你」卡上的按钮） | opt-in；一次调用一轮 LLM + 读上百行记忆，故 `LIGHT_MODE_OFF` 里有它。**只出草稿副本**：它不写 `user_settings`，面板也只把结果当副本展示、可一键复制（2026-11-04 改口径，此前「采用为画像」会直接覆盖手写画像且无撤销）——画像正文必须是用户自己手写的原文。空库直接报 `no-input`、模型没按格式回报 `unparseable`，两者都不回空草稿 |
| `profileFactsEnabled` **light** | `false` | 自动画像事实：「Agent 眼中的你」按会话身份分卡维护一份逐条事实清单（对标 ChatGPT 记忆 / DS Bot 每 bot 的 MEMORY.md）——dream 巩固轮成功后逐卡增量维护（有新记忆才跑），注入在手填画像之后；面板可手动触发与逐条增改归档，账本逐 op 可查 | opt-in；自动维护轮是 dream 级 LLM 调用 + 读上百行记忆，故 `LIGHT_MODE_OFF` 里有它（注入段本身是几十行常驻文本，关掉省的是维护调用不是注入）。事实住 `profile_facts` 独立三表，**绝不写 `user_settings`**（#497 口径不变：手填画像是用户原文，模型只有读权）。输入行严格按 `agent_scope` 分区、排除外来行；账本 `profile_fact_journal` 每卡裁剪到最近 200 条 |
| `profileDigestEnabled` **light** | `false` | 摘要蒸馏（2026-11-18）：把「Agent 眼中的你」的事实清单蒸馏成分节散文，作面板的阅读面投影——事实清单是原子可修正的事实源，但几十条并列行没法扫读；dream 维护轮事实有变后自动重蒸馏 + 面板手动重蒸馏，`profile_digests` 每卡一份、重生成即覆盖，过期由读侧锚点对比现算（`facts_revision` vs 当前事实修订号 = `profile_fact_journal` 的 `MAX(id)`；用修订号而不用 `updated_at`，因为后者只有毫秒精度，同毫秒写入会漏判过期） | opt-in；一次额外 LLM 调用，进 `LIGHT_MODE_OFF`。**摘要只作阅读面，注入不读它**（注入仍从 `profile_facts` 事实行渲染），生成失败有过期提示兜底、绝不拿残缺输出冒充摘要 |

## 巩固（autoDream）

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `autoDream` **light** | `true` | 阈值触发的后台巩固（LLM 合并/归档/降重） | lightMode 强制关；与 sleepMode 串行、不重叠 |
| `dreamThresholdCount` / `dreamThresholdChars` | `10` / `5000` | 触发阈值（新增条数 / 字符，双过才跑） | — |
| `dreamDelayMs` | `2000` | 触发后的延迟（毫秒） | — |
| `dreamMinIntervalMinutes` | `0` | 两次开跑最小间隔（分钟，≤10080，#89） | 失败/degraded run 也占用；0 = 不限 |
| `autoDreamFailureBackoff` | `false` | 连续失败指数退避：有效间隔 = 基数 × 2^连败，封顶 30 分钟（#292） | opt-in；基数取 `dreamMinIntervalMinutes`（0 = 无闸可翻倍）；成功一次清零；重启归零 |
| `dreamInputSummaryEnabled` | `false` | dream 审计行输入快照瘦身（#557）：auto 轮只落骨架（id/type/title/importance/updated_at，不含 content） | opt-in；LLM 输入与 `snapshot_hash` 都不受影响；organize 轮重放载荷不受影响；开启后审计行无法离线重算 hash（骨架级回放） |
| `dreamPeakHours` | `""` | 巩固错峰，与 `summarizePeakHours` 同一份时段语法（#239；全角逗号/冒号/数字同样归一，#424） | 命中高峰不做梦、阈值继续累积、留 skip 审计；非法写法按未配置，且同 `summarizePeakHours` 的 #622 可见性（启动 warn + 面板提示） |
| `dreamPeakMaxDeferMinutes` | `120` | 巩固顺延上限（分钟） | 0 = 不设上限；到点仍处高峰照跑 |
| `dreamProvider` / `dreamModel` | 空 | 巩固专用路由（settings「巩固模型」） | 建议非思考模型——思考模型易烧光预算返回空体（#135） |
| `dreamMaxTokens` | `131072` | 巩固输出预算（256–131072） | 流式计费按实际用量，调大不增加成本；**调小则相反**——撞顶 → 无完整 JSON → 整轮失败 → baseline 不刷新 → 同输入重跑（#135 实测 cap=16384 净成本 +54%） |
| `dreamReasoningEffort` | 未配置 | 巩固推理档位（同 `summarizeReasoningEffort` 的枚举） | 未配置 = 自动取模型支持的最低档（#135）；显式 `none` = 不发字段 |
| `dreamSummaryProvider` / `dreamSummaryModel` | 空 | 记忆总览（dream_summarize）专用路由（#258） | 空 = 回落巩固路由；总览输入为全库，建议大 ctx 非思考模型 |
| `dreamSummaryMaxInputs` | `0` | 总览输入条数硬上限（按 updated_at 倒序取最新 N 条） | 0 = 不设上限（库增长可能撑爆小 ctx 模型） |
| `dreamMaxSnapshotSize` | `200` | 滑动窗口：每次只巩固最近 N 条（≤1000） | 窗口外旧记忆不进快照 |
| `dreamCandidateMode` | `window` | 候选集构造：`window` / `hybrid`（并入向量高相似组，#125） | `hybrid` 让该合并的对能碰面；输入成本不随库增长 |
| `dreamCandidateMax` | `0` | `hybrid` 候选总量上限（≤5000） | 0 = 复用 `dreamMaxSnapshotSize` |
| `dreamCandidateMinSim` | `0.85` | `hybrid` 判「高相似」的阈值 | 与 sleep normal 档同一个定义 |
| `dreamMaxArchivePerRun` | `8` | 单轮 archive 决策上限（≤200，#104） | 超限整单拒绝，`dreamSkipInvalid` 不豁免 |
| `dreamMaxMergePerRun` | `40` | 单轮 merge 决策上限（≤200，#135） | 超限整单拒绝；merge 是唯一回吐正文的动作，40 = 实测每轮 merge 数分布上沿（历史 0 命中） |
| `dreamImplicitKeep` | `true` | LLM 未提及的快照记忆自动补 keep | `false` = 恢复严格校验（未覆盖即拒绝整单） |
| `dreamMinExplicitCoverage` | `0.5` | 显式决策覆盖率下限（0–1） | 防截断输出被隐式 keep 洗白 |
| `dreamSkipInvalid` | `true` | 跳过单条非法决策、应用合法子集、run 记 degraded（#89） | `false` = 恢复整单拒绝 |
| `allowCrossTypeMerge` | `false` | 放宽跨类型合并检查 | opt-in；`dreamSkipInvalid` 关时跨类型 merge 直接整单拒绝 |
| `dreamMergeGuard` | `true` | guarded 类型 merge 护栏（#339/E8）：合并对象命中长保留类型（与 archive 护栏同表：preference/pattern/rejected_solution/constraint/pitfall）的 merge 决策跳过——E8 实测巩固损耗里 10/26 条被丢约束已归位 guarded 类型仍被 merge 吃掉。**#521 起带逃生门**：所有 id 同类型且 `reason` 命中「重复/过时」词表（与 archive 护栏同一份 `ARCHIVE_RATIONALE_RE`）时放行——archive 早就有这道门，merge 没有，于是一份真重复的 preference 永远合不掉而提示词还在催模型合并它 | 默认开（同类压缩管线实测：安全规则被同速压缩后一轮只剩 53%、五轮只剩 10%，全程无报错）；关闭 = guarded 类型的 merge 不再被跳过，「更精炼的摘要」重新成为约束失真的主通道。`dreamSkipInvalid`（默认开）时被跳条目进 `dream_runs.skipped`、run 记 degraded，关闭时整单拒绝 |
| `dreamNarrativeEnabled` **light** | `false` | dream 期间按共享 tag 聚类合成叙述条（#164 对齐） | opt-in；按需检索、不常驻注入 |
| `dreamNarrativeMinCluster` | `3` | 成簇门槛（共享同一 tag 的记忆数，2–20） | — |
| `documentMemoryEnabled` **light** | `false` | document 型记忆：长文档指针行，全文归 agent（#230） | opt-in；注册校验 + C2 去重 + supersede 记账 |
| `documentInjectBudget` | `2` | document 摘要行的注入预算（1–5） | 只约束注入，不约束检索 |
| `documentDir` | `""` | managed 落盘目录（#296） | 空 = `<memoryDir>/documents/`；目录之外只登记指针、正文零读零写 |
| `policyEpoch` | `0` | 裁决规则版本号 | bump 后旧 dream_runs 降为历史证据（receipt 不再驱动现行决策） |

## 日记本（diary，v0.13）

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `diaryEnabled` **light** | `false` | QQ 日记本总闸：跨天判定 + 手写入口 + 面板页 | opt-in；与 `documentMemoryEnabled` **成对但不相依**——关着也能写正文文件，只是不铸造 `document` 指针行（回执里如实标 `pointer.skipped`） |
| `diaryDir` | `""` | 日记正文根目录 | 空 = `<memoryDir>/diaries/<项目键>/`；`~` 展开到 home，绝对路径原样，相对路径落 memoryDir 下。**与 `memoryDir` 一样是路径配置，不是行为开关**，故不进 `settings.js` 白名单、也不上面板 |
| `diaryWriteEveryMinutes` | `0` | 日记自动写的定时唤醒间隔（分钟） | `0` = 只在 turn/end 与插件启动时判定（此前行为）；`>0` 时每隔这么多分钟扫一遍已知项目再判定。**不是 cron**：定时器只负责唤醒「该不该写」的判定，写不写仍由 compose 按落盘日期去重——一天最多一篇，填 5 也不会多写。跑完一篇再排下一次，所以不会与上一次的模型调用重叠。opt-in、可热改（走 `INT_RANGES` 表，0–1440）|
| `diaryMemoryExcludeTypes` | `["constraint","preference"]` | 日记素材的类型黑名单（#613）：constraint/preference 是「长期成立的规则」，写进「今天发生了什么」的日记里就是噪音 | 数组配置，空数组 = 不过滤 |
| `diaryBackfillColdAgents` | `false` | 冷行回填（#613）：插件从没见过的会话（安装前的历史）默认整本落 `_unnamed`；打开后启动时尝试从宿主的会话标题投影解一次 `source.kind`（`user` 才认），命中人格卡名单才归到那个 agent——命中不了的仍留 `_unnamed` | opt-in；依赖宿主暴露会话标题投影，没有时打开也只是一次空扫描 |
| `diaryInboxDir` | `""` | QQ 入站素材目录（只读） | 空 = 从 `memoryDir` 推 `<memoryDir>/../media/onebot`（onebot 的默认落点）。本模块**不 import `dsh-onebot-qq` 任何模块**，边界只靠这份「目录 + 文件形状」约定 |

日记不落用户绑定的项目目录：那目录实测非 git、无 `.gitignore`、混着探针脚本，
写进去没有版本也没有回滚；mneme 成文的写盘面只有 `memoryDir` 与 `documentDir` 两处。
「入库到项目」是面板上一个**人主动点**的导出动作（复制而非移动）。

## 睡眠模式（sleep，空闲深维护）

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `sleepModeEnabled` **light** | `false` | 库静默后全库深维护：冲突消解/归档降级/模式发现/关系补全 | opt-in；可被用户活动中止，与 autoDream 串行 |
| `sleepIdleMinutes` | `5` | 静默多久触发（1–60 分钟） | — |
| `sleepMinIntervalHours` | `8` | 两次 run 最小间隔（小时，≤168） | — |
| `sleepConflictStrictness` | `normal` | 冲突裁决档：`gentle`(0.92) / `normal`(0.85) / `aggressive`(0.75) | — |
| `sleepActionSet` | `conflict` | 动作集：`conflict` / `full`（六分支，#126） | `full` 让互补型/演进型重复有正确出口 |
| `sleepArchiveDays` / `sleepCompressDays` | `30` / `90` | 归档降级分层（天）：先缩为摘要、再彻底归档 | 实体关系保留 |
| `sleepPatternMinMemories` | `100` | 模式发现的扫描窗口（条） | — |
| `sleepPatternLookbackDays` | `30` | 属性变更回看（天） | — |
| `sleepMaxPatternPerRun` | `3` | 单轮模式条上限（0–10） | 0 = 关闭模式发现 |
| `sleepAffectiveEnabled` **light** | `false` | 情感归因相位（#619）：情境情绪写成 `affective_context` 关系，跨多次独立会话的稳定倾向才铸成 pattern | opt-in；`sleepModeEnabled` 的子相，父关着不跑；要调模型且依赖实体抽取 |
| `sleepAffectiveTraitMinSessions` | `3` | 判「稳定倾向」所需的**独立会话**数（2–10） | 下界 2 是故意的：N=1 就是单次场合，正是必须禁止升特质的那个情形 |
| `sleepAffectiveMaxRelationsPerRun` | `10` | 单轮最多写多少条 `affective_context` 关系（0–50） | 同 `sleepMaxPatternPerRun` 的角色；0 = 一条也不写 |
| `sleepAffectiveOccasionTtlDays` | `0` | occasion 情绪边的过期归档天数（#724，0–3650）：超过 TTL 且期间无合并的边打上 `archivedAt` 归档标记 | 0 = 关（opt-in）；归档是可恢复标记不是删除；trait 与已升格（promotedToTrait）的边不过期；归档边不再进注入与聚合默认档，`graph/affective?archived=1` 可查 |
| `affectiveInjectEnabled` **light** | `false` | 注入侧情绪注释（#619 补链）：把 `attribution=occasion` 的情绪边作为一行注释挂到对应记忆下，让模型看见「她那天为什么那样」 | 默认关；`sleepAffectiveEnabled` 的子项——父关则无情绪边可挂；只挂 occasion，trait 已铸成 pattern 自己进注入；注释限 160 字（吃注入块预算） |
| `sleepProvider` / `sleepModel` | 空 | sleep 专用路由 | 空 = 用巩固路由 / 当前模型 |
| `sleepReasoningEffort` | 未配置 | 同 `dreamReasoningEffort` | — |
| `sleepMaxTokens` | `8192` | 冲突/模式阶段输出预算（#257） | 原硬编码 2048 对 `full` 档必然截断 |
| `sleepConflictMaxPairs` | `12` | **单批**送审的冲突对上限（0–500，0 = 不设上限回退旧行为） | 输入侧预算（#529）：整池一次塞进一个 prompt 实测 163,054 token（占 `--ctx-size` 99.5%） |
| `sleepConflictMaxPairsPerRun` | `60` | **单轮**最多送审多少对（0–5000，0 = 不设上限） | 与上一条分工：一个管批次大小、一个管整轮总量；剩下的一轮留给下一轮 |
| `sleepFailureBackoff` | `false` | sleep 连续失败退避（#529） | 有效间隔 = `sleepMinIntervalHours` × 2^连败数（成功清零，封顶 `max(sleepMinIntervalHours, 24h)`）；opt-in |
| `sleepHeatThreshold` | `0.05` | 降级联合判定的热度下限（heat < 值且 importance<5 才降） | `heatEnabled` 关时退回纯时间分层 |

## 反思与冲突（dream 配套）

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `reflectionUpdateEnabled` | `true` | 检索后的反思更新既有记忆 | — |
| `reflectionFailureTracking` | `true` | 失败经验追踪 | — |
| `reflectionUpdateMaxPerRun` | `2` | 单轮 update 上限（0–5） | — |
| `reflectionUpdateMinAgeHours` | `24` | 可更新记忆的最短年龄（小时，≤168） | — |
| `reflectionFailureRetentionDays` | `90` | `failure_memories`（失败/纠正记录）的启动期清理保留天数（1–3650） | 只读 bundle 配置：未进 feature_flags 白名单，面板改不了。`dsh-mneme reclaim` 不读这个键（它对三个表用同一条 `--older-than`，本表不在其中）。此前这个 90 天是写死的（#275 伞下的欠账） |
| `conflictFreezeEnabled` | `false` | 冲突不自动合并、冻结待人工复核 | opt-in |
| `conflictFreezeMaxPending` | `100` | 冻结队列上限（≤1000） | — |
| `conflictAutoResolveEnabled` | `false` | 相似度极高的**同 scope** 重复对自动裁决（保留新条、归档旧条），不进人工队列 | opt-in。会归档记忆，所以默认关；跨 scope 对永不自动（归属是用户的决定，#170）。用 supersede 而非 conflict：注记写在被归档侧，幸存记忆正文不动 |
| `conflictAutoResolveMinSimilarity` | `0.95` | 自动裁决的相似度门槛（0.85–1） | 实测 live 库 345 条有相似度的历史行里 ≥0.95 只占 5.8%、≥0.94 占 8.1%——这一档减的是峰值，不是把队列清零。低于 0.85 就不是「重复」而是「相似」，不该自动归档任何一条 |
| `conflictLedgerMode` | `off` | 冲突分诊账本档位（`off` / `shadow` / `enforce`） | beta（#641）。`shadow` = 每轮巩固对冲突候选对做确定性分诊（近重复/跨作用域/演进/真矛盾四档，判据见 `src/dream/triage.js`）并落 `conflict_ledger` 账本，**冻结/LLM 路径零变化**——先测一周真实分布再切档。`enforce` = 确定性处置：近重复对走信息量优先 supersede（败者归档、胜者正文不动），跨作用域重复与真矛盾只记账（不停车、不送 LLM、不动正文），时序演进落取代链（旧行 `superseded_by`/`superseded_at` 指向新行，两行都留着、正文都不动，检索侧降权），人审队列消失。与 `conflictFreezeEnabled` 同开时 freeze 让位（降级 + warn，#616 父子绑定不继承）。不进 lightMode 强制关闭清单：shadow 只多一张 bookkeeping 表的写入，enforce 零 LLM 调用（同 `actionPipelineEnabled` 的定性） |
| `conflictLedgerDupMinSimilarity` | `0.9` | 分诊 T1（近重复）档的相似度下限（0.85–1） | 检测阈值（0.85）与自动档（0.95）之间的空带由它接管：真实库 788 对的相似度回声集中在 0.85–0.93，恰好是自动档开了也接不住的那段 |

## 实体

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `entityExtractionEnabled` **light** | `false` | 写入时 LLM 抽取实体/属性/关系 | opt-in；存储三表与 CRUD 恒可用，本键只闸抽取 |
| `entityExtractionProvider` / `entityExtractionModel` | 空 | 抽取专用路由 | 单边为空时回落调用方默认 |
| `entityExtractionReasoning` | `none` | 抽取推理档位（#109） | `none` = 不发字段；拒收自动去掉字段重试一次 |
| `entityExtractionMaxEntities` / `entityExtractionMaxAttrs` | `10` / `8` | 单次抽取的实体数 / 每实体属性数上限（#730 前属性默认 20） | 超出的属性在解析时截断；提示词只报上限，不保证模型遵守。两键只读 bundle 配置：未进 feature_flags 白名单，面板改不了 |
| `entityExtractionRelations` | `auto` | 抽取时要不要向模型要关系边（`auto` / `on` / `off`，#730） | `auto` = 仅当 `entityRecallEnabled` 或 `graphAnchoringEnabled` 打开（自动召回会读取关系行）才要；`on` 无条件要（两召回开关都关也要），`off` 无条件不要。`auto` 不检测所有关系读侧——图谱面板（`/api/dsh-mneme/semantic/graph/ego`）在两开关都关时仍能查看已有关系，只是实体抽取不再新增；想为面板继续积累关系请显式设 `on` 并重启。`off`，或 `auto` 且 `entityRecallEnabled` / `graphAnchoringEnabled` 两个召回开关都关时，只停止**通过实体抽取**新增关系行（`auto` 且任一召回开关开时仍会请求并保存关系）；存量关系与其它写入者（如 sleep 的关系补全 `phaseRelations`、`src/dream/decisions.js`）不受影响；关档下模型多吐的 relations 被丢弃且不计入未知关系告警。设置入口：配置文件，或 `PUT /api/dsh-mneme/features`（键在 `FEATURE_FLAG_ENUMS` 里，重启后生效）；设置面板目前没有该控件 |
| `entitySearchEnabled` | `true` | 实体名前缀/语义搜索（供召回） | — |
| `entityRecallEnabled` **light** | `false` | 图召回轴：查询命中实体名时并入融合池（#219） | opt-in；依赖实体抽取产出（lightMode 下抽取已关） |

## 检索

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `embedProvider` | `openai` | 嵌入提供方：`openai`（外部 API）/ `local`（ONNX）/ `ollama` | — |
| `vectorSearchTopK` | `20` | 向量召回条数（≤100） | — |
| `vectorSearchThreshold` | `0.65` | 固定向量阈值 | `adaptiveThresholdEnabled` 开启时被动态阈值取代 |
| `adaptiveThresholdEnabled` | `true` | 查询感知动态阈值（实体前缀放宽、短查询收紧等） | 关 = 回到固定 0.65 |
| `bm25SearchEnabled` **light** | `true` | BM25 第三召回路径（标识符/代码碎片/混排） | — |
| `hybridSearchVectorWeight` / `hybridSearchKeywordWeight` | `0.6` / `0.4` | 混合检索加权 | — |
| `recallFusion` | `blend` | 融合配方：`blend`（现状）/ `rrf` / `minmax` | `rrf`/`minmax` 修「raw 余弦 + 关键词分直接相加」的量纲失配 |
| `signalTransparency` | `false` | 每条结果附带 `{keyword, vector, bm25, final}` 信号 | 只装饰返回行，不改排序 |
| `hybridInject` **light** | `true` | 注入前语义优先召回、规则序回填 | — |
| `selectiveInjectEnabled` **light** | `true` | 有查询向量时按相似度重排注入候选 | — |
| `searchSemanticDedup` **light** | `false` | 检索期语义去重（贪心剔除近重复） | opt-in 激进档：小嵌入模型易把不同条目坍缩 |
| `searchSemanticDedupThreshold` | `0.95` | 去重阈值 | — |
| `evalPersistTestResults` | `false` | 检索评测快照落 `recall_evals` | 生产检索恒只进 `recall_runs`，与此键无关 |
| `recallRecordDefault` | `true` | `recall_runs` 记录默认开 | 显式传 `false` 的调用方不受影响 |
| `recallRetentionDays` | `90` | `recall_runs` 滚动清理保留天数 | — |
| `dreamRunsTrimDays` | `0` | `dream_runs` 重载列（input / decisions / outcome）的启动期裁剪窗口（天） | opt-in，`0` = 不裁（#557：该表单行体量随记忆数、轮数随天数，相乘超线性，是四个保留期键都不覆盖的无界大户）。**裁列不删行**（拍板 3）：骨架列与 receipt 永远保留，窗口外轮次的离线回放降级为骨架级；`organize` 行整体豁免（input 是 apply 的重放载荷）。与 `dreamInputSummaryEnabled`（写入期瘦身）、`dsh-mneme reclaim`（手动回收）互不冲突：三处都只是把对应列置空 |
| `trustEpistemicWeighting` | `false` | 来源可信度（observation/subjective/inferred）参与排序与标注 | opt-in；关时 epistemic_status 只是惰性数据 |

### 重排层

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `rerankEnabled` **light** | `false` | 本地交叉编码器重排 | opt-in：显式 `true` + `local` 才拉起 onnxruntime |
| `rerankProvider` | `none` | `local` / `none` | — |
| `rerankModel` | `Xenova/bge-reranker-base` | 重排模型 | — |
| `rerankBatchSize` | `8` | 批大小（≤64） | — |
| `rerankMaxCandidates` | `30` | 参与重排的候选上限（5–100） | — |
| `rerankScoreThreshold` | `0.1` | 重排分数阈值 | — |
| `rerankDtype` | `q8` | 量化档（#188） | 非法值由 transformers 抛出 → 重排降级告警 |

## 图谱（graph，opt-in，#24）

图谱四条链路都依赖实体抽取产出（`entityExtractionEnabled`），默认全关；lightMode 把前四个布尔键一并强制关。级联与预算键只是阈值，跟着开关走。

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `graphAnchoringEnabled` | `false` | 块1 图谱锚定：以查询命中的实体为种子沿关系表级联扩散（默认深度 2） | opt-in；关 = 与 #219 单跳轴逐字节一致；需 `entityRecallEnabled` 之上再开 |
| `graphSeedCap` | `12` | 锚定种子集上限（1–30） | 只影响一次扩散的宽度 |
| `graphCascadeDepth` | `2` | 级联深度（1–3） | 深度与召回面线性相关，3 容易把远邻拉进来 |
| `graphWeightEnabled` | `false` | 块2 边权重演化：被寻回路径的边权重抬升（只加不减、封顶 1.0） | opt-in；关 = 边初值纯由建边来源决定 |
| `graphWeightDelta` | `0.1` | 单次有效触达的抬升幅度（0–1） | 与其他 graph 开关无关的纯阈值 |
| `graphPassiveConfirm` | `false` | 块4 被动确认：heat 触达（召回/注入）即给挂联关系边抬一格 | opt-in；关 = 零行为变化 |
| `graphInjectHint` | `false` | 块3 关联提示标注：图召回候选在注入文本里以「[检索线索] …」标出 | 关 = 只参与排序、不改变注入块构成（保守档） |
| `graphInjectBudget` | `1` | 图召回候选在注入块里的独立预算（0–5 条） | 不占 `maxInjectedItems` 名额；0 = 关闭 |

## 热度

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `heatEnabled` **light** | `false` | 热度曲线（遗忘）：热度字段 / sleep 降级联判（#218） | opt-in；关 = sleep 退回纯时间分层 |
| `injectHeatEnabled` | `false` | 注入排序乘 heat（#218 / E5 考卷：heat 乘进注入排序在真实年龄混合下饿死老约束，拆独立开关默认关） | 依赖 `heatEnabled`；关 = 注入乘数恒 1（与 heat 关闭逐字节一致）；开 = 恢复层内乘 heat 旧序 |
| `heatGlobalBeta` | `1.0` | 广义指数形状参数 β（0.5–2） | 专家调优项，不进面板白名单 |
| `heatTypeDecay` | 内置默认 | per-type 衰减 λ（键为 type 字符串） | λ=0 的类型免疫（热度恒 1、sleep 永不降级） |

## API 与工具面

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `apiToken` | 空 | 宿主内 API 敏感端点的共享 token | 空 = 只读端点保持开放（DSH 绑 127.0.0.1 且无内建鉴权） |
| `externalApiEnabled` | `false` | 独立 `node:http` 数据面（生态集成用） | opt-in；双宿主共用库时只能一边开（端口冲突） |
| `externalApiPort` | `8790` | 端口 | — |
| `externalApiHost` | `127.0.0.1` | 绑定地址 | 改成非回环 = 把整个记忆库暴露给网络，自负其责 |
| `externalApiAllowedOrigins` | `[]` | 允许跨域访问的页面来源白名单 | 默认空 = 不发任何 CORS 头（与旧版逐字节一致）。只做精确匹配（`scheme://host[:port]`，尾斜杠归一），**不支持 `*`**（带 `Authorization` 的跨域请求与通配来源互斥）；预检 `OPTIONS` 在鉴权之前处理，未命中回 `403 origin-not-allowed` |
| `disableMemorySearch` | `false` | 对模型隐藏 `memory_search` 工具（v0.8.5） | 慢/轻量模型的工具往返节流；隐藏即不可调 |
| `disableMemoryArchive` | `false` | 对模型隐藏 `memory_archive` 工具 | 同上 |
| `organizeEnabled` | `false` | 对模型开放 `memory_organize` 工具（#231：先 dryRun 出比对报告，agent 判断后 apply 落库） | 与上面两个**反向**：那两个藏默认在场的工具，本键开默认不在场的能力。关 = 工具根本不注册（模型看不到就不会调）。dryRun→apply 是两步协议，弱模型容易漏 `run_id` 或跳过报告，所以 `LIGHT_MODE_OFF` 里有它；apply 只能引用一次真实报告、且一份报告只许落地一次 |
| `chorographyEnabled` | `false` | chorography（仓库地志，spec 见 docs/specs/）暴露闸：对模型开放三个只读工具（`choro_search` / `choro_read_page` / `choro_module_map`）+ 面板「仓库地志」浏览页 + 每轮的开局提纲注入 + `/choro` 命令 | 与 `organizeEnabled` 同款反向语义：关 = 工具根本不注册、面板页空态、注入块不渲染、命令不注册，行为与旧版逐字节一致。本键是「是否启用这个子系统」，不是「每轮付多少」——所以它仍**不进 `LIGHT_MODE_OFF`**，轻量档要压的是下面那条 `chorographyInject`。检索是关键词子串（M1）；生成走 `dsh-mneme-choro` CLI（T0 确定性骨架 + `--t1` headless 语义富化） |
| `chorographyInject` | `"light"` | 开局注入档位：`light` 只列文件数最多的 6 个模块（约 8 行）、`full` 列全部模块、`off` 不注入 | 只注模块名 / 文件数 / 页状态 / 页相对路径，**不含正文**（正文由模型 `choro_read_page` 取）；注入块折进既有 memory context，不新开 context（spec §7「合并成一次拼装」）。`lightMode: true` 时在消费侧压成 `off`（见 `wiki/inject.js` 的 `resolveInjectTier`）——它**不进 `LIGHT_MODE_OFF` 表**，因为那张表对平铺键一律赋 `false`，枚举值塞进去会与 schema 不符 |
| `chorographyAutoRefresh` | `false` | 重建骨架后是否顺手把「过期」标记也刷掉：`POST /choro/run` 带 `refresh: true` 时，面板发起的一次重建会同时重算 `choro_repos` 的 git 基线与 plan 指纹 | opt-in 默认关。它与 `chorographyEnabled` 同属「谁按下按钮」而非「每轮付多少」，故不进 `LIGHT_MODE_OFF`；关着时重建照常跑，只是过期判据留旧基线，面板会继续显示「代码已变更」。**开着时读侧也会自动补跑一次 T0**（打开仓库看到 `staleReason === "git"` 就顺手重建骨架）；这条路径带 `guardT1Loss`：仓库里只要有 `status = 'enriched'` 的页就**整轮拒绝**并回 `autoRefreshSkipped: "t1-loss"`，面板显示一条常驻提示条——因为 T0 apply 会清空 T1 语义段与 claims，而「点开一页」从来不等于「同意重建」。手动「重建骨架」与 CLI 不受此限 |
| `chorographyT1FromPanel` | `true` | 面板「补语义正文（T1）」按钮的暴露闸：开 = 地志页能发起 `POST /choro/t1`，后台 spawn 一次 `dsh-mneme-choro --t1 --apply` 并轮询 `/choro/t1/status` | 默认**开**（只在 `chorographyEnabled` 已开时才有意义；关整个子系统仍然全灭）。它管的是「面板能不能点这一下」，T1 花的是模型额度但每次都是人的显式动作，所以不设第二道默认关；T1 有模块数/时长/重试三重上限（`src/wiki/t1.js`） |
| `kbEnabled` | `false` | 知识库第二层（AI-Native 知识库，对标 Qoder Knowledge）暴露闸：对模型开放三个只读工具（`kb_list_collections` / `kb_search` / `kb_read_doc`）+ 面板「知识库」页 + `/api/dsh-mneme/kb/*` 路由 | 与 `chorographyEnabled` 同款反向语义：关 = 工具不注册、面板页空态、路由 409。知识库收的是外来原文副本，真源在 `kb_*` 三张表（不是磁盘 MD），**只碰 kb_* 绝不写 `memories`**、不进巩固/质量过滤任何池子。检索是 BM25 + 可选向量；单文档上限 2 MB，超限/不可读落 `status='error'` 行并回人话，不静默截断。不进 `LIGHT_MODE_OFF`：它没有每轮注入物，模型只在被问到时才调用 |
| `actionPipelineEnabled` | `false` | M.O. 只读视图的门控：做法图谱 + 对话行结算卡 | opt-in beta；只是纯 UI 入口、不引入重型后台路径，故不进 `LIGHT_MODE_OFF`。写账另有独立的执行记账键（`/mo-run`），看图 ≠ 写账 |
| `actionRunEnabled` | `false` | M.O. 执行记账：`/mo-run` 开一次执行窗口，窗口内命令执行才可能被记成一条 run | opt-in beta；挂在热路径（每个会话事件都过一次监听），故 `LIGHT_MODE_OFF` 里有它 |
| `actionNudgeEnabled` | `false` | M.O. 自动沉淀：每轮结束（`turn/end`）后挖一次「这个项目重复走的动作」，结果落成 `memoryDir/proposals/<项目键>/` 里的提议，等人确认 | opt-in beta；三个 M.O. 键里最重的一条——挂 `session/event` 且要**同步解压 zstd 会话日志**（本机 118 份实测 16.2s，单次预算 `budgetMs`=4s 兜底），故 `LIGHT_MODE_OFF` 里有它。**永不自动落草稿**：`materialize` 恒 false，进仓库必须是人的显式动作 |

> **M.O. 已下架（v0.13.x）**：上面三个键仍留在 schema 与设置白名单里、语义不变，但面板不再渲染 `group.mo` 那一组（从 `FEATURE_GROUPS` 摘掉，首屏位一并收回）。想恢复：把该组加回 `FEATURE_GROUPS` 与 `FEATURE_FIRST_SCREEN` 即可，旗标与座位注册逻辑零改动。设置只能走配置文件。

## 运行时与本地模型

| 键 | 默认 | 作用 | 开启后果 / 冲突 |
|---|---|---|---|
| `localEmbedModel` | `Xenova/bge-small-zh-v1.5` | 本地嵌入模型（`embedProvider=local` 时） | — |
| `localEmbedDimension` | `512` | 向量维度 | — |
| `localEmbedDevice` | `cpu` | `cpu` / `gpu` | — |
| `localEmbedBatchSize` | `8` | 批大小（≤64） | — |
| `localEmbedPooling` | `auto` | 池化：`auto`（BGE→cls，其余→mean）/ `cls` / `mean` | 池化决定向量空间——改动会变 modelHash、触发既有索引重建 |
| `ollamaBaseUrl` | `http://localhost:11434` | Ollama 地址 | 只接受 http/https（SSRF 防线） |
| `ollamaModel` | `nomic-embed-text` | Ollama 嵌入模型 | — |
| `embedModelCacheDir` | `""` | 模型缓存目录 | 空 = `MNEME_HOME` 下的 `models/`（默认 `<home>/.mneme/models`）；旧 `~/.dsh/mneme/models` 存在就继续用它，免得白下 200MB |
| `embedModelMirror` | `https://hf-mirror.com` | 模型下载镜像 | — |
| `resilientModelDownload` | `true` | 模型下载断点续传 + 空闲看门狗（#194） | 关 = 恢复原生 fetch（线上回滚开关） |
| `runtimeDir` | `""` | 自管运行时目录（transformers + onnxruntime 闭包，#131） | 空 = `MNEME_HOME` 下的 `runtime/`（默认 `<home>/.mneme/runtime`）；旧 `~/.dsh/mneme/runtime` 存在就继续用它。环境变量 `MNEME_RUNTIME_DIR`（兼容 `DSH_MNEME_RUNTIME_DIR`）。把重依赖挪出宿主 profile 的依赖图 |
| `runtimeTarballDir` | `""` | 本地 `.tgz` 离线取件目录 | 有货优先于联网（弱网下装 onnxruntime-node 用） |
| `runtimeMirror` | `""` | registry 镜像前缀（如 `https://npmmirror.com/mirrors/npm/`） | 空 = manifest 里的官方地址 |
| `reindexMaxPerBoot` | `500` | 启动期向量回填的单次上限（原先硬编码 500） | `0` = 不限、本次跑完整个积压（4k 行积压靠重启九次才清空的旧行为就是被这个上限卡住的） |
| `reindexBatchSize` | `10` | 回填批大小（1–64） | 越大单批 token/耗时越高 |
| `reindexRateLimitMs` | `200` | 回填批间隔毫秒（限速） | 0 = 不限速 |

## lightMode 强制关闭清单（`LIGHT_MODE_OFF`）

`lightMode: true`（或面板 `panel_mode=light`）时，以下键被预设强制为 `false`——都是
重型路径；核心循环（autoInject、autoSummarize、hotMemory*、质量过滤、关键词检索）不动：

`entityExtractionEnabled` · `autoDream` · `sleepModeEnabled` · `sleepAffectiveEnabled`（#619） · `affectiveInjectEnabled` · `rerankEnabled` ·
`autoReindexOnBoot` · `hybridInject` · `injectGuidanceEnabled` · `searchSemanticDedup` ·
`selectiveInjectEnabled` · `bm25SearchEnabled` · `entityRecallEnabled` ·
`graphAnchoringEnabled` · `graphWeightEnabled` · `graphInjectHint` · `graphPassiveConfirm` ·
`actionRunEnabled` · `actionNudgeEnabled` ·
`dreamNarrativeEnabled` · `documentMemoryEnabled` · `heatEnabled` · `continuityRescueEnabled` ·
`organizeEnabled`（#231） ·
`profileExtractEnabled`（#497） ·
`profileFactsEnabled`（2026-11-06） ·
`profileDigestEnabled`（摘要蒸馏，跟事实维护轮走） ·
`preInjectGate.enabled`（#380） · `distillRecords.enabled`（#399） ·
`imageDescribeEnabled`（每张图一次视觉调用） ·
`imageMemoryEnabled`（图像溯源的写入） ·
`diaryEnabled`（v0.13，每天一篇 = 一次 LLM 调用，属重型）

预设只是默认值而非强制：用户显式写进 feature_flags 的值在装配顺序上后展开、仍然生效
（「用户开关 > 轻量预设 > bundle 配置」）。
