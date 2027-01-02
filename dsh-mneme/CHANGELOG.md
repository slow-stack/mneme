# Changelog

## [Unreleased]

### 新增

- **DS Harness Remote 第三方插件流适配第一版：远端 DSH 通过加密插件流读写 Host 上同一份 mneme 记忆库**：新增 `src/remote-stream.js`（协议、Host 处理器、Client 调用）与 `src/remote-tool.js`（`memory_remote` 工具），并在 `src/index.js` 以可选能力挂载。Host 侧 `ctx.inject(["dsHarnessRemote"], ...)` 在 `dsHarnessRemote` 服务可用时调用 `host.registerPluginStream(ctx, "mneme/memory", handler)`（传入 mneme 顶层插件 ctx，供 Remote 的 `RemoteRpcCatalog` 按 fiber 解析包名 `@modusensus/dsh-mneme`，授权列表应出现 `@modusensus/dsh-mneme · stream mneme/memory`）；服务晚到会挂载、撤回/插件卸载时幂等注销、重新出现不重复注册；没有 `dsHarnessRemote` 的宿主照常启动。Client 侧仅当宿主提供 `dsHarnessRemoteClient` 时才注册 `memory_remote` 工具，`action` 为 `status` / `search` / `get` / `save` / `update` 之一且必须显式传 `host_device_id`，绝不回退当前选中设备/通用 RPC/其他传输；每次调用 `client.openPluginStream(ctx, hostDeviceId, "@modusensus/dsh-mneme", "mneme/memory", signal)` 开一条流、`finally` 关闭、支持 `signal` 取消；旧版缺 `openPluginStream` 或目标 Host 无 `plugin.stream.v1` 能力时返回要求升级 ds-harness-remote 的明确错误。协议：4 字节大端长度 + UTF-8 JSON 分帧（单帧上限 1 MiB）、请求 `{v:1,id,op,params}`、响应 `{v:1,id,ok:true,result}` 或 `{v:1,id,ok:false,error:{code,message}}`，逐帧响应、支持流水线与半包/粘包；超限/畸形帧回错误后关流，未知 `op` 回 `UNKNOWN_OP`，未知参数/非法值回 `INVALID_ARGUMENT`，更不允许的操作（delete/forget/archive）根本不在白名单里；写入失败不自动重试（未确认的 save/update 可能已在 Host 落库）。业务复用既有 service：远端 `search` 走 `searchMemories` 且仅在远端请求传 `excludeSuperseded: true`（在截断 `topK` 前按 `store.supersededIds()` 过滤，并把 keyword/vector/BM25/entity 候选窗口按被取代行总数扩大；`entity:` / `attr:` 前缀路同样过滤；本地调用不传该选项，保持原有只降权行为）；`save` 走 `saveWithDedupe`（去重、写入准入、镜像同步；省略 `tags` 保持 undefined 以保留已有行标签，显式 `[]` 才清空；合并已有行时显式传 source/actor=remote，只覆盖远端写入的 source 与 scope 升级审计 actor，本地 tool/panel 归属不变）；`update` 走 `service.update` 并把 `source` 记为 `remote`、scope 审计 actor 记为 `remote`；`get`/`update` 对 forgotten/archived 行返回 `NOT_FOUND`，`search` 排除 forgotten/archived/superseded。远端调用没有 Host 本地会话身份：不传 `_sessionKey`、不伪造会话 stamp；省略写入 `agent_scope`/`workspace_scope` 时不盖章（全局可见），显式传值时按 `normalizeExplicitScope` 落 `explicit` 来源；`strictScope` 开启时可用协议 `viewer_scope`（工具参数 `viewer_agent_scope` / `viewer_workspace_scope`）声明观察者身份：`viewer_scope.workspace_scope` 只接受 DTO 返回的不透明 `workspace_scope_id`（Host 真实 workspace 标签经 `workspaceLabelKey` 归一后取 SHA-256 前 32 位十六进制，原始路径会被拒绝；Host 用 `listWorkspaces()` 解析回真实标签再走 `isVisibleInScope`，未知 id 视作未知工作区 fail-closed）；写入的 `workspace_scope` 也接受 `workspace_scope_id` 或普通标签（global/*/空白 = 显式全局）。未声明的维度按 null 走本地 `isVisibleInScope` 的 fail-closed 口径（带 explicit 标注的行不可见，未标注行仍可见）。`memory_remote` 与本地 `memory_*` 共用 `src/tools.js` 的 `applySessionGate`：开启 `sessionGateEnabled` 且会话命中 `sessionGateSessions`（或为子代理）时在打开远端流之前就拒绝调用。响应 DTO 从 `toApiList` 裁剪内部字段：不透出 `doc_path`、Host 会话工作目录路径 `workspace_scope` / `workspace_scope_source`（工作区改以 `workspace_scope_id` 表示），也不回堆栈或 Host 路径；未知异常只回 `INTERNAL` + `host operation failed`。**适配器不对记忆正文做敏感信息脱敏**：`title` / `content` / `tags` 原样返回，已存进正文的密钥或隐私仍会发送给已授权远端（文档已如实写明）。不在第一版范围：双机同步、远端删除/遗忘/归档、远端写入撤销/回滚。验证：新增 `test/remote-stream.test.js` 16 条（真实 cordis `Context` + 内存版 PluginStream 对，遵守每方向单读单写与拆块：半包/粘包/流水线按 id 响应、超限/畸形 JSON/坏 UTF-8 报错关流、未知 op/非法参数不关流、save/search/get/update 同一行与 DTO 脱敏/同标题合并、denied→WRITE_REJECTED、service 抛错→INTERNAL 且不泄漏路径/stack、strictScope viewer_scope 匹配/错配/未声明与 forgotten/archived 不可见、无 Remote 正常启动且不注册 memory_remote、dsHarnessRemote 晚到/撤回/重现/卸载生命周期与不重复、memory_remote 仅服务存在时注册、端到端读写真插件 Host 库且只有一个 memory.db、缺 host_device_id 不开流、旧 client 升级提示、取消与失败不重试）；全量 `npm test` **4084 tests / 4083 pass / 0 fail / 1 skipped**；`node scripts/check-sync.js` 141 个文件一致；首版五组变异（包名改错、去掉分帧上限、去掉 Host 流注销、save 失败仍回成功、search 绕过 viewer scope）与 PR #860 评审修复的变异（去掉 superseded 过滤、去掉 sessionGate 执行器包装、tags 默认退回 []、DTO 重新透出 workspace_scope 路径字段、关流时 Host 挂起读取返回非 null、scope 审计 actor 退回 tool、合并 save 不传 source）均各自转红后按原字节还原并核对 SHA256；取消断言退回 `|| true` 本身恒真不会转红，配合同一 Host 读取坏变异会掩盖失败（已作反例记录，不计入转红变异）。限制：**未在真实双机 Remote / 真机第三方插件授权 UI 上实测**；Host 必须在线且已授权；`search` 的 `limit` 为 1–100（默认 20）；Host 在帧间检查取消，已开始执行的写入不自动回滚。README（包内新增「DS Harness Remote 插件流」章节，含启用步骤、workspace_scope_id/scope 语义、tags/source 归属与边界；根 README「接到别处」中文表与英文 Elsewhere 表各补一行，均写明适配器不脱敏正文）与注释同步。PR #860 评审修复新增回归：未归档被取代行远端 keyword/auto 搜索不返回且 limit=1 由新行补位、本地搜索仍保留旧行；entity:/attr: 前缀路排除旧行；省略 tags 保留/显式 [] 清空；远端合并与 update 的 source/审计 actor；workspace_scope_id 哈希解析与原始路径拒绝；sessionGate 命中会话不开流；取消时 Host 挂起读取终止为 null。
- **功能开关保存后自动热重载，不再要求重启 DSH**：面板保存功能开关（`PUT /api/dsh-mneme/features`）、运行模式（`/mode`）、外部访问 API 开关/端口/令牌（`/external-api`）或设置快照导入里的开关（`/settings-pack` confirm）后，后端在成功落库且确实改变了运行时输入时安排一次防抖的 `ctx.fiber.restart()`（300 ms 合并连续保存，失败不触发；先发完 HTTP 响应再重挂）。重挂前等待在途 HTTP handler 收尾（最多 1.5 s）并取消已排的定时器，避免旧实例关库截断事务；新 apply 照常从 `memory.db` 的 `user_settings` 合并 `feature_flags` / `panel_mode` / `external_api`，旧实例的监听、路由、工具与定时器由既有 disposer 全部撤销后重新注册。响应里的 `reload` 如实报告 `scheduled` / `none` / `unsupported`，并带本次实例的 `bootId`；面板只有等到新实例（`bootId` 变化且 `pendingRestart` 清空）才显示「已自动热重载生效」，超时或重载失败显示「自动重载未完成」并给出刷新/插件管理关开/重启 DSH 的退路。没有 Cordis fiber 的宿主（独立 serve、测试）仍退回旧的「重启 DSH 后生效」口径，不假装成功。中英文案同步（含设置页、知识库/仓库地志/日记提示、`dsh-go` 手机面板），并新增 `src/live-reload.js` 与其测试。
- **工作区筛选与记忆批量删除**（#807）：面板此前只能看全部工作区，跨工作区使用时记忆与实体混在一起；记忆也只能逐条删。新增 `GET /api/dsh-mneme/workspaces`（开放读）：按 `workspace_scope` 分组返回 `[{ scope, memories }]`，只数 `forgotten = 0` 且非 NULL/空白的行，**不排除归档行**（否则只剩归档记忆的工作区会从下拉里消失），按 `memories` 降序、同数按 `scope` 升序；老宿主没有 `listWorkspaces` 或返回值不是数组时回 `[]`。记忆页 `/list` 与实体页 `/entities`（含 `countEntities`）新增 `workspaceScope` 过滤，空串等于不过滤。实体没有 scope 列，归属在 `buildEntityDirectoryQuery` 里用 EXISTS 推导：属性边与关系边 from/to 两端都算，不新增冗余列（归属多值）；只认 `forgotten = 0` 且 `workspace_scope` 字面相等的记忆，归档记忆仍算归属；`total` 与列表共用同一谓词。`POST /api/dsh-mneme/delete` 新增批量形态 `{ids: [...]}`：逐项去空白、去重后计数，非数组或含非字符串项回 400 `invalid-ids`，去重后为空回 400 `missing-id`，超过 5000 条回 400 `too-many-ids`；老宿主无 `removeMany` 回 503 `not-supported`；老 `{id}` 单条语义与响应形状不变。`store.removeMany(ids)` 在同一个事务里只删 `forgotten = 0` 的行，已遗忘或不存在的 id 按请求顺序进 `missing`、不算已删；删除前走 `cleanupEntityRefsForMemories`（清属性/关系、回收零引用实体、重算 `mention_count`），再清 `memory_provenance` / `memory_mints` / `pinned_memories` 伴生行，只有 `deleted > 0` 才推进 `generation`、才 `notifyWrite()`。面板：记忆页与实体页各加一个整行工作区下拉（选项来自 `/workspaces`，「全部工作区」是空串）；实体页换工作区清空勾选并收回待确认删除。记忆页卡片新增勾选框（`stopPropagation`，不误触打开详情）与批量操作栏，只在卡片视图出现，切到时间树即清空勾选；批量删除两步确认（首点只上膛，4 秒自动复位，勾选变化/筛选/搜索/刷新/换视图/刷新列表都卸上膛），成功后按服务端 `deleted` 减 `total`、`missing` 留在列表里不当作已删、失败保留勾选可重试，`deleted > 0` 才广播 `mneme:store-changed` 一次（`memory-batch-delete`，广播台账 11 → 12 个发布点）。已知边界：记忆页的工作区下拉只作用于 `/list` 的浏览结果，搜索（`/search`）始终全库，同时选中工作区并输入搜索词时下拉下方有提示文案。中英文 15 个文案 key 同步补齐。验证：新增 `test/issue-807-workspace-scope.test.js` 9 条（分组计数含归档不含遗忘、NULL/空白/老宿主/非数组、`/list` 过滤、实体归属五类边、total 与切片一致、批量删除单事务与伴生行、已遗忘进 missing、老 `{id}` 语义、鉴权/参数/上限/去重/503/老宿主降级），`test/client.test.js` 新增 1 条端到端接线测试（两页下拉、`workspaceScope` 传参、两步确认与复位、勾选清空、`missing` 不当作已删、广播一次），`test/review-838-followup.test.js` 的目录 effect harness 补 `workspaceScope` 状态；全量 `npm test` 4050 tests / 4049 pass / 0 fail / 1 skipped，`node scripts/check-sync.js` 138 个文件一致；逐点撤回变异 35 组（前端 15、后端 20）全部转红后还原并核对哈希。

### 🐛 修复

- **无 web 服务的宿主（headless / CLI / ACP）下插件永久 pending，`memory_*` 工具不注册（#855）**：顶层 `inject` 把 `webServer` 列为必需依赖，而 cordis 的 inject 是全或无的——等不到 `webServer` 的宿主永远不会 apply，插件停在 PENDING。修法不是直接删掉 `webServer`（v0.7.23 曾因此让桌面端 apply 抢在服务就绪前访问 `ctx.webServer` 而崩溃），而是把 `webServer` 从顶层 `inject` 移除（顶层只保留 `tools` / `systemPrompt` / `llm` / `agentDefaultModel` / `commands`），面板 API 与 `dshGo` 路由改由 `ctx.inject(["webServer"], ...)` 子 fiber 在服务可用时挂载：无 `webServer` 时插件照常激活并注册工具；`webServer` 晚于 apply 就绪也会挂上路由，服务撤回时子 fiber 卸载并清掉路由、`t1Jobs` 与 API 监听，服务回来不重复注册地重挂。清理函数做成幂等并登记进外层 `disposers`（cordis 的 `_unload` 用 `Promise.all` 并发跑 disposer，主插件卸载时它与 `store.close` 在同一轮先执行，避免子 fiber 清理晚于关库）。`createApi` 仍接收顶层 `ctx`，保留 `ctx.fiber.restart()` 的整插件热重载语义（#852）。验证：`test/webServer-optional.test.js` 用真实 cordis `Context` 重写为 3 条（桌面有 `webServer` 时 ACTIVE + 路由 + 工具；无 `webServer` 时 ACTIVE + `memory_search`/`memory_save` 注册且 0 路由；`webServer` 晚到挂载、撤回卸载、再提供重挂且无重复、插件 dispose 清空路由）。全量 `npm test` 4069 tests / 4068 pass / 0 fail / 1 skipped（既有跳过项）；`node scripts/check-sync.js` 139 文件一致。三组变异均转红后按原字节还原：顶层 inject 加回 `webServer`（headless 与晚到 2 条用例红）、把延迟挂载退回 apply 时一次性执行（晚到用例红）、去掉清理里的 `api.dispose()`（撤回 webServer 后路由不撤，用例红）。未实测真实 headless/CLI/ACP 宿主（本轮未起这类宿主进程）。
- **聊天模式（chat 预设）下 inject-status 误报未抑制、面板把聊天模式说成极简模式（#848）**：宿主内置 chat 预设与 minimal 一样在 persona 段用 `complete: true` + `includeRuntimeContext: false` 钉死系统提示词、关闭运行时上下文，工具白名单只留 `web_search` / `web_fetch`，记忆注入、用户画像、人格卡、规则在聊天模式下都不会送达模型；这是宿主设计边界，本次不做适配，只把插件自己的状态报告与文案改如实。`src/api.js` 新增 `HOST_SUPPRESSED_PRESETS = new Set(["minimal", "chat"])`，`inject-status` 的 `suppressed` 改为 `autoInject && HOST_SUPPRESSED_PRESETS.has(agentPreset)`，响应形状不变（`autoInject` 关掉时仍报 `false`）；面板状态页与设置页新增 `suppressedNoticeCopy(agentPreset)`，按观测到的预设选文案：chat 用新增的 `memory.status.chatPresetTitle` / `chatPresetBody` / `injectSuppressedChat` / `injectSuppressedChatHint`（中英双语），说明聊天模式关闭运行时上下文与工具白名单、建议切标准模式，minimal 保持原文案。`README.md` 第 558 行「已知边界」改写为两种预设并列，注明 `autoSummarize` 不按预设过滤、聊天模式会话结束后仍照常蒸馏入库（是否按预设关掉留给维护者决定）。验证：`npm test` 共 4040 tests / 4039 pass / 0 fail / 1 skipped；`node scripts/check-sync.js` 138 文件一致；两组单点变异均 KILLED（从 `HOST_SUPPRESSED_PRESETS` 去掉 chat 红 `api.test.js` 的 inject-status 用例；把 `suppressedNoticeCopy` 的 chat 分支短路成 false 红 `client.test.js` 的 #514 告示用例），还原后通过。
- **宿主备份/导出工具不知道 mneme 占了哪些目录（#846）**：`package.json` 的 `dsh` 新增 `dataDirsVersion: 3` 与 `dataDirs`，按 `dsh-data-dirs` 协议 v3 声明 7 个区域，不执行插件代码也能定位落盘位置。顶层容器 `mneme-home` 指向 `MNEME_HOME` → `DSH_MNEME_HOME` → `~/.mneme`（`role: cache`、`backup: skip`、`allowOutsideHome`），下挂三个随父区域：`mneme-memory` 位于其 `memory/`，按 `MNEME_MEMORY_DIR` → `DSH_MNEME_MEMORY_DIR` → `memoryDir` 设置 → 默认解析，`role: assets` 进备份，`consistency: sqlite-wal` 供在线备份处理 `-wal/-shm`，不设任何 `exclude`：索引与原子写临时文件都随区域进备份。`documentDir` 可配置，为空才默认把机器索引放在 `<memoryDir>/documents/index.md`，设为 `managed` 等相对子目录时机器索引改到 `<memoryDir>/<documentDir>/index.md`，此时 `documents/index.md` 可能是 agent 交付的用户正文；含 `..` 的相对值还可能解析到 `memoryDir` 外。协议只支持静态目录/文件名 glob，分不清机器索引与用户正文；索引本身可从库重建、随备份多带一份不丢数据，若按固定路径排除则可能漏掉用户正文。原子写临时文件 `*.tmp-*` 同样不排除：它是 `<目标>.tmp-<pid>-<rand>` 半成品残留，最多让备份多带一个无害文件；而 `registerDocument` 不限制文件名，保留 `*.tmp-*` 排除会把 `report.tmp-final` 这类用户正文静默排除在备份之外，因此静态排除规则一个都不保留；`mneme-runtime` 位于 `runtime/`，按 `MNEME_RUNTIME_DIR` → `DSH_MNEME_RUNTIME_DIR` → 默认解析，与 `mneme-models`（`models/`）同为 `role: cache` 不进备份，但记忆库和运行时子区域都带 `allowOutsideHome` 与手写 id，搬到 `.mneme/` 外时仍作为独立区域被收集。旧版位置用 `root: "dshHome"` 另声明三条：`$DSH_HOME/memory`（`mneme-legacy-memory`，`role: assets`、`sqlite-wal`，同样不设任何 `exclude`）、`$DSH_HOME/mneme/runtime`、`$DSH_HOME/mneme/models`（后两条 `role: cache`）；这是因为 `resolveRuntimeDir` / `resolveModelCacheDir` 在旧目录存在时优先用旧目录，不存在的那条会被收集器跳过。`docs/DIRECTORIES.md` 新增“机器可读声明 `dsh.dataDirs`（#846）”一节，写明区域表与声明覆盖不到的口径：协议 `env` 优先于 `resolve.fromSetting` 而 `resolveMemoryDir` 先看 `memoryDir` 配置再看环境变量（两处同时设且不同则声明报环境变量目录、实际读配置目录）；协议按用户主目录解相对路径而 mneme 的 `expandHome` 对相对值原样返回（落在进程 cwd）；`runtimeDir` / `embedModelCacheDir` 设置与仅独立 daemon 读取的 `MNEME_RUNTIME_DIR` 未声明；`documentDir` 越出 `memoryDir`（含 `..` 相对值）或 `diaryDir` 配置为相对/外部路径（`diaryRoot` 原样返回相对值，落在进程 cwd）时、`diaryInboxDir`、`runtimeTarballDir`、`runtimeMirror` 不声明；自定义 `DSH_HOME` 时 `legacyMemoryDirs` 退回的第二个旧库候选 `~/.dsh/memory` 无法用条件 fallback 表达；含 token 的 `~/.dsh-mneme/cli.json` 与宿主 `~/.dsh/sessions` 刻意不纳入。评审跟进：`exclude` 连同 `*.tmp-*`、`documents/index.md` 一并删除（两处记忆库区域都不设任何静态排除），并补充 `documentDir` 相对值可越出 `memoryDir`、`diaryDir` 相对路径相对进程 cwd 的既有口径说明，用真实 `resolveDocumentDir` / `diaryRoot` 调用锁住边界。验证：`dsh-data-dirs` 1.2.0 `validate --strict` 通过（`7 valid area(s) (wire v3)`）；`test/issue-846-data-dirs.test.js` 9 条，把声明解析结果与 `src/paths.js` 真实函数在默认环境、两种 mneme home 环境变量、记忆库环境变量别名、`memoryDir` 设置、`DSH_HOME` 下新旧库/缓存存在与不存在、以及 env 与设置冲突的已知口径差上逐项对齐；全量 `npm test` 4040 tests / 4039 pass / 0 fail / 1 skipped；`node scripts/check-sync.js` 138 个文件一致（仅改 package.json、docs 与新增测试，未改 src/lib）。
- **#842 评审跟进修复**：实体抽取落库改用 `BEGIN IMMEDIATE`（`runAtomically(fn, { immediate: true })`）在首次查询前取得写锁，避免 WAL 下读快照升级写报 `SQLITE_BUSY_SNAPSHOT` 后被逐项 catch 吞成 `ok:true`、进而让批量回填把该记忆误记为永久 `empty-entities`；持久化过程中遇到 `SQLITE_FULL` 等导致事务自动回滚或存储层致命错误时立即中止整批并回滚返回 `ok:false`，不再沿用已回滚的旧实体 ID 继续自动提交 `saveAttr` 留下悬空属性（普通非存储类单项错误仍保留跳过口径）。实体目录搜索 `mneme_fold` 与查询参数统一共用同一折叠函数（NFC + toLowerCase + 希腊词尾 `ς` 归一为 `σ`），修掉名称「ΟΣ」小写成「ος」而查询「Σ」小写成「σ」导致漏搜的上下文敏感问题（不做 NFKC 全角折叠）。原生 DSH-GO 面板 `loadEntity` 补上 `totalExact === true` 检查：非精确总数时总数显示 `—`/`总数待确认`，不再拿切片长度冒充全库总数。补无迟到 `end`、带超时保护的 readBody 断连用例（两路由断言 400 `request-incomplete`），并在 `docs/DSH-GO.md`（空字符串 prune/delete 各自口径、fold 与双面板 `totalExact` 约束）和 `SECURITY.md` 中英文（已鉴权非 POST：`/entities/delete` 回 405、`/entities/prune` 回 404）同步修正文档口径。验证：`npm test` 共 4012 个测试，4011 通过、0 失败、1 跳过；`scripts/check-sync.js` 校验 src/lib 138 个文件一致；针对 6 处修复各做单点撤回变异（退回 deferred BEGIN、撤 `!isTransaction` 守卫、撤 `ERR_SQLITE_ERROR` 识别、撤 `ς→σ`、忽略 `totalExact`、断连 `resolve("{}")`），6 组均按预期变红并在还原后通过。双连接真实 WAL 测试验证 `BEGIN IMMEDIATE` 在首次 SELECT 后拦住并发写。既有索引不含 `mneme_fold` 表达式索引，无需重建索引。
- **实体抽取输出失控：模型把整句复述写成属性、没人读的关系边也照写**（#730）：`entityExtractionMaxAttrs` 默认值从 `20` 收到 `8`（取值范围仍为 1–50，提示词与解析层同源；该键只读配置文件，不在面板白名单里）；新增枚举开关 `entityExtractionRelations`（`auto` / `on` / `off`，默认 `auto`，可在配置文件或 `/api/dsh-mneme/features` 接口设置、重启后生效；设置面板暂无该控件）：`auto` 仅当 `entityRecallEnabled` 或 `graphAnchoringEnabled` 打开时才向模型索要关系边——前者走 `getLinkedMemoryIds` 的单跳图召回同时消费 `entity_attrs` 与 `entity_relations`，后者沿关系表级联，两个开关都关时这两种自动召回都不读关系（图谱面板经 `/api/dsh-mneme/semantic/graph/ego` 的人工查看读侧仍在，已有关系照常显示，只是实体抽取不再新增）；此时提示词只要 `entities`（明确要求不要输出 relations 字段），解析层把模型多吐的 relations 静默丢弃且不计入 `rejectedRelationTypes`（那不是未知类型的告警）；`off` 无条件不要，`on` 无条件要（给愿意先攒图数据的人留的显式入口）。提示词新增属性规则：只收持久的识别性事实、key 用规范 snake_case、值是短语而非整句、宁少勿凑、超过上限时丢最弱的；关档（`off`，或 `auto` 且两召回开关都关）只停止通过实体抽取新增关系行（sleep 的关系补全 `phaseRelations` 仍可调用 `saveRelation` 写入，`src/dream/decisions.js` 等其它写入者也不受影响），存量关系与读侧行为不变；`auto` 只看 `entityRecallEnabled` / `graphAnchoringEnabled` 两个自动召回开关，不覆盖图谱面板等人工读侧。解析层新增确定性去重：同一实体的属性 key 按 trim + 折叠空白 + 忽略大小写比较只保留第一次出现的原样值与置信度，空 key / 空 value 丢弃，且先按 key 去重再计上限（重复项不再挤占名额）；同一 `(from, to, type)` 的关系边只留一条、保留第一条，反向边与不同类型不算重复；去重键用 JSON 数组编码，实体名里含 NUL 等控制字符时也不会把两条不同的边拼成同一个键；落库时再按解析后的 `(from_entity, to_entity, relation_type)` 去重一次（`React` 与 `react` 按 `lower(trim(name))` + type 折叠后是同一个实体 ID，只靠解析层按原始名字的键会把同一条边写两行），且只在保存成功后才记下该键。离线探针（不调真实模型，合成「10 实体 × 12 属性含重复 key + 12 条关系含 1 条重复」的响应）：旧版属性 120 条、关系 12 条全部落库；新版默认档属性 80 条（每实体 8）、关系 0 条，`on` / 图谱开时属性 80 条、关系 11 条（去重 1 条）；旧提示词无条件带 relations schema 与关系规则（1569 字符）；新版默认档（`auto` 且两召回开关都关）改为明确不要 relations、只要 `entities`，同时属性规则写得更细，长度 1615 字符（比旧版还多 46）、需要关系时 2025 字符（多出关系 schema/规则与属性规则）——提示词本身没有变短，省下的全是模型输出侧，真实模型下的 token 降幅未测（需要付费调用，未在无授权情况下运行）；`scripts/benchmark-recall.js` 离线玩具检索基线照跑：legacy Recall@5 85.7% / MRR 0.756，fused 100% / 0.929（该基准不经过实体抽取，只证明检索主链没被碰坏）。新增 `test/issue-730-extract-output-budget.test.js` 17 条钉住 schema 默认值与非法枚举、开关矩阵（auto + 单开 entityRecall / 单开 graphAnchoring / off 压过双开 / on 压过双关 / 裸配置非法值按 auto）、关档夹具含未知关系类型且开档对照确实拒收告警、硬截断与可调上限、按实体各算各的、去重与空值丢弃、含 NUL 实体名时关系去重键不碰撞、大小写变体解析到同一实体 ID 时只落一行、关系去重键只在保存成功后记录（首条失败后同键重试）、`#619` 未知关系类型拒收告警不回退；全量 `npm test` 4031 tests / 4030 pass / 0 fail / 1 skipped，`node scripts/check-sync.js` 138 个文件一致；逐点撤回变异 16 组全部转红后还原（原 13 组：上限默认值 / 提示词上限文案 / 解析层截断 / auto 三处逻辑 / 关档仍解析 / 属性去重关闭 / 指纹比较退化 / 先截断后去重 / 空值不跳 / 关系去重关闭；评审跟进新增 3 组：关系去重键退回 NUL 拼接 / 不再记录已保存键 / 保存前就记键），还原后相关 4 个测试文件 206/206 通过。rebase 到 `fa23034c`（含 #842/#844）后：保留 #842 的 `BEGIN IMMEDIATE` 事务与 `rethrowIfFatal` 致命错误回滚，同时保留 #730 的解析层 + 落库层去重；两处测试口径对齐——`review-838-followup.test.js` 的 relation catch 用例显式传 `entityExtractionRelations: "on"`（默认 auto 且读侧开关全关时关系边在解析层即被丢弃，走不到 `saveRelation`），本 PR 的重试用例改用普通单项错误模拟首条写失败（`SQLITE_*` 类错误已被 #842 判为整事务致命）；合并后全量 4031 tests / 4030 pass / 0 fail / 1 skipped，NUL 去重键 / 保存后记键 / 记键时机三组变异复测均转红（16/17 pass），#842 `rethrowIfFatal` 失效对照组 3 条转红（18/21 pass）。第三轮评审只纠正文档口径（无代码行为变更）：`on` 档无条件要 relations（即使两召回开关都关，`auto` 的门控只适用于默认档）；`auto` 只跟随 `entityRecallEnabled` / `graphAnchoringEnabled` 两个自动召回开关、不检测图谱面板（`/api/dsh-mneme/semantic/graph/ego`）等人工读侧；`off` 只停实体抽取写关系（sleep 的 `phaseRelations` 仍调用 `saveRelation`）；旧提示词 1569 字符本身已含 relations schema 与关系规则。

## [0.19.0] - 2026-12-26

### 新增

- **支持排除 dsh-cron 定时任务会话的自动蒸馏**（#828）：新增开关 `distillSkipCronSessions`（默认 `true`）。`@goodandready/dsh-cron` 每次跑定时任务都会新建一个 `cron-exec-<taskId>-<uuid>` 临时会话，它的每日巡检/汇总流水账会天天生成 `history` 记忆，跨天相似度 0.90–0.94 还会撞上冲突冻结；这个开关在蒸馏门卫区（`src/distill-guard.js`）按 `session.id` 前缀挡掉它：不调模型、不消费游标、留一行 `skipped/cron-session` 审计。默认挡的理由与 #688 的 `distillSkipImportedSessions` 同口径——机器生成的流水账默认不进库，要收就设 `false`（`/features` 与配置文件均可改）。只挡自动蒸馏与手动 `summarizeNow` / 补跑（同一条 `summarize` 门卫），不挡记忆读取、检索与注入，也不改 `sessionGate` 对 `memory_save` 的语义。判据只认前缀、不读事件 `source`：带 `targetSessionId` 的持久 cron 续用的是任意已有的人工会话 id，按来源判会误伤。

- **实体目录只能看前 500 条：搜索和筛选在本地做、缺健康度与排序、不能批量删**（#810）：面板原先取 `/entities?limit=500` 后自己按名字过滤，排在 limit 之外的实体永远搜不到；`total` 也是全库数，和筛选后的列表对不上；实体抽错或过时后只能逐个看、没有删除入口。现在把 `q`、`type`、`health`、`sort` 全部下推到 store，并抽出一份 `src/entity-filter.js` 给 API 校验和 store 共用：`q` 对名字做 `LIKE` 并转义 `\`/`%`/`_`，`type=other` 覆盖五个已知类型（person/project/concept/technology/organization）之外含 NULL 的行，`health=active|archived_only|orphan` 按指向 `archived=0` / `archived=1` / 没有仍落地记忆引用（零 attr/relation 或只剩悬挂引用；manual 行与指向 archived 记忆的行仍受保护）判定，`sort=recent|mentions_desc|mentions_asc`。列表与 `total` 共用同一个 WHERE，非法参数在 API 回 400（`invalid-type` / `invalid-health` / `invalid-sort`）。新增 `POST /api/dsh-mneme/entities/delete`（token 门控、只允许 POST，其它方法 405）：单条 `{id}` 不存在回 404、成功精确回 `{ok, entity, attrs, relations}`；批量 `{ids:[...]}`（去重、单批上限 5000）返回 `{ok, deleted, missing}`，不存在的 id 进 `missing` 不拖累其余项，所有删除与引用表清理在同一个 `runAtomically` 事务里按 200 个 id 分块完成，只删 `entities` 与 `entity_attrs`/`entity_relations` 两端，不动 `memories` 正文。面板 `EntityPanel` 改为 250ms 防抖后带参数请求服务端，并补上类型/健康度/排序控件、按当前筛选结果全选的勾选栏与两步确认删除（4 秒失效，切换选择/筛选/搜索/排序即复位，成功后广播 `mneme:store-changed` 并按服务端 `deleted` 更新条数）；中英文 19 个文案 key 同步补齐。测试新增 `test/entity-filter.test.js` 8 条（q 通配符转义与下推、type/other、active 与 archived 双向关系、mentions_asc、筛选后 total、单事务回滚、单条/批量/404/400/405、路由门控与安全文档同步）和 `test/client.test.js` 1 条（防抖参数、控件、两步确认、广播与文案），全量 3928 tests / 3927 pass / 0 fail / 1 skipped，`check-sync` 137 文件一致；逐点撤回变异验证共 12 组全部转红后恢复（store 过滤/关系边界/排序/事务/删除两端 6 组，API total/health 校验/门控 3 组，面板防抖/参数/复位/确认 3 组）。

- **实体补抽与可恢复的批量回填：写入时抽取失败或没开启的记忆永远进不了实体召回**（#757）：新增 `POST /maintenance/entity-backfill`（`policy: token`，非 POST 404）与 CLI `entities backfill`，只为「active 且没有任何 `entity_attrs`」的记忆补抽，候选按 `(created_at, id)` 倒序防同秒分页抖动，支持 `--limit/--offset/--from/--to`。两个入口默认都是 dry-run，只报缺口与预计 token；`--apply` 才真写入，抽取关闭或无模型路由时返回 503 而不是假 200。批量回填带流式真实 token 记账（adapter `onAttempt` → extractor usage → run totals）、`(created_at, id)` keyset 游标与持久化 checkpoint、单条限速与瞬时错误指数退避，永久失败的条目进失败账本不再进入后续候选；每条抽取落 `llm_audit_logs`（`trigger_source=entityBackfill`），批次另有总账行。只有关系边缺属性的 `relationsOnly` 默认跳过（重跑会给同一事实再加一条边），需 `--include-relations-only` 显式开启。
- **蒸馏转录被工具事件挤占：纯工具窗口也调模型，工具入参与返回的 JSON 混进长期记忆**（#811，贡献者 @danyunyixiang）：新增 `summarizeIncludeTools`（默认 `true`，与历史渲染逐字节一致）；设为 `false` 时跳过 `tool/call`、`tool/result`、`tool/code-dispatch`，只留 `publicTranscriptParts` 的公开对话正文，纯工具窗口因转录为空直接推进游标、不调模型，`transcriptChars` 回归真实对话字数，`summarizeMinWindowChars` 随之按真实对话量生效。另加 `summarizeSpeechTools`（`string[]`，默认 `[]`，fileOnly 配置）：关闭工具事件后仍可点名保留部分工具发言，支持 `"toolName"`（按 `text`/`message`/`content` 取首个非空串）或 `"toolName:argKey"`，命中后以助手角色行并入本次 LLM 转录、不落 `distill_records`，不改 #399 的落盘契约；`codingRetrospect` 与之正交。

### ⚡ 性能

- **每轮注入都要全表扫 `memories`，而正文行里塞着 embedding 向量**（#825，贡献者 @ahian-lee）：本机 embedding 列 97.3 MB、单条 33,768 字节，正文平均只有 160 字节，一次扫描要为 12 个标量列读掉整列向量。给 `memories` 加两条覆盖索引 `idx_memories_inject_pool`（12 个标量列，末尾 `id` 不能省，否则仍回表读整行）与 `idx_memories_bm25_corpus`（`archived, forgotten, updated_at DESC, id, title, content`），`listInjectPool()` / `listBm25Corpus()` 都走 `USING COVERING INDEX`，实测注入池查询 70.7 ms → 4.4 ms，整体提速 8~62 倍。`ANALYZE` 改为按索引粒度、仅在索引新建、无统计行或基数涨到 2 倍以上时重算（没有统计时优化器会把注入池查询退回 603.7 ms，比不加索引还慢）；`type` 与 `importance` 后置在索引末尾，不抢 #505 定向候选查询的 seek 前缀。索引迁移放在 `addColumn` 之后执行，兼容旧库。

### 🐛 修复

- **删记忆留下悬空实体引用和孤儿实体：`remove()` 与整包批删只删记忆行，`entity_attrs` / `entity_relations` 的 `memory_id` 仍指向不存在的记忆；存量清理后，只被删掉记忆引用过的实体也成了孤儿**（#809）：`remove(id)` 与 `deleteBySharePackId(packId)` 现在在同一个事务内、删 `memories` 行之前走同一个 `cleanupEntityRefsForMemories(ids)`——按 `memory_id` 分块（沿用 `DELETE_ID_CHUNK = 500`）删属性与关系，只对本批实际引用过的候选实体检查：属性零行且关系两端零引用才删 `entities`，仍被其他活跃/归档记忆或 `memory_id` 为 NULL/空串的手工行引用的留下；被波及但保留的实体重算 `mention_count` 为剩余去重有效 `memory_id` 数（属性与关系两端取并集，手工行不计；归档/软遗忘行仍在 `memories` 中所以照算存在，只靠手工行撑着的实体可降为 0，这是与旧口径的差别）。`setArchived` / `setForget` 及恢复不动实体引用，仅被归档记忆引用的实体不会被删。新增 `pruneOrphanEntities({ includeArchivedOnly = false, dryRun = false })`（`store` 导出、`service` 透传）：默认清 `memory_id` 非空但已不在 `memories` 的悬空属性/关系，再清零引用的实体（含历史孤儿）；`includeArchivedOnly: true` 额外把只指向 `archived = 1` 记忆的属性/关系视为可删，并继续收走因此零引用的实体；`dryRun: true` 用同一套 SQL 判据只统计并返回 `{ attrs, relations, entities, sample }`，零写库（样本每类最多 10 条），重复执行幂等；被波及且保留的实体同样重算 `mention_count`。配套 `POST /api/dsh-mneme/entities/prune`（`policy: "token"`，同维护路由门控）：只收 POST，其它方法 `404`；入参 `includeArchivedOnly` / `dryRun`（缺省均为 false），坏 JSON 或非对象 body 回 `400`，`service` 缺该出口回 `503`，成功返回统计。`SECURITY.md` 中英受门控清单与 `lib/` 同步。

  测试新增 `test/issue-809-orphan-entities.test.js` 12 条：remove 清/留与 `mention_count` 重算（含属性与关系去重、归档计数）、手工 NULL/空串行、归档/恢复、520 条整包跨过 500 分块、`pruneOrphanEntities` 两档与 dryRun 零写库、幂等、样本 10 条上限、API 鉴权/参数/503。全量 `node --test test/*.test.js`：3,931 tests / 3,930 pass / 0 fail / 1 skipped；`check-sync` 136 文件一致。逐点撤回变异 9 组全部转红后恢复（源码哈希核对）：remove 不调 helper（5 红）、批删不调 helper（1 红）、helper 不删零引用实体（3 红）、计数漏算关系（2 红）、dryRun 仍写库（4 红）、`includeArchivedOnly` 失效（2 红）、去掉 NULL/空串保护（3 红）、路由 policy 退成 open（3 红，含 SECURITY 双向清单 2 条）、API dryRun 缺省翻转（1 红）。

- **DSH 0.4.0-alpha.1：engines / peer 上界放到 0.4，工作区作用域改走默认环境的 main directory**（#836）：0.4 的 `@deepseek-ai/dsh-workspace` 移除了 `Workspace.path`，`lib/scope.js`（源码 `src/scope.js`）的 `workspaceDirectoryOf()` 先认旧形状的 `workspace.path`（≤0.3 逐字节不变），没有时再取 `registry.environments.mainDirectory(workspace.defaultEnvironmentId)`——以方法形式调用（依赖内部的 `this.require(id)`），环境记录悬空时走原有的 warn once 并回退 `session.header.cwd`，注册表没有 `environments` 或返回空白目录时静默回退、不刷警告。`package.json` 的 `engines.dsh` 改为 `>=0.1.0-rc.6 <0.5.0-0`，四个宿主 peer 追加 `>=0.4.0-0 <0.5.0-0`，`cordis` / `schemastery` peer 各补 `~4.2.2-alpha.3` / `~3.20.2-alpha.3`：0.4.0-alpha.1 宿主实装的是预发布 `4.2.2-alpha.4` / `3.20.2-alpha.4`，原来的 `^4.0.1` / `^3.18.1` 在默认 semver 下不含它们。CI 兼容腿 `test-host-legacy` 加入 `0.4.0-alpha.1`，该腿另把 `cordis` / `schemastery` 钉到 `4.2.2-alpha.4` / `3.20.2-alpha.4`（否则新解析在宿主包的 `~4.2.2-alpha.3` peer 上 ERESOLVE）。测试新增 `test/issue-836-dsh04-host-compat.test.js` 9 条：0.4 形状取回默认环境目录、成员未命中不碰 environments、悬空环境 id 回退且 warn once、无 environments 与空白目录静默回退、≤0.3 旧形状不变、engines 与六个 peer 的版本范围。全量 3,928 tests / 3,927 pass / 0 fail / 1 skipped，check-sync 136 文件一致；另在 `npm ci` 实装 `0.4.0-alpha.1` 宿主四包 + `cordis 4.2.2-alpha.4` / `schemastery 3.20.2-alpha.4` 的独立沙箱里跑同一套全量测试，结果相同。未覆盖：`ctx.dshHome` 等上下文属性与真实 `WorkspaceRegistry` 类未在本机实跑（环境无该包），只按 0.4.0-alpha.1 发布包与源码静态核对。
- **日记不认 `distillExcludeProjects`：排除项目仍登记会话索引，素材/转录路径只检查 sessionGate**（#827）：被排除项目的会话在 `turn/end` 时仍被 `agentResolver` 落定进 `sessions.json` 并写 `runs.jsonl`，转录采集与 agentMode 的记忆素材也不看这份名单。现在同一份名单覆盖日记全链路——触发侧（`diary/auto.js`）在 `agentResolver` 之前用与蒸馏门卫同一个 `isExcludedProject(session.header.cwd, …)` 挡掉，排除项目的会话不登记、不排队、不写总账，定时与启动补写同样跳过；转录采集（`diary/session-provider.js`）在读事件之前返回 `excluded-project`；项目模式 `compose` 在落盘前提前返回 skipped（不写正文、不写 `runs.jsonl`、不回退 QQ inbox）；agentMode 的 `store.diaryMaterial` 按 `workspace_scope` 逐行排除，过滤先于 LIMIT 与 total 统计。只按 `workspace_scope` 排除素材，`global`/`*`/未标注（NULL）的历史行无法归因，保留；已登记的历史会话不自动回填或清理。冷行回填 `backfillColdSessions`（`diaryBackfillColdAgents=true`）同样在写入 `sessions.json` 前用 `isExcludedProject` 挡掉：投影行不带 cwd，依次取 `row.cwd` 与 `ctx.sessions.get(id)?.header?.cwd`，两处都拿不到 cwd 的冷行按原口径放行、不翻私有内部结构也不猜测，后续真正触发日记时仍被触发侧/素材侧的 cwd 闸拦住。测试新增 4 条冷行回填用例（共 20 条）；逐点撤回变异验证共 6 组全部转红后恢复——auto.js 四处闸（4 红）、session-provider.js（1 红）、compose.js 项目模式（2 红）、store.js `workspace_scope` 过滤（5 红）、agent-bucket.js 冷行回填闸（2 红）、index.js 漏传 `excludeProjects` 接线（1 红）。全量 `node --test test/*.test.js` 3904 tests / 3903 pass / 0 fail / 1 skipped，`check-sync` 136 文件一致。

- **写侧按词面相似度猜「谁取代谁」，会静默把同域的另一条事实当旧版本废掉**（#532）：实测 `textSimilarity` 对真更正对只有 0.1905，同域独立事实对最高 0.3333（8 对里 4 对反超），任何阈值都不是安全判据。改成两条确定性路径：同标题合并把更正追加在尾部时用 `safeSliceHeadTail` 保留行内头尾（最后一个分段符之后是最新值，没有分隔符退回原行为）；跨行取代由调用方通过 `memory_update.supersedes` 点名，service 在同一事务里写正文并建链，拒自环、拒已退场目标、放行幂等重放，MCP 与 standalone API 同步暴露该参数。`docs/FORGET.md` 补 §7，写明判据依据、四条硬约束，以及「继任者被物理删除后旧值回潮」这条已知边界（未修，不假装闭环）。
- **跟进修复实体面板与实体维护的评审遗留问题**（#838、#837 评审；涉及 #810、#809）：目录筛选或搜索刷新一开始就清空 `selectedIds`、收回两步删除确认与删除错误，刷新在途或删除进行中拒绝勾选、全选、删除，`deletingRef` 同步锁防连点确认发出重复 POST，`focusEntity` 不在结果集时详情回落首项。`/entities/prune` 与 `/entities/delete` 的请求体读取出错或连接中止（未超 4 MiB）时改回 `400 request-incomplete` 并短路，不再把断连请求当空体执行真实删除。`extractEntities` 的实体解析、`saveAttr`、`saveRelation` 包进 `store.runAtomically` 同一事务；SQLite 注册自定义 `mneme_fold`（NFC + `toLowerCase`），让 `École`/`école` 这类搜索按预期命中、`countEntities` 同步口径；ego 图响应按 `loadSeqRef` 丢弃过期响应。新增 `test/review-838-followup.test.js` 11 条行为测试，替代只查字符串存在性的断言。

### 贡献者 / Thanks

- **@ahian-lee**：#825 的定位与修复（PR #826）——为注入池与 BM25 语料补两条覆盖索引，并让 `ANALYZE` 按索引粒度按需重算，注入查询从 70.7 ms 降到 4.4 ms、整体提速 8~62 倍，同时避开 `type`/`importance` 进 seek 前缀抢走 #505 定向候选索引的坑。本版外部代码贡献之一。
- **@danyunyixiang**（淡云依香）：#811 的实现（PR #829）——蒸馏转录的 `summarizeIncludeTools` 门控与 `summarizeSpeechTools` 白名单，让纯工具窗口不再调模型、不再用工具入参与返回 JSON 挤占转录预算。本版外部代码贡献之一。


## [0.18.3] - 2026-12-20

## 🐛 修复


- **0.18.1 起 runtime-context 快照回到「每步一份」，#637 的修复在分钟边界上失效**（#821）：注入行里的年龄是相对时间（#801/#803），而渲染体 `memoryContext.text()` 每次 assemble 都现取一次 `clock()`。同一用户回合里只要跨过一次分钟边界，那一行就从 `17 分钟前` 变成 `18 分钟前`——整块文本变了，宿主「文本变了就追加一份 runtime-context」的契约（#637 的机制）立刻追加一份，旧份永久留在会话历史里逐次计费。报告方实测 19 个人类回合 / 162 次工具调用产出 40 份快照（平均 2.11 份/轮），27 对相邻快照里 16 对只差这一行年龄，最小间隔 3.4 秒，memory 段累计约 11.6 万 token。

  改法：给注入块加一个**轮内时钟锚**（`turnAnchors`，`sessionId -> { query, nowMs }`，上限 32 条 LRU）。回合边界取 `agent/inbox/claimed`——一个用户回合恰好触发一次，且连发同一句话也会重设；渲染侧把 `const nowMs = clock()` 换成 `turnAnchorOf(sessionId, query)`。同一轮内 `nowMs` 恒定 → 年龄串恒定 → 整块逐字节恒定，#637 的「每轮一份快照」在分钟边界上重新成立。

  锚点刻意取「回合开始」而不是全局冻结：回合切换时年龄必须跟着走，否则跨小时的长会话会把 `3 小时前` 永久钉死；而「回合切换」正是 #637 允许的那一次变化。退化路径是「既无票据、又连发同一句话」，此时沿用上一轮锚——代价是那两轮年龄偏旧，收益是绝不因这种重复在轮内抖出快照。

  测试 3,866 → **3,869**（`test/inject.test.js` 三条：同一 turn 内跨分钟与跨小时都必须逐字节相等、新回合必须换锚并给出 `2 小时前`、两个 session 不共享锚）。夹具 `setup(over, clock)` 现在可注入假时钟。变异验证：把 `turnAnchorOf(...)` 退回 `clock()` 后「跨分钟」与「不共享锚」两条转红，恢复后 3,869 全绿。


- **记忆详情侧栏显示「无关联实体」，而检索与图召回其实拿它当种子——同一份数据两个答案**（#746）：`store.js` 里两个函数口径不一致。`entityIdsForMemories`（Tag 桥接、检索侧）走三路 UNION——`entity_attrs` ∪ `entity_relations.from_entity` ∪ `entity_relations.to_entity`；`entitiesForMemory`（面板详情侧栏）只查 `entity_attrs`。而关系补边（`phaseRelations` 的 `sleep_relation_completion`）**只建关系、不建 attr**，于是「只通过关系挂到实体上」的记忆在侧栏显示空，却能在向量路里生出实体种子。`store.js:5308-5309` 的注释自己写过这个不一致，但只落在注释里、没落到实现上。

  改成同口径的三路 UNION。全库受影响 1999 条（scoped 1408 / unscoped 591），只算活跃行 160 条（scoped 95 / unscoped 65）——其中 85 条从未被抽取过、25 条最后一次抽取失败、50 条抽取成功但模型没给属性，所以这 160 条里真正由本缺陷造成的部分是「有关系无 attr」的那批（`manual` 来源 891 条边 / 63 条记忆，`llm` 491 条边 / 103 条记忆）。**注意这与 issue 原文描述的方向不是一回事**：原文说「有作用域的记忆没有实体关联」，实测活跃行 scoped 98.9% / unscoped 97.3%（剔除归档后差异消失），作用域闸门在写入侧和读取侧都不存在，那个方向不成立。

  补两条测试：只挂关系（无 attr）的记忆两个端点都出现在侧栏；attr 与关系同时指向同一实体时按 name 去重、不重复列出。变异验证：把实现退回只查 `entity_attrs`，两条新测试都转红（`both relation endpoints surface in the detail sidebar` / `丁 appears once even though attr and relation both name it`），恢复后全绿。测试 3,869 → **3,871**（通过 3,868 → **3,870** / 0 失败 / 1 skipped）。

## [0.18.2] - 2026-12-18

## 🔒 安全

- **`semver` 停在 7.8.5，让 Security 运行在 main 上转红**：`overrides` 当时根本没有 semver，7.8.5 是解析器按 `sharp` 的 `^7.8.5` 自己选的，而 `7.8.6` 早在 **2026-11-02** 就发布了、`^7.8.5` 本来就允许它——停在 7.8.5 与发版节奏无关，是 lockfile 锁定版本：12-06 那次（`4be7495f`，0.18.1 那轮）改 lockfile 只动了 glob / minimatch / cross-spawn，没有重新解析 semver，所以它一直没动。12-15 OSV 公告发出后，扫描器才发现这条。GHSA-rfgr-cjwv-66j6 / **CVE-2026-137201**（OSV 2026-12-15 发布），7.x 线 `>= 7.0.0 < 7.8.6` 受影响、首修 **7.8.6**（同一公告另覆盖 `< 5.7.3` 与 `6.0.0–6.3.2`，本仓不涉及），CVSS 6.2（`CWE-400` 资源耗尽 / `CWE-770` 无节制分配，向量 `AV:L/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H`——只打可用性，range 解析里构造的输入能让进程长时间占住 CPU）。2026-12-16 的 Security 运行（run 49763800647，main `e0e4bc36`）就是被它拦下的：osv-scanner 那一步本来带着 `continue-on-error: true`，所以 `Exit code: 1` 不致命，真正报错的是紧随其后的 reporter——它拿 `--fail-on-vuln=true` 按设计把这条告警变成失败。

  声明 `semver` 的 consumer 有三个、全在 devDependency：`global-agent@4.1.3`（`^7.3.5`，由 `@huggingface/transformers@4.3.0` → `onnxruntime-node@1.30.0` 引入）、`sharp@0.35.5`（`^7.8.5`，同为 transformers 的直接依赖）、`make-dir@4.0.0`（`^7.5.3`，由 `c8@12` → `istanbul-lib-report` 引入）；`optionalDependencies` / `peerDependencies` 里没有。**要说清的是运行时那一层**：mneme 自己一行都不 import semver，但 `runtime-manifest.json` 的 46 个包里含 `semver`、`global-agent`、`sharp`——它是随下载档落进运行时目录的包，不是「装插件的人不带这条链」。`overrides` 不写就等于交给解析器，下次「只更新 lockfile」的 PR 会把它悄悄带回来。所以**新增**一条指向 **7.8.6** 的 override，lockfile 里 `node_modules/semver` 只有一份、无嵌套副本，所以这一处 override 覆盖全部三个 consumer。

  `runtime-manifest.json` 是已提交的生成产物（记录运行时闭包每个包的 tarball 与 integrity），改 lockfile 后必须重跑 `node scripts/build-runtime-manifest.mjs`——不刷它，`test/runtime-manifest.test.js` 那条「已提交的 manifest 就是生成器的输出」会红，而且它红得对：发布物会带上旧包的哈希。本次 manifest 的 diff 只有 semver 的 `version` / `integrity` / `tarball` 三行。

  守卫同步补上：`test/dependency-overrides.test.js` 的 `FLOORS` 加 `semver: { fixed: [7,8,6] }`，名单断言从三个包改成四个（删项会红），并新增三条断言——`c8 → istanbul-lib-report → make-dir → semver` 与 `@huggingface/transformers → onnxruntime-node → global-agent → semver` 加 `→ sharp → semver` 两条链路（**sharp 与 global-agent 是两条互不替代的来源**，合并成一句「存在某个 consumer」会在其中一条断掉时照样绿，而那条 override 已经无人需要），以及一条「每个 override 的包在 lockfile 里只有一份」。最后这条守的是前几条的共同前提：FLOORS 只查 `node_modules/<name>`，某个包哪天带进自己的 `node_modules/x/node_modules/semver@7.8.5`，顶层 override 管不到，下限断言照样绿。测试 3,863 → **3,866**（通过 3,862 → **3,865** / 0 失败 / 1 skipped）。

  **验证**：`npm audit` 从 1 moderate 到 `found 0 vulnerabilities`，lockfile 实际解析 semver 7.8.6。变异验证逐个做，每次都只动一处、跑完立刻恢复：
  - 只从 `package.json` 删掉 `overrides.semver`、lockfile 保持 7.8.6 → 红 1 条，**「overrides 是精确版本号，不是范围」**。下限那条不红是对的：没有 override 时解析器自己会选 7.8.6，仍满足全部上游范围。所以这个变异能证明的是「名单里的包必须真的被钉住」，**不能**用来证明下限守卫有效。
  - lockfile 退回 7.8.5 → 红 2 条，「解析到修复下限之上」（`semver 解析成 7.8.5，低于 GHSA-rfgr-cjwv-66j6 的修复下限 7.8.6`）与「每个 override 都真的落进 lockfile」。这才是下限守卫的变异。
  - 往 lockfile 注入 `node_modules/sharp/node_modules/semver@7.8.5` → 只红「只有一份」那条，报出两份的路径。

  三次之外还有一次**假绿**值得记下来：第一次做「撤 override」时用 PowerShell 的 `.Replace()` 配 `\n` 改 `package.json`，而文件是 CRLF，替换压根没命中、override 一直在，跑出来的「全绿」被我当成「变异对守卫无效」。复核时才发现。教训与 `[0.18.1]` 那次 glob/minimatch「只退下限常量而 lockfile 仍新」同类：**变异必须回读确认改动真的落盘了，否则绿的是没做过的实验**。安全面板上的告警要等合进 main 重扫才转绿，不是没修好。

## 🔌 宿主兼容

- **DSH 0.3.0 宿主上访问检查静默失效（fail-open），peer 范围也把 0.3 拦在门外**（#812）：mneme 0.18.1 的 `peerDependencies` 全部限定 `<0.3.0`，装到 0.3.0-rc.2 上会被判未适配；更关键的是 `src/api.js` 的 `gate()` 只认 `connection.requestRejection(req)`，0.3.0 移除了该方法、换成 `connection.admit(request)`（返回 `{ peer }` 或 `{ rejection }`），方法不存在时 `gate()` 直接 `return false`——Host/Origin/登录 cookie 那道围栏被静默跳过，只剩 `apiToken` 自己那层，而 `policy=open` 的路由本来就不查 token——那批开放读接口于是回退成「能连上端口就能读」。

  改法：`gate()` 先看 `requestRejection`（0.2.x 及更早，返回状态码或 `undefined`），没有再看 `admit`（0.3.x，取 `outcome?.rejection`）；两者都没有时仍是原来的行为（跳过，不 401）。cordis 会把服务包成可追踪代理，直接调用方法时 `this` 绑到 shadow 上下文，所以先经 `Symbol.for("cordis.original")` 拆出原始实例再调用；访问检查本身抛错（`admit`/`requestRejection` 抛异常）时返回 **503** `{"error":"connection-unavailable"}` 挡下，而不是退回 fail-open——异常必须拒绝，既不能放行也不能 500 外泄错误详情。（读 `connection` 服务本身取不到时仍按「宿主没提供该服务」跳过，行为不变。）`peerDependencies` 四个宿主包各加一段 `|| >=0.3.0-rc.0 <0.4.0`，并补 `engines.dsh: ">=0.1.0-rc.6 <0.4.0-0"`：app-boot 用 `includePrerelease: true` 判 `engines.dsh`，而 `<0.4.0` 在 includePrerelease 下会放行 `0.4.0-rc.0`，`<0.4.0-0` 才把 0.4 线的预发布也挡掉。

  CI 的宿主兼容腿 `test-host-legacy` 加一个 `0.3.0-rc.2` 真跑分片（原先只有 0.1 线两段）。测试 3,859 → **3,863**（`test/api.test.js` 追加 4 条：`admit` 拒绝 403 时挡下、只有 `admit` 时 401 也挡下、cordis 代理先拆原始实例、`admit` 抛错时拒绝 503 且不回退放行）。

## [0.18.1] - 2026-12-07

## 🔒 安全

- **两条 Dependabot 告警落在开发依赖链上，而 `overrides` 正把这两个包钉在受影响区间里**：`glob`（`>= 13.0.5, <= 14.0.5` 受影响，首修 14.0.6，GHSA-qxr8-q827-836c / CVE-2026-137196，`ignore` 通配缺少展开上限）与 `minimatch`（`>= 11.0.0, <= 11.0.6` 受影响，首修 11.0.7，GHSA-cf2h-pxjq-68xw / CVE-2026-140008，11.0.0 引入的 `mergeRows` 回归会让长通配二次编译）。来源只有一条、且全在 devDependency：`c8@12.0.0` → `test-exclude@8.0.0` → `glob@^13.0.6` → `minimatch@^11.0.2`；`dsh-mneme` 的运行时依赖只有 `morphicons` 与 `yaml` 两项，**装插件的人不带这条链**。但 `overrides` 里写着 `glob: 14.0.3`、`minimatch: 11.0.3`，等于由本仓库主动维持漏洞版本，所以该改的是这里，而不是等上游挪线。glob 抬到 **14.0.7**（不跨大版本，15.0.0 不动），minimatch 抬到 **11.0.10** 而不是 11.0.7——同一条链上还有一条已 dismiss 的告警受影响上界为 11.0.7、首修 11.0.8，取两个上界里更高的那个才能一次盖住。抬完 `npm audit` 又冒出一条 cross-spawn critical（`7.0.0 - 7.1.0`，Windows 下 spawn batch 文件的命令注入，GHSA-ghv9-86vm-4v8m 等三条），它由 `foreground-child` → `cross-spawn@^7.0.6` 引入、lockfile 里本来就是 7.0.6 不是这次改出来的，但既然在动 lockfile 就一并钉到 **7.1.2**，否则改完还留一条 critical。连带把同一条链的守卫补上：`test/dependency-overrides.test.js` 原先只比 lockfile 实际解析值、下限停在上一轮（glob 14.0.2 / minimatch 11.0.1），把 overrides 退回漏洞区间测试照样绿——现在下限改成公告首修版本（glob 14.0.6 / minimatch 11.0.7 / cross-spawn 7.1.1，取三条 GHSA 里最高的那个），并加了三条以前没有的断言：override 必须是精确版本、必须真的落进 lockfile（改完 `package.json` 忘了刷 lockfile 会静默失效）、名单本身覆盖三个包（遍历式断言删掉一项就不会报）。测试 3,842 → **3,845**（通过 3,841 → **3,844**）。变异验证里三条各自只红对应断言：只退 `package.json` 红了「override 必须落进 lockfile」、`package.json`+lockfile 一起退红了「修复下限」、删掉名单里的一项红了「名单覆盖」。另有一次只退下限常量而 lockfile 仍新，全绿——那不是漏网，是变异本身无效（真实回退必然连 lockfile 一起动），已弃用。**验证**：`npm audit` 从 1 critical 到 `found 0 vulnerabilities`，lockfile 实际解析为 glob 14.0.7 / minimatch 11.0.10 / cross-spawn 7.1.2；这条链唯一的消费者是 `npm run test:coverage` 的 c8 文件筛选，所以真跑了覆盖率而不是只看测试条数——`npm run test:coverage` 与 `npm test` 跑的是同一套用例，数字一致：**3,844 通过 / 0 失败 / 1 skipped**，覆盖率表照常产出（Stmts 94.04% / Branch 79.92% / Funcs 88.1%）。顺带被 npm 抬的只有 `@isaacs/nonrecursive-glob-match` 1.0.3 → 1.1.0（glob 14.0.7 的内部依赖从 `^1.0.3` 变 `^1.1.0`）。安全面板上的告警要等合进 main 重扫才转绿，不是没修好。

## 🐛 修复

- **注入行的记忆时间按 UTC 切，UTC+8 的凌晨会被读成「昨天」**（#801）。注入行与三个工具回执原来给的是 `2026-12-04` 这种日期串，由 `created_at` / `occurred_at` 的 UTC ISO 串直接切前十位得来。而读它的模型活在宿主本地时区里：UTC+8 的本地 00:00–08:00（占一天三分之一）每一条都显示成前一天，十几分钟前刚写下的事被读成「昨天」——差的不是标签，是量级。

  改成相对时间（`3 小时前` / `2 天前` / `刚刚`），`src/date-hint.js` 从 `hintDate` / `memoryDate` 换成 `parseTime` / `formatAgo` / `formatTimeAgo` / `formatMemoryAge`，中英各一套。相对时间还更短（`3 小时前` 比 `2026-11-11` 少六个字符），也省掉模型自己再做一次它无法可靠完成的时区换算。**存储层完全不动**：库里照旧是 UTC ISO 串，换算只发生在渲染这一刻。

  时钟经 `createInjector` 的第 9 参注入（默认 `() => Date.now()`），时间前缀与条目年龄共用同一个时钟——各读各的话，「当前时间 09:00」与「3 小时前」可能出自两次不同采样，跨秒边界读起来前后颠倒。`tools.js` 的 `MEMORY_AGE` 顺带接上 `langOf(config)`，回执语言不再硬编码。

  这条推翻的是 `[0.14.0-beta.2]` 里「按 UTC 切…最坏差一天不影响『多旧』的判断」那个判断：『多久以前』恰恰就是注入行要回答的问题，差一整天不是可以接受的噪声。测试 3,842 → 3,848。

## 📚 文档

- **合并 PR 时用关键字自动关 Issue，改成仓库的硬性习惯**（#805）：新建 `.github/pull_request_template.md`，正文预置一行 `Closes #`，并写清三种情形（有 Issue 就填；纯文档/typo 留空并说明理由；故意保留 Issue 开启的写明原因）。`CONTRIBUTING.md` 中英两版同步这条要求，`AGENTS.md` 的闸门清单加一行，配 `test/pr-template.test.js` 六条守住模板本身。

## [0.18.0] - 2026-12-01

- **`dream_runs.error` 永远是 `llm failed`：真因在审计表里，落库那一列是常量**（#791）。巩固与总览失败时三处调用点各自硬写 `error: "llm failed"`（`src/dream.js` 的 catch、`decisionText === undefined` 分支、总览 catch），而流失败的真实原因（`CONTEXT_WINDOW_EXCEEDED`、`dsh_compaction_refused: upstream proxy returned 422` 这类）早就由 `describeStreamFailure` 拼好了——它只喂给 `llm_audit_logs`，一列之隔。

  修法是让原因走完最后那一段：新增 `describeRunError(error, failure)` 在 `finish` 落库时拼成 `llm failed: CODE: message`，**返回值仍是 `llm failed`**（`test/reasoning-effort.test.js` 明确锁着它，且面板/审计按前缀分类）。三处调用点各自把现场的 `streamFailure` / `summaryStreamFailure`（catch 分支退回 `error?.message ?? error`）带进来。前缀保留，`LIKE 'llm failed%'` 的既有查询一条不破；没有 failure 时逐字节仍是 `llm failed`。

  sleep 侧顺带补齐：整轮 `dream_runs.error` 此前**根本不写**（只有各相位的 `phases[].error`），现在从 `phases` 聚合出 `affective: CODE: message; ...`（超过三条折叠成 `+N more`）。ok / noop / aborted 轮仍是 NULL，与改前逐字节一致。

  测试 3,797 → **3,804**（`test/dream-error-detail.test.js` 五条：只有 code、code+message、message 已含 code 不重复拼、空 failure 逐字节一致、流失败但已写决策时 `decisions`/`outcome`/`applied` 均未被新 error 串挤掉；`test/sleep.test.js` 追加两条：失败相位把原因留在整轮列、干净轮保持 NULL）。三处变异各自只红对应那条。
- **面板里设的路由键被静默覆盖：配置文件写一套、面板存一套，实际走的是后者且毫无提示**（#792）。`src/index.js` 合并 `cfg` 时 kv 的 feature flags 有意压过 bundle 配置（`{...rawCfg, ...flatFlags}`），但压掉之后一个字都不说；更隐蔽的是面板清空某个键时存的是空串（`sanitizeFlags` 认为「空串合法 = 跟随默认」，于是照样保留），合并后 `cfg.dreamProvider === ""` 让 `resolveRoute` 判假，静默退回 agent 默认模型。

  两处一起改：一处只动可观察性（对账告警），一处确实改了合并行为（空串不再覆盖）——后者是「清空 = 回到配置文件」这个语义的必要条件，不是副作用。新增 `routeKeyOverrides(rawCfg, flatFlags)`（`src/settings.js`，按 `/(?:Provider|Model)$/` 认路由键，新增键自动纳入；`summarizePeakHours` 那种「空串 = 关掉」的键不在其中）在合并前对账，同键两边都有且值不同就逐条 `logger.warn`，说明面板值与配置文件值、以及最终生效的是哪个；`flatFlags` 构造时把路由键的空串当「不覆盖」跳过（`FEATURE_FLAG_ROUTE_STRINGS`），于是**面板清空 = 回到配置文件的值**，正是清空的语义。没有同键冲突时一条 warn 都不出。

  `.default("")` 那条**刻意没做**：`test/config-keys-routes.test.js` 硬锁 `describeConfigKeys().undefaulted === ["dreamModel","dreamProvider"]`，补默认值会连带改 keys 契约与面板 effective 口径，属可观察变化，留作单独一次说明。

  测试 3,804 → **3,810**（`test/route-override-observability.test.js` 六条：方向 A 覆盖告警、方向 B 空串 cleared 且合并时被跳过、两边都没配不出 warn、纯空白差异不算、按后缀认键、以及接线锁 `reconcile < cfg 合并 < warn < gate` 且告警块不得改 `cfg`）。两处变异各自只红对应那条。

- **人工指认入口的三处静默失败：非法 `winner` 被兜成「都留」、胜方死了还建链、两次写入没有事务**（#641 复审）。三处都是「错了也不会有人立刻发现」：

  1. **非法 `winner` 静默兜成 `"both"`**。`body.winner === "a" || body.winner === "b" ? body.winner : "both"` 把 `"c"` / `"A"` / 拼错的词全当成「两条都留」——用户点「只留 A」，前端若拼错了字段值，得到的却是两条都留着，而界面显示成功。改成三个值的白名单（`"a"` / `"b"` / `"both"`，`"both"` 本身是合法值），其余返回 `400 invalid-winner`。
  2. **胜方已归档或物理删除时仍然建取代链**。链会指向一条死记录，注入侧读它时找不到目标——「这条已被取代」这个事实挂到了空气上。写链前检查 `store.getById(keep)` 存在且未归档，失败返回 `winner-missing`，不建链、不改状态。
  3. **`supersedeChain` 与 `setConflictLedgerStatus` 两次写入没有事务**。中途失败会留下「链建了但状态还是 open」——下一轮注入继续提示这对冲突，而链已经存在，用户再点一次会得到重复的链。用 `store.runAtomically` 包起来，失败返回 `write-failed`，两条都不写。

  测试 3,802 → 3,807（`test/conflict-ledger-resolve.test.js` +5）。变异自证三条，各自只红对应那条：`winner` 退回静默兜底 → 只红「非法 winner 返回 400」；去掉存在性检查 → 红「已归档」与「物理删除」两条；去掉事务包裹 → 只红「第二次写入失败时整对回滚」。

  一条测试上的坑：回滚断言不能只查 `conflict_ledger.status`。两次写的是**不同地方**——`supersedeChain` 改 `memories.superseded_by`，`setConflictLedgerStatus` 改账本状态。只查后者时，去掉事务的变异**不会变红**（第二次写入抛错后账本本来就没改成）。必须同时断言 loser 的 `superseded_by` 仍为 `null`。

- **冲突页按分诊四档重写：T1–T3 只剩「已自动处置」的说明，人只在 T4 指认；状态页的「待确认冲突」拆成「账本条目」+「真矛盾待指认」（#641 beta 第三阶段）**。后端早一步落了确定性分诊与账本（`src/dream/triage.js` + `conflict_ledger` + `conflictLedgerMode` 的 off/shadow/enforce），面板却还停在旧的人审裁决台：标题写「冻结的矛盾记忆，等待人工确认」，动作是「采用 A / 采用 B」，确认卡写「保留方正文追加已否决注记，另一方归档」——**这两样正是新设计要废掉的处置**：正文注记把「已被否」写进保留的那条，等于把两条向量同向拉近（#533 复现过这个回潮），归档则让矛盾变成不可恢复的删失，而分诊的价值恰恰是矛盾本身也该留账。改动分三层。**① 账本行要能给人看**：`GET /conflicts/ledger` 的行里原先只有 `memory_a` / `memory_b` 两个 id，面板除了两个 UUID 什么都渲染不出来；现在每行补两侧 `{ id, title, type, importance, archived, created_at }`，记忆已被物理删除的一侧显式标 `missing: true`（不编空标题），`signals` 从库里的 JSON 文本解析成对象供面板读 `gapDays` 等判据。**② 四档渲染**：`src/dsh-go/views/memory.js` 的 `conflictPage` 整段重写为「冲突与分诊」，T1 重复 / T2 跨作用域重复 / T3 时序演进 / T4 真矛盾四个折叠区，每档一行状态说明按**生效档位**（off/shadow/enforce，从 `/features.effective` 取，面板不自己读 config）讲清这一档现在做的是什么；只有 T4 且 `status=open` 的行可点选。**③ 人工指认只动账本**：新增 `POST /api/dsh-mneme/conflicts/ledger/resolve`（`policy: token`，body `{ memory_a, memory_b, winner: "a" | "b" | "both" }`）——胜者一侧只落 `supersedeChain` 与账本 `status=superseded`，「两条都成立」只标 `differentiated`，**不写正文、不归档**；`tier !== "conflict"` 与不在账本里的对一律 400（人工不许插手确定性分诊，否则等于把它退回人工裁决）。旧的 freeze 裁决台没有被删掉，收进页面尾部折叠的「人工队列（N 条）」，仅在 `conflictCount > 0` 时出现——`conflictAutoResolveEnabled` 关着时它仍是唯一能处置的路径。状态页 4 个指标变 5 个：新增「账本条目」（四档合计），原「待确认冲突」改名「真矛盾待指认」（账本开着时只算 T4，关着时退回旧 pending 总数，语义不静默跳变）。`SECURITY.md` 的中英两份受门控路由清单同步登记新路由（`test/security-doc.test.js` 双向比对，漏登记直接红）。**测试** 3,503 → **3,508**（+5）：账本 GET 补标题且删除后标 missing、指认 A 落取代链且正文与 `archived` 都不动、「都成立」→ `differentiated` 且不落链、非 T4 档与不在账本的对回 400、无 Bearer 回 401 且不落任何状态；另把面板动作测试里「从状态视图进冲突页」的断言跟着页面改名更新。变异自证：指认改成复用旧裁决（追加正文注记）→ 正文那条红；把 tier 闸去掉 → 400 那条红；GET 不补标题 → 首条红（面板只剩 UUID）；还原 → 全绿。

- **窗口分层被 hybrid 的向量组挤掉，冲突提示里还写死着 24 小时**（#794 复审）。两条都是「同一个判据在两处各写一份」的后果：

  1. **hybrid 档下成熟记忆仍然进不了窗口**。分层把成熟记忆追加在窗口**尾部**（`[...recentPart, ...maturePart]`），而 hybrid 合并写的是 `[...extra, ...windowMemories]`——`cap` 一满就截断，截掉的正是尾部那批成熟记忆。向量召回按定义是「高相似」不是「够老」，它挤掉的恰恰是 `update` 唯一能落地的目标，等于分层白做。修法是**成熟记忆先落座**（它们只占 `maxSize/4` 以内），其余按原顺序：先向量组、再窗口补位。两个承诺都保住——#125 要求向量组能成组进来凑对（按条数分份额会让它只剩一条、凑不成对），#794 要求成熟记忆不被挤掉。
  2. **`conflictFull` 提示里写死「24 小时以前创建」**。主提示词那份已改成 `{MIN_AGE}`，但冲突仲裁是另一份字符串，漏改了。用户把 `reflectionUpdateMinAgeHours` 调成 48 时，主链路教模型 48、冲突仲裁还教 24，同一个错位换个地方复发。顺带确认了窄档 `conflict` 不教 `update`，本来就不该有年龄门槛——测试把这条也钉住，避免将来有人把 `update` 分支搬进来却忘了同步 `sleep.js` 的 `replaceAll`。

  测试 3,805 → 3,808。变异自证两条：hybrid 退回向量组整体优先 → 红「成熟记忆不被挤掉」与「向量组仍能成组进来」两条（退回旧顺序会同时破坏两个承诺）；`conflictFull` 写死 24 → 只红「冲突提示用 `{MIN_AGE}`」。

- **巩固轮的 `update` 在结构上不可能成功：模型被要求遵守一个它看不见的条件，而窗口里根本没有够老的记忆**（#794）。三处叠加，每一处单独看都合理：

  1. **校验器要求 `age >= 24h`**（`src/dream/decisions.js` 的 `ageHours < minAgeHours`，默认 24，来自 `reflectionUpdateMinAgeHours`）——这是防止「刚写进去的草稿立刻被改写」的保护期，本身没错。
  2. **快照行只有 `updated=`**，既没有 `created` 也没有 `age`，消息里也没有「当前时间」这个锚点。于是模型**看不到**这个判据却要遵守它，只能按「内容是否过时」来猜，猜错就被校验器拦下。
  3. **窗口按 `updated_at` 倒序取前 N 条**，而 dream 由记忆写入触发（`service.notifyWrite` → `setDreamHook`），不是空闲定时器——窗口里必然全是最新写入的那批。报告者库日增 105~353 条、窗口 80，实测最新一轮 **80/80 都在 24h 内，`age >= 24h` 的条目数为 0**。所以这不是偶发，是稳态。

  实测代价（报告者 679 轮，2026-09-28 → 11-29）：58 次 update 提案，**50 次死于 `memory too young`**，真正通过 2 次；每轮满载约 22.7k input tokens，update 分支零产出，面板上只留一个「本轮跳过 N 条决定」的橙框。

  修法四处，缺一不可：

  - **快照行带 `created=` 与 `age=`**（`formatMemoryLine`）。`age` 是相对当前时刻的小时数（`<1h` 两位、其余一位、解析不出写 `unknown`）。新字段**追加在行尾**而不是插进前缀——`id | type | importance | updated | title` 这个顺序被下游按位置读（`test/helpers/dream-mock.js` 的 `parseEntries` 正则要求 `importance` 与 `updated` 严格相邻），往中间塞字段会让它们整条匹配不上，那不是「测试该改」，是生产格式的既有契约被无意改掉了。
  - **消息里加「当前时间」锚点**（`STR.dreamTimeAnchor`）。`age` 是相对量，不给基准就是一组没有参照物的数字。写法与蒸馏路径的 `distillTimeAnchor` 同源但语义不同：那边教的是「据此换算 `occurred_at`」，这边教的是「据此判断 age」，所以没有复用同一份文案。
  - **提示词判据改成可核对的形式**：`24 小时内新建的记忆不可 update` → `只有 age >= {MIN_AGE}h 的条目才可以 update；age 小于该值或为 unknown 的条目不要 update`（中英各一处，冲突仲裁与候选块同改）。`{MIN_AGE}` 在构造提示词时代入 `reflectionUpdateMinAgeHours` 的实际值——写死 24 会与配置漂移，用户把它调成 48 时提示词还教 24，24~48 之间那批就既被教着可以改、又被校验器拦下。睡眠相位的冲突仲裁走同一个校验器，所以那边也代入同一个值。
  - **窗口分层**：`reflectionUpdateEnabled !== false` 时给成熟记忆留 `min(floor(maxSize/4), 20)` 个名额，其余给最近写入。**成熟名额没填满时空出来的位置还给近期记忆**——窗口的承诺是「取满 maxSize 条」，不能因为「今天库里没有够老的记忆」就把窗口从 200 缩到 180，那会让「最近发生了什么」莫名其妙少看 20 条。update 关掉时完全不分层（没有「成熟」这个需求，白占窗口）。

  有一处实现陷阱写进了代码注释：窗口代码在 `updateEnabled` 常量定义**之前**执行，引用它会直接抛 TDZ `ReferenceError`，所以分层读的是 `config.reflectionUpdateEnabled`。

  测试 3,797 → 3,805（`test/issue-794-dream-update-age.test.js` 8 条）。变异自证四条，各自只红对应那条：快照行去掉 `created`/`age` → 红 3 条（纯函数格式锁、可观测性、窗口分层）；不做窗口分层 → 只红「窗口给成熟记忆留额度」；提示词不代入 `{MIN_AGE}` → 只红「年龄门槛代入配置值」；去掉时间锚点 → 只红「看得见 age 且有锚点」。

- **日记没写成时却记下了「今天写过了」，而且诊断目录算出来没交给任何人**（#795 复审）。两处都是「信息算了但没用上」：

  1. **没素材也推进 `lastDate`**。`if (!collected.items.length)` 块里无条件写 `lastDate: today`，而 `compose` 开头的 `if (!manual && !roll.roll) return skip("already-written")` 会据此挡住**自动轮**当天的重试（手动轮因 `manual` 绕过而不受影响）。真实场景：inbox 目录暂时不可读（QQ 桥接没起、盘符没挂），自动轮跑一次记下「今天写过了」，下午 inbox 恢复了也不会再试，用户只看到今天空着。改成没写成就不推进——`lastDate` 是「这一天已被处理过」的承诺，只有真写出正文才能给（成功路径照旧）。
  2. **`skip()` 把 `extra` 丢在返回值外**。原来只写进 audit 账本，`return { ok, status, reason, date }` 把 `inboxDir` / `hasSession` 整个丢掉。于是 `no-inbox-dir` 明明已经把推导出的目录算出来了，面板只拿到 `{reason}`——用户既不知道是哪个目录、也不知道该去哪儿建。诊断信息算出来却不交给唯一的读者，等于没算。

  测试 3,801 → 3,803。变异自证两条：恢复「没写成也推进 `lastDate`」→ 红「不推进 `lastDate`」；`skip` 丢弃 `extra` → 同样只红那条（它同时锁目录与 `lastDate` 两件事，拆成两个断言）。

  一条测试夹具上的坑值得记下来：`stateRoot` 是 `join(root, "..")`（即 `diaries/`），而桶目录要到写正文时才 `mkdir`。第一次跑时 `diaries/` 不存在 ⇒ `writeState` 的 `writeFileSync` 抛 ENOENT 被静默吞掉 ⇒ **无论修没修 `state.json` 都不存在，断言永远通过**。夹具必须预建 `diaries/`，那才是真实用户机器的形状（哪怕只有一个旧项目桶）。

- **手动「写今天」从来没拿到过会话，项目维度的日记从 0.16.0 起就没再写过一次**（#795）。两处断点，都在「看起来在跑」的状态下静默失效：

  1. **手动路径把会话丢了**。`src/api.js` 的手动路由拿到 `?session=` 只用来反查身份名（`agentBySession`），反查完就把会话整个丢掉——而 `src/diary/compose.js` 里专为 manual 写的那条分支（`else if (session)`：**整段会话、不按自然日切**）正等着它。于是那条分支永远走不到，素材只剩 QQ inbox 一条路；`<DSH_HOME>/media/onebot` 不存在的机器上，点「写今天」就是 200 + `skip("no-inbox-dir")`，界面只显示「这一轮没有写成」。
  2. **turn/end 的项目维度分支不可达**。`src/diary/auto.js` 的 `onSessionEvent` 写着「有 agent 解析器走 agent 维度、解析器缺席维持项目维度」，但 `agentResolver` 由 `src/index.js` 无条件传入，而 `settleAgent` → `resolveAgentId` 的四个返回分支（已落定 / 标题前缀命中 / preset / `_unnamed`）**没有一个返回 null 或空串**——`if (resolved && resolved.agentId)` 恒真，紧随其后的 `if (resolved !== null) return;` 与再往下的 `projectRootOf` 分支在任何机器上都走不到。

  修法：手动路由在 `session/event` 里顺手留一份**有界的会话对象引用**（`sessionById`，容量 8，只存引用不 clone），`?session=` 命中就交给 `compose`；取不到时传 `null` 而不是拿别的会话顶替（写出「A 的声音 + B 的事」比写不出来更糟）。死代码按「项目维度已由 agent 维度取代」删掉——**不恢复项目维度的自动触发**，两个桶同时写会重复烧 token，#613 本来就是往 agent 维度改的；存量项目桶只读保留（面板仍能翻、能导出）。解析器缺席时也不再回落到项目维度：那种情况下没有任何身份可言，写出来的只会是 `_unnamed` 桶里一堆无名正文，改成记一笔 `agent-resolve-empty` 后返回。

  顺带一处同一现场的假成功：`compose` 原先在 inbox 缺席时**直接判死整次 compose**（`return skip("no-inbox-dir")`），而 inbox 只是一条素材来源。现在改成记下来继续走，最后与 `no-material` 一并回报，并把**推导出的目录**和 `hasSession` 带上——只说 `no-inbox-dir`，用户既不知道这个路径哪来的，也不知道会话那条路是不是也没走通。

  **CHANGELOG 0.16.0 那句「`agentResolver` 缺席时维持项目维度、行为与 v0.13 逐字节一致」从未成立**（解析器由 `src/index.js` 无条件注入）。历史条目按「不覆盖历史」保留原样，更正记在这里：项目维度已由 agent 维度取代，存量项目桶只读。

  测试 3,797 → 3,801（`test/api.test.js` +2、`test/diary.test.js` +2）。变异自证四条，各自只红对应那条：从 `compose` 调用里删掉 `session` → 只红「会话对象必须传下去」；不缓存 `sessionById` → 同样只红那条；解析器缺席时回落项目维度 → 只红「不回落」；agent 桶照排的同时也排项目维度 → 只红「项目维度不再被触发」。

## [0.17.2] - 2026-11-27

- **远程 embedding 用户的记忆块在 step 1 里一直是空的**（#786）。装配时等「查询向量预取」的上限原先写死 `PREFETCH_WAIT_MS = 250`（`src/inject.js`）。本地 ONNX 是进程内前向，250 ms 绰绰有余；但 `embedProvider: "openai"` 走的是远程 HTTP，实测 RTT 400~600 ms、抖动到 1 s，于是 step 1 几乎每次都在超时后放手、退回纯 BM25 或规则兜底，只有 step 2 才切到语义召回——**单步问答整轮用不上向量**，还让 step 1 与 step 2 的 runtime-context 多变一次（报告者的 `recall_runs`：15 次召回里 11 次如此）。

  改成按 embedding 路线取默认（`resolvePrefetchWaitMs`）：本地 / ollama 保持 250 ms（快端点行为逐字节不变），远程 `"openai"` 放宽到 1200 ms，覆盖 RTT 上沿加抖动。新增 `prefetchWaitMs`（0–5000，默认 `0` = 按路线自动）让用户自己压过判据；给了正数就一档作数，写小于 250 的值也照办。

  这不是「为了保险统统加延迟」：等待只发生在「这一帧确实没向量、且确有一趟预取在飞」时，预取先回来就立刻放行；正常步、工具轮、压缩、admission 刷新都命中不了这两个条件，零延迟。

  审计口径随之上移：判据取的是路线而不是实测 RTT——装配路径上没有可用的延迟历史，现测一次等于白打一趟网络。

  测试 3,791 → **3,794**（`test/issue-786-prefetch-wait.test.js` 三条：远程 500 ms 往返等得到、本地 500 ms 照旧放弃、显式 100 ms 压过路线判据；三处变异各自只红对应那条）。
- **同一件情绪被写成好几条边：喂给合并逻辑的实体 id 在同一个对象裂成多行时不稳定**（#784）。`sleep` 的情绪相位先把实体按名字收成一张 `Map`，同名多行时后者覆盖前者；而实体清单来自 `listEntities` 的 `ORDER BY last_seen DESC`，两个条件叠加，留下的反而是 last_seen **最旧**那行。last_seen 随每次抽取变化，于是同一个「助手」在不同轮次里解析到不同 id；合并逻辑按 `(from_id, to_id)` 找历史边，id 一漂就查不到，同一场合被一遍遍写成新边（报告者库里 4 条边有 3 条是同一件事，其中两条字面完全相同）。**合并逻辑本身是对的，错的是喂给它的 id。**

  改法是把「按名字取一行」换成「按名字取全部候选行」（`src/store.js` 新增 `findEntitiesByName`，`ORDER BY mention_count DESC, last_seen DESC, type, id`，顺序定死所以 canonical 稳定 = 最强那行）。情绪相位据此拿 canonical 写新边，但**查历史边、查升格标记时遍历同类型的全部别名 id**——散在兄弟行上的边本来就是同一条边的历史。同类型才算同一个对象，同名不同类型是真的两个东西。

  同名择优过的对象单列一份 `ambiguous`（名字 + 候选 id/type/mention_count）随相位返回，但**不混进 `dropped`**：`dropped` 记的是「没写成」，而这是「写成了、但不是唯一解」，两件事混在一起会让「降级不丢弃」的账读错。

  顺带修了报告者指出的另一处：面板的「N 条证据」直接数 `metadata.evidence` 数组长度，被 `memory_delete` 永久删掉的 id 也算进去，于是显示 3 条、点开只剩 1 条。现在按现存记忆过滤（`src/store.js` 新增 `existingMemoryIds`，一次 `IN` 查询问完，不做 N 次往返），数的才是「还能点开的证据」。

  测试 3,791 → 3,794（`test/sleep.test.js` 64→66 条、`test/graph-api.test.js` 30→31 条），三处变异各自只红对应那条：合并只走 canonical → 只红兄弟行合并那条；升格只标 canonical → 只红升格那条；`evidenceCount` 退回数组长度 → 只红证据计数那条。

- **事实段记的大多不是「你」：输入侧终于有了主体判据**（#602）。画像事实的输入此前是「这张卡看得见的一切记忆」，只按 scope 分区，没有 type 维度。工作过程高频产出的是 constraint / pitfall / decision，它们的自然主体是机器、代码和工具——本机实测 `profile_facts` 1,389 行里，来源 type 前四名是 history 326 / project 274 / pitfall 232 / decision 223，而真正关于人的 preference 只有 42 条。此前 standard 卡 636 条活跃事实在 1200 字符帽下只进 6 条，全是 git 分支、worktree 路径、pwsh 变量名。

  三处一起改，缺一处都不成立：

  1. **输入白名单**（`src/store.js` `FACT_INPUT_TYPES`）：`listFactInputRows` / `countFactInputRows` 只收 `preference`。放 store 侧是因为白名单必须与查询同一份，否则自动轮判「有输入」、实际收不到东西，每轮空转还推游标。history 与 decision 暂不收——判「主体是不是人」要逐条过一遍 LLM，误收风险大于收益。
  2. **出处类型**（`profile_facts.source_kind`，新增列 + `applied_migrations` 回填）：任一条支撑记忆是 preference 就记 preference，其余取第一条有类型的。只用于排序与回执直方图，不参与收不收的判定。`insertProfileFact` / `updateProfileFact` 都维护它（update 换了出处才重算）。
  3. **排序**（`listActiveFactsGrouped`）：`ORDER BY (source_kind = 'preference') DESC, updated_at DESC`。此前只有 `updated_at DESC`，「最近被动过的」永远排前，而 preference 写过一次就不再动，于是被更新的工作类事实永久压住。

  prompt 侧同步加了主体硬约束（`src/lang.js`，中英各一份）：「一条事实必须关于用户本人；主体是机器、代码、工具、仓库、某次工作过程的，一律不写；材料里没有关于用户的新信息就输出空 ops」，并把 add 的括注从「新偏好、新进展、新约束」改成「主要是偏好与习惯」。

  两个容易漏的回执问题一并处理：全窗候选都被白名单挡掉时不报 `noop` 而是 `ok` + `cursorOnly`，游标推到窗口末尾——否则游标（只认 ok 轮）永远停在原地，每轮 dream 重扫同一批明知不可用的行，回执还谎称「没有新记忆」；被挡掉的 type 分布记进 `detail.skippedByType` / `detail.inputKinds`，白名单过严时看得见。

  本机同一库同 standard 卡的前后对照：改前注入 8 条（出处含 preference 0 条，内容全是 git/worktree/pwsh）；改后 12 条，**出处全部含 preference**，内容如「称呼用『你』不用『您』」「推远端分支与开 PR 必须先经本人当轮同意」「机械改动与功能改动分开提 PR」「导出要有进度显示」。测试 3,787 → 3,790（`test/profile-facts.test.js` 22 条），三处变异各自只红对应那条。

- **后台 LLM 调用的 `purpose` 用了 `"compaction"`，被代理层当成 DSH 原生压缩永久 422 拒绝——巩固轮 9 天没成功过一次，画像事实维护跟着全停**。最初写 `purpose: "compaction"` 只是想借用「后台通道」的配额分类（这条字段在 DSH 的公开类型里就是个自由字符串 `purpose?: string`，没有枚举），结果撞上了代理层对 DSH 原生压缩的封堵：bili 的宿主半会把这个值塞进请求头 `x-bili-plugin-purpose`，代理半看到 `agent=dsh && purpose=compaction` 就认定这是「DSH 原生压缩调用」，返回 422 `dsh_compaction_refused`（理由是原生压缩落地的 checkpoint 会永久遮蔽原始历史、毁掉代理自己的压缩底座，bili #1729/#1772/#1206）。**这个拒绝是 terminal 的**，重试每一次都是同样的 422。

  代价是静默的：本机实测 2026-11-18 起到 11-26，巩固轮 `dream_consolidate` **48 次全失败、0 次成功**，`llm_audit_logs` 里每条都是这个 422；而画像事实维护挂在巩固轮之后（`src/index.js` 的 `profileChain`，前一轮 `rep.ok === false` 就整段 `return`），于是 `profile_facts` 从 11-17 之后 **9 天零新增**——同期 `memories` 每天照常写（最多一天 230 条）。界面上看不出任何红字，配置开关也全是 true，只是这个功能再也产不出东西。`sleep` 相位不受影响（purpose 是 `sleep-conflict`/`sleep-pattern`/`sleep-affective`），所以「记忆还在整理」的观感还在，更掩盖了故障。

  修法是把这个值换成一个插件自有、带前缀的名字，并收进一个常量：`src/llm-session.js` 新增 `BACKGROUND_PURPOSE = "dsh-mneme-background"`，6 处调用点（`src/dream.js` 的 narrative / consolidate / summarize 三条，加 `src/profile-digest.js`、`src/profile-extract.js`、`src/profile-facts.js` 各一条）全部改引用常量，不再写字面量。**换值不影响继续走后台通道**：代理侧判 side request 的条件是 `purpose !== undefined && purpose.length > 0`，只要求非空，不认具体值。DSH 侧也没有副作用——它读 purpose 只有一处 `requestIdentity.purpose === "compaction" ? { "x-deepseek-harness-compact": "1" } : {}`，换名只是不再带那个标记头。

  **测试 3,787 → 3,788**。除了把 `test/llm-message-source.test.js:74` 的断言跟着改值，新增一条静态形状锁：正则 `/purpose:\s*["'`]compaction["'`]/` 扫 `src/` 全部 `.js`，命中即红。**为什么必须是静态锁而不是运行时断言**：6 个调用点里只有 dream 那条有测试桩覆盖，profile-digest / profile-extract / profile-facts 三条在测试里根本不会被调到——运行时锁不住新写法，而这次事故的形态恰恰是「新加的调用点照抄了老写法」。变异自证：把 `src/dream.js` 一处退回 `"compaction"`，形状锁立刻转红；改回后 6 条全绿。

## [0.17.1] - 2026-11-24

- **新开的会话里找不到人格入口：那一行在 blank 相位整段不渲染**。人格按钮注册在 `conversation.session.header.actions`，而宿主 `ConversationHeader` 对 blank 会话传 `hideChrome = blank`，`ConversationSessionHeader` 里 `titleCluster`（含 `headerActions`）与 `headerUtilities` 又整段包在 `{!hideChrome && …}` 里——于是会话一新建，这个入口就没地方落，得先发一条消息才出现。界面上表现为「绑定不了人格」，其实是控件不在。

  修法是给同一个组件再挂一个相位。宿主 hero 相位渲染 `heroWorkspaceRow`，里面有一格 `conversation.hero.options`（`{sessionId === undefined ? null : <div className={css.heroOptions}>…}`，插槽声明 `kind: 'list', scope: 'session'`），空着时宿主用 `.heroOptions:empty{display:none}` 收起来。`registerPersonaSessionSeat` 因此在原注册之外再注册一条 `conversation.hero.options`（id `dsh-mneme:persona-session-hero`，与原 id 不同——两个插槽都是 list 型，同 id 会撞）。两个相位互斥：hero.options 只在 hero 渲染、header.actions 只在非 blank 渲染，所以不会出现两个入口。

  hero 行跟工作区名、preset 控件并排，宽度紧，所以组件加了一个 `compact` 变体，只收尺寸（高 24→20、字号 12、图标 13→12、`maxWidth: 160` 且窄时省略号收尾），**文案一字不动**——「人格：<卡名>」缩成只剩图标，别人就得先点一次才知道这是什么。`title` 改成把完整标签拼上，省略时也能悬停看全。菜单不受影响：它已 portal 到 body（上一条 #769），不在这一行里。

  **测试 3,751 → 3,753**。这一条不锁字符串，而是把 `registerPersonaSessionSeat` 抽出来真跑一遍，用假 `ctx.slots` 数它往哪几个插槽注册、注册的 id 与 render 传了什么——「`conversation.hero.options` 出现在源码里」这种断言挡不住「写了但 inject 到别处」。第二条锁 compact 只是收窄不是换一种入口：标签文本节点必须与图标紧邻且中间没有 `compact` 三元，否则「小屏把标签藏了」也能全绿。变异自证四次：删掉 hero 那条注册 → 只红第一条；去掉 `compact: true` → 只红第一条；把标签改成 `compact ? null : …` → 只红第二条（第一版这条变异**没红**，因为原断言是「标签只出现一次」，而 `compact ? null : h(…)` 恰好也只出现一次——补上结构性断言后才真正锁住）；**只删掉 hero 的 `inject: (sessionId) => ({ sessionId })`、保留注册本身 → 第一版也全绿（复核时抓到的，同样是「字符串断言挡不住功能缺失」）**。最后这条才是真正危险的坏法：座位注册了、`render` 里也照着写了 `props.sessionId`，但 inject 从没把值注进去，于是 `reload` 首行 `if (!sessionId) return undefined` 让 state 永远 null、`if (!state || state.enabled !== true) return null` 直接不占位——功能等于没修，而断言全绿。现在这条测试把两个座位的 `inject` 都真调一遍，用具体 sessionId 核对返回值，删掉 inject 必红（154 pass / 1 fail，只红第一条）。

  **blank 会话的真像素证据**：用假 `__ModuleLoader__` 把 `client.js` 跑起来，只挂宿主 hero 那一格（blank 相位 header.actions 本来就不在树上）。修复前该页面的 inject 清单是 `sidebar.panellist | sidebar.footer.action | conversation.session.header.actions`，`hero.options registered: false`，hero 行里只有工作区名。修复后清单多出 `conversation.hero.options`，`heroOptions empty: false`、`display: flex`、按钮 125×20 落在行内、命中测试取到按钮自己、标签是「人格：冷静审计员」；点开菜单背景 `rgb(31, 32, 35)`、`parentElement: BODY`、命中在菜单内，选中「刻薄编辑」后标签即时变成「人格：刻薄编辑」且菜单关闭。截图前后各一张。

- **会话头的人格菜单点开是零像素：底色引用了一个不存在的变量，菜单又被头顶栏裁掉（#769）**。issue 说「点开没反应」，其实是菜单已经渲染出来了，只是看不见也点不到。两个独立的成因叠在一起，修掉任何一个都还剩一半：① 菜单的 `background` 写的是 `var(--mneme-card-bg, #ffffff)`，而这个变量**全包只有这一处引用、从来没有定义过**，于是回落到白底；同一行的 `color` 却是 `inherit`，深色主题下继承到浅色文字——白底白字。② 菜单原本作为按钮的兄弟节点留在顶栏那一行里，而那一行有 `overflow: clip` 与 `mask-image`，菜单的 `top` 又是 `rect.bottom + 6`（必然落在行下边界之外），于是被裁成零像素：即便颜色改对，也仍然看不见、点不到。

  修法分两处。菜单改走 `reactDom.createPortal(..., document.body)`，与文件里既有的 `PipelineHeaderEntry` 同一条路子，从此不受顶栏的裁切影响；配色换成宿主 token（`--dsw-alias-bg-layer-1` / `--dsw-alias-label-primary` / `--dsw-alias-border-l2` / `--dsw-alias-state-error-primary`），深浅色主题都读得清。但 portal 一出去，`rootRef` 就不再包含菜单节点，原来那句「点在外面就关」会把点菜单项也判成点外面、`open` 先被关掉再执行选中——所以同步加了第二个 `menuRef`，`onDown` 里两个 `contains` 都算「在里面」，点触发按钮不误关、点菜单项能正常选中。Esc 关闭、选中后关闭并即时更新文案、`maxHeight` 内部滚动、停用的卡置灰、人格总闸关掉时整个入口 `return null`，这些行为一条没动。

  **测试 3,748 → 3,751**。三条各自钉一件事：菜单必须经 `createPortal` 挂到 `document.body`（同时断言 `position: fixed` 与 `top/left` 仍在，防止 portal 了却退回文档流）、外部点击的判定必须同时认 `rootRef` 与 `menuRef`（并断言旧的那句「只认 rootRef」写法必须不存在，否则等于没改）、以及全包 `var(--mneme-*)` 的引用必须都有定义（放行 `--mneme-chart-` 这个拼出来的前缀，其余一个都不能悬空）。第三条是**类别级**的守卫：这类「引用了一个没人定义的变量、回落到写死的白」的毛病，光靠改这一处治不了根，往后新写的 token 也会犯。变异自证三处各一次：拆掉 portal → 只红第一条；外部点击退回只认 `rootRef` → 只红第二条；底色退回 `--mneme-card-bg` → 只红第三条。

  **真像素证据**（不只是「测试绿了」）。搭了一个最小宿主页，复刻顶栏那格的真实约束（`overflow: clip` + `mask-image` + 30px 高），用假 `__ModuleLoader__` 把 `client.js` 跑起来，判据是 `document.elementFromPoint()` 能不能取到菜单自己——被裁掉的元素在裁区外取不到自己，这比看截图更硬。修复前：底色 `rgb(255, 255, 255)`、文字 `rgb(243, 244, 246)`（白底白字，现象复现）、`parentElement: SPAN`、命中测试落到 `DIV#stage`、`HIT_INSIDE_MENU=false`，截图里菜单**一个像素都没有**。修复后：底色 `rgb(31, 32, 35)`、文字 `rgb(243, 244, 246)`、`parentElement: BODY`、`HIT_INSIDE_MENU=true`，菜单完整可见（224×154，位于按钮下方 6px）。

## [0.17.0] - 2026-11-22

- **情绪注释偶尔出现双句号：句点类收口、语气符让位（#764）**。开着 `sleepAffectiveEnabled` + `affectiveInjectEnabled` 时，注入里会冒出「…按 occasion 处理。。这是场合性的，不要当作一贯表现。」——两个句号黏在一起。原因在渲染层：`affectiveNote` 的中文模板在 `${why}` 后无条件接一个「。」，而 `why` 是 sleep 侧模型写的理由，天然自带句末标点；英文模板同构（`; reason at the time: ${why}` 后面恒跟 `". Occasion-bound…"`，于是 `..`）。**改的是拼接，不是存储**：`metadata.why` 一个字不动，面板、导出、账本读到的还是原文。

  第一版打算把所有句末标点（含 `！？…`）一并剥掉再统一补「。」，自查时否掉了——那会把「她怕吗？」改成陈述句、把「她怕…」抹成句号收尾，等于用标点偷偷改写模型说的意思；而且 `why` 只由标点组成时还会拼出「当时的原因：！」这种空标签。所以两种尾巴分开处理：**句点类**（`。．.`）只是分句符号，剥掉后由模板统一给一个，连串 `。。。` 也收成一个（正则用 `+` 不是单个）；**语气类**（`！!？?…`）带意思，保留原文，改成让模板的终止符**让位**——有语气符就不再补「。」，也不出现「！。」这类叠标点。中英各写一套判据，不共用一条正则（英文只有 `.` 算句点类）。`why` 为空或只剩标点、`undefined`/`null` 时，整段「当时的原因」不出现，退回与之前逐字节相同的文案。

  测试 3,736 → **3,738**：`test/lang.test.js` 锁四组形态（句点类五种含尾部空格都收成一个、语气类三种保留且后面不许跟句号、只剩标点或为空时与缺省渲染完全等价、英文同构且无 why 时文案逐字节不变）；`test/affective-inject.test.js` 补一条端到端——走真实 `saveRelation` → `inject` 链路，确认注入里没有 `。。`/`．。`，同时断言库里的 `why` 与写入值逐字节相同（防止归一化从展示层漏进存储层）。变异自证五处各红一次：why 完全不剥离（退回原 bug）、只剥一个句点（连串会漏）、语气符一并剥掉（问句变陈述）、去掉空标签兜底、英文模板不退让。
- **切到本地嵌入后新写入的行一律没有模型指纹（#765）**。issue 报的是现象：本机 6008 条非空 `embedding` 里 `embedding_model` 都记着 `Xenova/bge-small-zh-v1.5@cls#dd63bfc1`，另有 239 条是 NULL，且 NULL 那批的创建时间（11-18 17:00Z 起）与切到 local provider 的时点完全吻合。指纹本身不是装饰：`needsEmbeddingFor()` 的 WHERE 里写着 `embedding_model IS NULL OR`，**NULL 恒被判 stale**，于是真正丢了出身的行会被当成永远还不完的欠账，状态页的 stale 计数从此说不清。

  根因是调用点没传参，不是 store 没存。`setEmbedding(id, vector, modelHash)` 一直有第三个参数，`modelHash !== undefined` 时才写列（旧调用方省略就一直不动那列，这个宽松语义保留）；而 service 的两条 `embedSingle` 分支——`scheduleEmbed` 与 ready-gate 的 `flushEmbedPending`——都只写了 `setEmbedding(memory.id, vec)`。本地 embedder（`local-embedder.js`）**没有 `schedule()`**，所以它的每一笔写入都走这两条分支，一行不落。向量索引那条独立的写入口 `vector-index.saveEmbedding(id, vector)` 同样只转两个参数，`dream.js` 的四处补建与 `dream/sleep.js` 的冲突回填因此也都不带指纹。

  指纹必须在**发请求之前**取快照。`embedSingle` 是异步的，模型在这段时间里换了（切 provider、改 pooling）时，回来再读 `embedder.modelHash` 会把旧模型的向量盖上新模型的名字——那比留空更糟：留空只会被判 stale 重嵌，标错会让失配的索引看起来「已经对齐」，从此不再重建。所以 service 两处都是 `const model = embedder.modelHash;` 放在 `.then` 之外，写回时用这个快照。`vector-index.saveEmbedding` 改成接第三参并由调用点传，而不是在索引层自己读一个 `modelHash()`——索引层手上只有 `vector_meta` 里的当前值，在切换的空窗里读它同样是冒名。`dream.js` 的 `reEmbedMemory`、`collectVectors`、`collectCandidateVectors`、`maintainIndexAfterDream` 与 `dream/sleep.js` 的冲突回填五处各自把自己 embedder 的指纹传下去。

  **存量 238 条 NULL 不动。** issue 里问过要不要就地兜底（从 `vector_meta.model_hash` 反填），不采纳：那批向量是哪个模型产出的事实上无从确认，兜底等于替旧向量冒名，正好是上面那条「比留空更糟」。留着 NULL 会被继续判 stale，重嵌之后自然带上指纹——诚实比干净重要。

  **测试** 3,736 → **3,748**（`test/embedding-model-provenance.test.js` 十条）：embedSingle 分支写入即带指纹；请求悬停期间换模型、落库仍是产出这条向量的那个模型；ready-gate 排队后补跑的路径同样带指纹（只修 `scheduleEmbed` 会让一半写入仍是 NULL）；`vector-index.saveEmbedding` 转发第三参；dream 的合并重建、叙述条重嵌、`action: "update"` 重嵌三条独立路径各自落对模型；sleep 冲突相位的向量回填同样带指纹（这处是复审时发现的第二条裸路径：它走 `embedder.embed()` 批量嵌，与 service 和 dream 两边都不共用代码，改了没人拦）；local 风格连写五条后 `countNeedsEmbeddingFor(model)` 必须是 0（这条直接钉住 issue 里那个「stale 永远还不完」的症状）；存量 NULL 行**仍**被判 stale（钉住不做兜底的取舍，兜底一加这条就红）。变异自证八处各一次，每处都让对应的锁变红：`scheduleEmbed` 不传 model → 3 条红、`flushEmbedPending` 不传 → 1 条、指纹改成 await 之后再读 → 1 条、`vector-index.saveEmbedding` 丢掉第三参 → 3 条、dream 重建不传 → 1 条、`reEmbedMemory` 不传 → 1 条、`maintainIndexAfterDream` 的 update 分支不传 → 1 条、sleep 冲突回填不传 → 1 条。

- **日记静默失败现在会落盘：总账、触发侧失败、面板可见（#760）**。#758 复盘时发现一个比 bug 本身更麻烦的事：那 24 小时里日记一次没写，磁盘上**一个字节的痕迹都没有**——`runs.jsonl` 连一行 skip 都没有，报告人只能靠「今天怎么没日记」发现。根因是诊断面全挂在落点上：桶内账本的位置由「算出来的目录」决定，而最需要留痕的两种失败恰好是**目录算不出来**（`project-unknown` 项目标签缺失、`agent-invalid` 身份形状不合法）。`root` 为 null ⇒ `auditFile` 也是 null ⇒ `audit()` 直接 return。桌面端又没有控制台可看（`app.asar` 里读不到，`%APPDATA%` 下只有十月的 crash 日志），于是失败真正变成了静默。

  现在多加一本**总账**，落点固定在日记根目录（`<memoryDir>/diaries/runs.jsonl`），与落点算不算得出来无关。写入口收在一处：`compose.js` 的 `recordRoot(record)` 负责补 `v`/`ts` 与换行，`diaryRootAuditPath()` 负责算路径，三层（compose 自身、触发侧、接口）都走它，不各拼一份格式。三类此前无声的失败各自补上：① 落点算不出来时记 `skipped` + `agent-invalid`/`project-unknown`，带上 agentId、projectRoot、chatId/sessionId——**这条分支以前连 skip 都不写**；② compose 抛出未捕获异常时记 `failed` + `compose-threw`，然后**原样把异常抛回去**（不能吞，调用方还要靠这次 reject 判失败）；③ 触发侧的三种失败（`agent-resolve-failed`、`timer-scan-failed`、`timer-tick-failed`）走新增的 `composer.noteFailure()`——它们根本到不了 compose，以前只有一行 `log?.warn`。`auto.js` 里另三处（`runOne` 的 compose failed、`catchUp` 的 agent/project 两条）**故意保持只 warn**：compose 出口已经记了 `compose-threw`，同一次失败记两行会让「跑过几次」失去意义。

  面板跟着能看到原因：`GET /diary` 的返回体多一个 `rootAudit`（按 `projectRoot` 精确过滤，不回退成「全库都给你看」；老 composer 没实现时退回空数组而不是 500），日记页 footer 现在画两本账——「最近运行」与「没写成的原因」，各取末 6 条。日期用本地时区拼，不能 `toISOString()`（UTC 会让北京时间早八点前显示成前一天）。控制台日志文案**保持旧措辞**：`record()` 的第四参 `logText` 让 kebab reason 只进磁盘，`log?.warn` 照旧打 "diary timer scan failed"——旧日志和既有测试都按那句话搜。

  **只接项目页救不了 #758 现场**（这条是自查出来的设计漏洞）。项目日记页读 `GET /diary`，而 #758 出事的是 **agent 日记页**：`DiaryLibraryPanel` 读 `/diary/library`，根本不碰 `/diary`；更关键的是 `/diary` 第一件事就要 `project`，而 agent 桶的落点是 `agents/<agentId>/`、**没有 projectRoot**——照原方案，最需要看原因的那一页一行都拿不到。于是 `readRootAudit` 的问法扩成三种：给 `agentId` 按 agent 过滤、`agentOnly` 只取 `agentMode === true` 的行、都不给返回空（绝不退成「全库都给你看」）；另开一条 `GET /diary/agent-audit`，**「不带 agent」是合法问法**（#758 现场 `diaries/agents/` 下只有 `sessions.json`、页面根本拿不到 agentId，这种「一次都没跑起来」正是要看的情况），给了 agent 就用 `isBucketName` 校验、路径语义的名字回 400 `agent-invalid`。面板侧选中 agent 桶时带 `?agent=`、选中项目桶时改问 `GET /diary?project=`、一本都没选中（或压根没有桶）时问 agent 域，读失败只置空不显示假的「一切正常」。**只问 agent 域同样不够**——那会让项目桶上摆一排人格的失败，比不显示更误导；两种桶问的是两个问题，就得分两路问。另修一处会漏记的：`agent-resolve-failed` 发生在「还不知道身份」的时候，原先不带 `projectRoot`，于是 `readRootAudit({ projectRoot })` 永远过滤不到它、项目页看不到真正让今天没写的那一下。现在先从会话的 `header.cwd` 取（读失败也只是不记这一字段，不许因诊断自己抛错而丢整条记录），取不到就不写这个键——宁缺，不把失败记到别人项目头上。

  **第二轮评审又四条，全部核实属实。**① 聚合视图不分人：一本桶都没有时页面问的是「agent 域全部」，`alice` 和 `bob` 同一天都没写成，页脚只有两行一模一样的「身份解析失败」，用户分不清哪条是谁的——`diaryAuditLine` 加 `showAgent`，只在聚合视图把 `agentId` 写进行内，单本视图保持紧凑。② 切桶会串账：从 A 桶切到 B 桶时旧的 `rootAudit` 还躺在 state 里，`dead` 只挡迟到的响应、管不了已经存下来的那批，于是 B 的响应回来之前页脚把 A 的失败当成 B 的摆出来——改成把结果**与它对应的问法一起存**（`{key, rows}`），只画 key 与当前问法一致的那批，不一致就短暂空着。③ **写入失败后不刷新**：服务端刚记下 `compose-threw`，客户端却在非 2xx 分支 `return` 掉了、`tick` 不动，于是「为什么没写成」要等用户手动重读才出现，等于白记——`runCompose` 与 `DiaryPane` 的失败分支（含网络异常）都补上刷新。④ 触发侧失败缺运行域：`agentResolver` 抛错那行没有 `agentMode`，`readRootAudit({ agentOnly: true })` 直接把它排除掉，而那正是「连桶都没有时最该看到的原因」；`timer-scan-failed`/`timer-tick-failed` 同样按这一轮实际扫的是不是 agent 名单补上（项目模式的记录仍不带这个字段，两边不串）。

  **测试** 3,723 → **3,736**：先前所有日记用例只验「写成功」与「桶内账本写了 skip」，没有一条验「落点算不出来时磁盘有东西」——这正是 #758 能潜伏 24 小时的原因。新增 6 条锁总账（项目根为空 / agentId 不合法 / 正常写入不重复记 / compose 抛出时记完再抛 / 触发侧失败也进总账 / 没有 noteFailure 时退回只 warn），2 条锁项目维度（身份解析失败带上 `projectRoot`；没有 cwd 时**不硬填假路径**，宁缺也别记到别人项目头上），2 条锁本轮第 ④ 条（解析失败与 agent 名单扫描各自标上 `agentMode`，且**从真实触发走到 `readRootAudit({ agentOnly: true })` 真的读得回**——桩 composer 只能证明「传了什么」，证明不了「按 agent 域问得到」，而 #758 现场坏的正是后者），1 条锁 `readRootAudit` 的项目过滤（读得回自己那行、不同项目互不串、什么都不问时返回空而不退成「全库都给你看」）。`test/api.test.js` +4 锁接口（`/diary` 两本账都按项目过滤且带 limit、老 composer 不 500、agent 页按 agentId 与按 agent 域各一次问对参数、路径语义的 agent 名一律 400 而老 composer 仍 200）。变异自证五处各一次：删掉 `!root` 分支的 `recordRoot` → 前两条红；删掉 `compose-threw` 记录 → 第三条红；删掉 `composer.noteFailure(...)` 调用 → 触发侧那条红；抹掉解析失败的 `agentMode` → 项目那条与 agent 域读回那条一起红；抹掉定时扫描的 `agentMode` → agent 名单扫描那条红。跨层验证另跑一次：`src`/`lib` 五对文件 md5 逐对一致（`npm run sync` 在 `dsh-mneme/` 子目录里跑），`node --check` 过六个改动文件。新路由同时进 `SECURITY.md` 的开放读清单——`test/security-doc.test.js` 拿装配出来的真实路由双向比对，漏登记会直接红（这次就是它先响的）。

- **agent 日记桶第一天永远开不了张：名单来源、身份丢失、桶键三处（#758）**。现场是 `diaries/agents/` 下只有 `sessions.json`（3 条会话 → agent `standard`），一个 `<agentId>/` 桶都没有；此后 24 小时零写入，连 `runs.jsonl` 的 skip 记录都没有——素材经 SQL 复算完全够（11-17 58 条 / 11-18 71 条 / 11-19 44 条），模型一次没被叫。

  三处各自独立，缺一条都还是哑的：① **名单来源错了**。`knownAgents()` 只扫「已经写过日记的桶」，而建桶发生在写入时，于是桶不存在 ⇒ 名单为空 ⇒ 定时巡检与启动补写都 `Promise.all([])` 直接 resolve，不建桶、不写账本、不留痕迹。权威来源改成 `agents/sessions.json` 的映射值（`settleAgent` 在 turn/end 时就写下了），并与已有桶取**并集**——手工建的桶、旧版遗留的桶即便不在映射里也该继续被巡检，收紧成「只看映射」会让那些书从此不再更新而界面上看不出来；空目录不进名单（建了一半的不该让巡检每天白跑）。② **身份在调度层就丢了**（这条不是「没建桶」，建桶治不了）。`scheduleAgent(agentId, …)` 把 `payload` 原样放进 `pending`，却没把 `agentId` 存进去，而 `runOne` 恰恰从 `payload.agentId` 取身份——一路 `undefined` 下去，`diaryAgentDir` 拿空 id 返回 null，`compose` 落 `agent-invalid`；更糟的是 root 为 null 时 `auditFile` 也是 null，连那条 skip 都写不出来。这就是「手工建好桶之后仍然毫无动静」的原因。③ **桶键两套口径**。清单给 agent 桶的键是 `agents/<agentId>`，而 `library/entry` 路由拿 `isBucketName` 直接校验——那把尺按「单层目录名」设计、显式禁 `/`，必然 400 `bucket-required`，面板永远卡在「正在读…」。桶键解析现在抽成 `resolveBucketDir` 一处：剥掉 `agents/` 前缀后同一把尺量剩下的那段，清单、单篇读取、路由白名单三层同一个判据，`agents/../x` 一类仍然照样 400。

  **测试** 3,718 → **3,723**：`test/diary.test.js` 钉 `scheduleAgent → runOne` 的 `agentId` 传递（原来这条链完全没有用例，所以 bug 一直没被测出来）；`test/diary-agent.test.js` +2 钉 `knownAgents` 的两面（桶还没建时从映射出名单、有日记的旧桶仍被巡检而空桶不进）；`test/api.test.js` +2 钉 agent 桶键（清单列得出来就必须读得到、多级与越界键仍回 400）。变异自证三处各一次：还原 `pending.set` 丢 agentId → 第一条红；`knownAgents` 退回只扫已有桶 → 后两条红；路由退回裸 `isBucketName` → agent 桶键那条红。

- **情绪页把后端早就给全的文字接上页面，评审提的十七处一并修掉（#750）**。`#729/#732/#733/#734` 合并后，聚合端点一直在给 `why`、`downgradedFrom`、`valence`、`originals`、`firstSeen`、`next` 游标与 `person`/`emotion` 过滤参数，账本行也带着 before/after 摘要——前端一个都没消费，「数据在、界面没显示」。本次全部上页面：`why` 两行截断、全文进 `title`（并补 `tabIndex`，否则键盘与触屏都拿不到全文）；`downgradedFrom` 降级徽标摆在主行；`valence` 与归一组原词进 meta；首页即按游标模式取（边帽放宽到 `4×limit`），主列表与归档区各自「加载更多」，有游标可翻时截断提示让位；`person`/`emotion` 过滤 Enter 生效、草稿与生效态分开、一键清除，过滤下的空态有自己的文案；账本行读 before/after，改词显示词面变化、其余四类显示档位与归档态迁移。

  CodeRabbit 随后提了 17 条（2 Major + 15 Minor），逐条核到代码里**全部属实**，没有一条是风格挑刺。三处会真出错的：① **筛选请求失败会整页早退**，把输入框与「清除过滤」一起藏掉，带着生效中的过滤读崩一次就只剩离开页签一条路——现在错误改在结果区摆，筛选栏照常可用，另给就地重试；② **翻页与重取没有代次**，旧筛选的续页在飞时提交新筛选，返回后仍往新结果上追加并用旧 `next` 覆盖新游标（归档区同病：恢复操作触发重取后，续页仍可拿恢复前的游标跳页）——加 `mainGen`/`archGen` 两个代次，重取即作废旧页并在写任何状态前校验；③ **`slice(0, 50)` 静默截断**（这是 `src/api.js` 里的存量代码，是本页的分页能力才让它可触发）：51 条边的组只做前 50 条，被丢的边不进 `failures`，回包是 `applied:50, failures:[]`，面板当整组成功——改成超限整组 `400 too-many-edges`（带 `limit`/`got`），在写任何一条边之前退出，宁可整组拒不半做。

  其余十处：账本按 `op` 一律画箭头，`promote` 幂等复用（before 已是 `promotedToTrait:true`）与重复 `archive`/`restore` 都显示成没发生过的迁移——改按前后值判，并给坏 JSON 一条「有原文却解析不出就留空」的兜底；`Escape` 未 `stopPropagation`，取消改词会把整个面板一起关掉；`isComposing` 未判，输入法组合期按 Enter 就把半截词提交了；`downgraded` 文案写成「曾按稳定倾向记，后降回场合」，而相位代码是**写入前**驳回模型提议、边从未按 trait 存过；情绪筛选只比归一主词，用户填自己写过的原词（「高兴」，组主词「开心」）得零结果；`why` 只靠 `title` 给全文；归档响应丢掉 `truncated`，扫到上限时显示成「归档区是空的」；归档续页 `res.json().catch(() => null)` 把坏正文当空页，游标一并丢掉；唯一原词不同于主词时被隐藏。

  **测试** 3,717 → **3,718**（`test/client.test.js` 三条从「数源码里的字符串」改成真行为：`journalDelta` 整段抠出来跑 11 条断言含幂等与坏 JSON、翻页锁 `onClick: loadMoreMain` 与 `next: page.next` 与追加而非替换、过滤锁 `affectiveUrl` 里两个 `q.set` 都真的写进查询串；`test/graph-api.test.js` +2 锁后端两处行为：原词过滤命中整组且不在组里的词仍不命中、51 条边整组 400 且 50 条不被拒且拒时一条边都没写脏）。变异自证：把 `slice(0, 50)` 与「只比主词」还原 → 两条新用例同时红。

- **切卡竞态、卸载时序、请求体形状、半份摘要：评审提的五处，全属实（#752 复审）**。CodeRabbit 在 #752 上留了 5 条，逐条核到代码里都成立，不是风格挑刺——
  ① `lib/client.js` 的 `loadDigest` / `loadFacts` 都是 `useCallback([])`，闭包里的卡名永远是首挂那一个，只有 `digestSeq` / `factsSeq` 序号挡着。序号只治同卡内乱序，治不了**切卡**：A 卡生成期间切到 B，A 的响应回来序号是新的，把 B 的摘要盖成 A 的。现在改用 `factsAgentRef` 认卡（成功与失败两条分支都判），手动蒸馏与生成摘要两条写路径也各自先取 `const key = factsAgent`，回执对不上就丢。
  ② 页头「重试」只重读画像/persona/features/diary，**没重读摘要**——首次 GET 失败后摘要停在 error 态，生成闸关着时页面上再没有别的入口。现在 `tick` 的 effect 里补一次 `loadDigest`。
  ③ `POST /profile-digest/generate` 在 `parseBody` 之后直接读 `body.agent`。`JSON.parse("null")` 恒成功返回 `null`，下一行就抛 TypeError，而抛点在 `queued.then` 之前、外层同步 catch 接不住——请求既不回包也不落 500。补上与 `/ids` 路由同款的形状守卫，错误码沿用 `invalid-body`。
  ④ 卸载只 `await dream.dispose()` 就 `store.close()`，而画像维护与摘要重蒸馏挂在巩固轮之后的 fire-and-forget 链上：还在飞的 `composeFor` 会在关库之后写、写失败，摘要停在旧修订号上、面板仍说它是最新的。现在这条链串成 `profileChain`（一轮接一轮，不交叉写同一批卡），卸载时 `await profileChain` 之后再关库。
  ⑤ `parseDigest` 逐节 `filter` 掉不合格的小节、拿剩下的当成功落库——摘要悄悄少一节而修订号是新的。改成全或无：`raw.every(isValidSection)` 不成立就整份 `null`（= unparseable → failed），与本文件开头「绝不拿残缺输出冒充摘要」的口径对齐。

  **测试** +4：切卡的判卡守卫（含两条写路径与各自的失败分支）、卸载等链再关库、`null`/`[]`/`"str"`/`42` 四种坏体一律 400 且合法 `{}` 仍走默认卡；`parseDigest` 一好一坏必须整份拒收。变异自证：删掉形状守卫 → 坏体用例立刻红（12 pass / 1 fail），恢复后全绿。

- **第三轮又四条：agent 类型静默降级、单节冒充摘要、序号被抢（#752 第三轮）**。CodeRabbit 第三轮提 4 条，3 条属实、1 条是测试质量问题，都已处理——
  ① `POST /profile-digest/generate` 的 `{"agent":42}` 是合法 JSON，也能过形状校验，原代码把数字静默转成默认卡 `""`：默认卡有事实时，这次请求会拿默认卡去蒸馏、把它的摘要盖掉，而调用方以为自己操作的是 42 那张卡。现在 `agent` 存在但不是字符串一律 400 `invalid-agent`，缺省与空串仍走默认卡。
  ② `parseDigest` 的节数下限原来只卡「非空」，而 prompt 和本文档写的都是「2—6 个小节」：模型只吐一节时照样落库并报成功。补 `MIN_SECTIONS = 2`，与 prompt 对齐；夹具里的单节摘要一并改成两节（只改断言会让这条约定在测试里继续隐身）。
  ③ `loadDigest` / `loadFacts` 原先把 `++digestSeq.current` 放在函数最开头。A 卡保存回执迟到触发刷新时会先把共享序号推进，B 卡在飞的响应随即因序号不符被丢、A 卡的又因判卡被丢——**两张卡都白等**，B 可能一直显示「读不到事实」。改成入口先判卡、不属于当前卡的读取既不发也不占序号；响应侧的判卡保留（那是处理「请求发出后才切卡」）。
  ④ 测试质量：原来的判卡断言只数源码里守卫字符串出现几次，没真跑跨卡加请求 reject 的路径。现在补上两条写路径的失败分支守卫（`runFacts` / `generateDigest` 的 catch 在写结局前先判卡），并把「先判卡再占序号」的顺序也锁进断言。

- **过期判定拿毫秒精度的时间戳当锚点，同毫秒写入时永远判不出过期（#752）**。「Agent 眼中的你」摘要的 stale 原先用 `profile_facts.updated_at` 的 `MAX` 对比摘要里记的锚点。可 `updated_at` 只有毫秒精度，而生成摘要与修正事实完全可能落在同一毫秒里——锚点一字不变，`>` 判为 false，改过的事实不会提示过期，面板把旧摘要当新的显示。不是测试抖动：本机实测「添两条事实、立刻改一条」300 次，**221 次锚点根本没前移**。

  修法是换锚点不换语义：改用该卡 `profile_fact_journal` 的 `MAX(id)` 作修订号。journal 的 `id` 是 `INTEGER PRIMARY KEY AUTOINCREMENT`，每次 add/update/archive 都在 `applyOps` 的同一事务里落一行；`pruneProfileFactJournal` 只按 `id DESC LIMIT keep` 裁最老的那批，`MAX(id)` **永不回退**——单调、免费、不需要新加一列计数器。表列从 `facts_max_updated_at TEXT` 改为 `facts_revision INTEGER NOT NULL DEFAULT 0`：`profile_digests` 是 #752 新增的整张表，上线库里连表都没有（实测 `no such table`），所以直接改列名、不留迁移代码。`updated_at` 的业务语义一字未动。

  **测试** +2：新增一条**不依赖时钟**的用例——改完事实后把 `updated_at` 显式钉回生成时刻，先断言「时间戳确实一模一样」，再断言必须报过期；原来那条靠真实时钟碰运气、在 CI 上偶发红的用例现在稳定了。另一条锁住前提：把 journal 顶过 `keep=200` 的裁剪线后，修订号照常前进（否则用 journal id 当锚点就不成立）。变异自证：把 `isProfileDigestStale` 退回 `MAX(updated_at)` 对比 → 两条过期用例同时红。

- **蒸馏提示词里的 `type` 枚举挪到模板之前，成功轮也开始记「丢了几条」（#712）**。两处都不改判定，只改读数与可读性。① 枚举原来内联在 JSON 模板的键值里（`{"type":"preference|project|..."}`），夹在十几个字段与 `occurred_at` 换算规则中间，位置太靠后——模型读到模板末尾时早忘了前面还列过分类；现在独立成段、排在模板之前，模板里只用「上段七个取值之一」指回去，`summary` 与 `codingSummary` 中英各一份同构改法。② `describeParseFailure` 里有一句 `if (entries.length > 0) return null;`，意味着只有整窗条目**全被拒**才写诊断；只要还剩一条能入库，拒绝计数就整个消失。库里 `summarize_compress` 的成功行带 `reject_reasons` 的记录是 0 条——「部分丢弃多少」这个日常形态从来没有数据。现在成功轮在有条目被拒时也往审计 `metadata` 写 `rejected`（总数）与 `partial_rejects`（按 `not_object`/`bad_type`/`bad_title`/`bad_content` 分项）。刻意**不复用** `failure_kind`/`reject_reasons` 两个键名：那两个属于失败路径，读法完全不同（整窗没了 vs 这轮成了但丢了几条），混用会让「这次失败了多少」和「这次成功但不完整」在同一个键上打架。零丢弃时两个键完全不出现，`metadata` 与旧版逐字节一致。**测试** +6：部分丢弃的成功轮留计数、零丢弃不出键、空数组同样不出键、`#712` 端到端审计断言、枚举独立成段且排在模板之前、`codingSummary` 中英都写明「依据不足就整条不提取」。

- **保护层复审：七处真问题，三处会让功能实际失效（#755 复审）**。CodeRabbit 在 PR #755 上提了 7 条，逐条核实**全部属实**，其中最要紧的三条不是风格问题——
  ① `distillExcludeProjects` 是字符串数组，却被我登记进了 `FEATURE_FLAG_BOOLEANS`。`validateFlag` 对这张表的成员只收 boolean，于是**写名单抛 TypeError、写 `false` 却通过并存下来**：用户以为自己关掉了「导入隔离」，重启后名单变成一个假的开关。核查既有 5 个数组型 schema 键（`codingKeywords`、`diaryMemoryExcludeTypes`、`externalApiAllowedOrigins`、`scopeHardWallWorkspaces`、`sessionGateSessions`）在 `settings.js` 里出现次数**全为 0**——数组键一律不进白名单、走 `fileOnly` 桶，这条口径原先就立着，是我自己撞上去的。现在把它移出白名单，只留 `distillSkipImportedSessions`（真布尔）。
  ② `createSummarizer` 第一行 `if (!config.autoSummarize) return { dispose }` —— 关掉自动蒸馏时**连 `summarizeNow` 一起消失**，而回填正是靠它手动跑，`runBackfill` 会直接返回 `error: "summarizer-unavailable"`。等于「关掉自动蒸馏」悄悄搭上了「导入会话永远补不上记忆」。改为只跳过 `session/event` 订阅，`summarizeNow` 照常提供。
  ③ `backfill.js` 调 `summarizeNow` 时只传 `{ id, events }`，**没传 header**，而项目排除门卫读的是 `session.header.cwd` —— 回填路径上 `distillExcludeProjects` 永远不生效，恰恰是「这些导入会话不该进库」最该守的那一条。现在把 `reading.header` 一起给过去。
  另四条较轻但都修了：`positive()` 对 `limit: 0.5` 先判 `> 0` 再 `Math.floor` 得 0，而 0 在 `planBackfill` 里是「不限制」——一次手滑把 dry-run 变成全量跑（改为先 floor 再判，下界钉 1，小数回退默认值）；`normalizeProjectPath` 把 `/` 剥成空串再 `|| null`，名单写 `["/"]` 本意「全挡」却整条失效（根目录保留，任何绝对路径都算其后代）；`runBackfill` 返回 `no-distill-route` 时路由仍回 200，调用方记成功而一条都没跑（`no-distill-route` 与 `summarizer-unavailable` 一律 503）；导入门在 `collectMessages` **之后**才判，而被挡的会话已经逐图调过一轮视觉模型（门卫前先花了一轮描述钱）——改为把同一条件透给 `collectMessages`，就地复用刚读好的 events 做判定，不额外快照。
  **测试** 3,678 → **3,691**（+13）：新 `test/distill-guard.test.js` 7 条（路径归一含反斜杠/大小写/连续分隔符折叠、根目录条目挡全部、兄弟目录 `private-public` 不被 `private/` 吃掉、名单夹无效条目时照常判其余、无 cwd 或空名单一律放行）；`test/summarize.test.js` +2（被挡下的导入会话**一个视觉调用都不发**，以及反向对照——正常会话的图确实描述一次，否则前一条在「描述档压根没生效」时也会绿）；`test/api.test.js` +4（小数 limit 不许 floor 成 0、limit 传 1 就用 1、`no-distill-route`/`summarizer-unavailable` 回 503、真跑了仍是 200）；`test/backfill.test.js` 加一条 header 断言；`test/lib-smoke.test.js` 断言 `autoSummarize:false` 时 `summarizeNow` 仍在。`test/api.test.js` 的计数锁 140 → **141**（只 +1：`distillExcludeProjects` 不在白名单里，这笔账如实记）。

- **蒸馏保护层接线完成：导入会话与排除项目不再烧蒸馏（#688 续）**。上一条给了导入会话一个显式回填入口，但那条线反过来提出一个没回答的问题：**在用户点回填之前，这些会话若是继续说话，会发生什么？** 答案是坏的——导入会话没有 `distill_cursors`，`snapshotSessionEvents(session, afterSeq, throughSeq)` 在 `afterSeq` 为空时只按 `throughSeq` 截断（`dsh-mneme/src/summarize.js:518`），于是「导入进去、以后再说」的每一轮 `turn/end` 都会把整段历史当新窗口（尾部 `distillMaxChars` 24,000 字）烧一次蒸馏。修法是两道**确定性**门卫，默认开、面板可关：

  ① **导入会话隔离**（`distillSkipImportedSessions`，默认 `true`）。判定读事件不判 header——导入器不留 header 标记，唯一信号是 `assistant/message` 的 `source.provider === "deepseek-chat-export"`（判据唯一定义在 `dsh-mneme/src/imported-session.js`，backfill 复用同一处，不另抄一份）。判定放在窗口读之后（`collectMessages` 把读好的事件原样带回 `collected.events`），**复用本轮已读的快照**，不给每轮 turn/end 增加第二次全量读；游标刻意不消费（与 peak / max-runs 同口径：「这个会话先不再蒸馏了」，窗口留在原地）。`opts.bypassImported` 是回填的显式旁路（`backfill.js` 与 `bypassPeak` 同形透传）——回填喂的恰恰是导入会话，保护层不能挡自己的合法调用方。

  ② **项目排除**（`distillExcludeProjects`，默认 `[]`）。cwd 前缀命中（含同一目录）即整条项目线挡在库外，含之后新建的会话，不用逐条加 id。cwd 只读 `session.header`（创建时冻结的那份，`requestHeader` 会遮蔽——scope.js 踩过的坑）。两键都进 `FEATURE_FLAG_BOOLEANS` 白名单（计数锁自动收），与 `sessionGateEnabled`（逐会话无痕，连注入都不给）分层：这里只管「蒸馏进不进库」。

  被挡的调用写 `status:"skipped"` 审计（`error_message` = `"imported-session"` / `"excluded-project"`），「这一轮为什么没蒸馏」保持可观测。

  **测试** 3,534 → **3,541**（+7）：`test/summarize.test.js` 覆盖默认挡（零调用零落库，审计 `imported-session`）、`distillSkipImportedSessions:false` 放行、`summarizeNow + bypassImported:true` 放行（回填调用形状）、正常会话不受影响、项目排除（审计 `excluded-project`，cwd 混合分隔符归一）、兄弟目录放行（`private-public` 不是 `private/` 的子路径）、两门独立（排除在前先记账）。附带一次真回归拦截：门卫初版在门卫区多打一次全量快照，破坏了「无新事件不调 LLM」用例的快照间谍（`ranges[1][0] === 2`）——这也是把判定挪到窗口读之后的原因之一。`test/backfill.test.js` 14 条全绿（`bypassImported` 透传路径），`config-keys-routes` + `settings` 计数锁 36 条全绿（两键入白名单、`undefaulted` 桶不变仍是 dreamModel/dreamProvider）。

- **导入的 DeepSeek 会话没有「离线蒸馏」入口：蒸馏只挂在 `turn/end` 上，导入进来的几百条会话永远等不到下一步（#606 之后的新场景）**。DSH 0.2.2-rc.3 的实验性导入插件（`@deepseek-ai/dsh-deepseek-chat-import`，默认关）把 DeepSeek APP 的导出会话原样铺成普通 DSH 会话——不做压缩、不做摘要；而 mneme 的蒸馏是 `ctx.on("session/event", …)` 里对 `turn/end` 的反应（`dsh-mneme/src/summarize.js:1620-1627`），导入的会话不会再产生 `turn/end`，于是「几百条未压缩会话」对记忆系统等于不存在。修法是补一个手动入口 + 一个薄方法，**不复制任何蒸馏逻辑**：`createSummarizer` 的返回对象多一个 `summarizeNow(session, triggerEvent, opts)`（`dsh-mneme/src/summarize.js`，方法体只有一行 `return summarize(...)`），新增 `dsh-mneme/src/backfill.js` 负责扫描、判别、跳过已消费、按时间倒序取批、循环调用。落库口径全部沿用现有链路：每窗条数走 `summarizeMaxEntriesPerRun` 的**这一次性覆盖**（`opts.maxEntries`，不传时逐字等于旧行为），去重、质量判定与游标都不变。

  判别是纯函数 `isImportedSession(events)`：主判据是 `assistant/message` 的 `data.message.source.provider === "deepseek-chat-export"`（DSH 自己从不产生该字符串，不会误判正常会话），`turn/end` 的 `DEEPSEEK_EXPORT_*` 错误码只兜「整条会话的回复都被排除、一条 `assistant/message` 都没有」的那种；刻意**不认** header 与 `session/title`（header 只写 version/id/createdAt/cwd/isSeeded，正常会话也有 title）。窗口取 `turn/start` 切出的最近 20 轮、一次调用；断点续跑不新建表——`distill_cursors` 的单调 UPSERT 加 `distill_records` 的 `(session_id, seq)` 主键已经让重跑幂等，中途取消、断电、插件重装都能接着来。

  **默认 `dryRun`**：`POST /api/dsh-mneme/maintenance/backfill` 只收 POST（`policy: "token"`，没有读分支，其它方法一律 404），body 缺省即 `{"dryRun": true}`，一个 token 都不花，只回「扫到多少文件、认出几条导入会话、多少超 90 天窗、已消费多少、估算几次调用」；`"dryRun": false` 才真跑。没配蒸馏路由时真跑**直接拒绝**（`error: "no-distill-route"`，一条都不调）——否则 50 条会话会变成 50 条 failed 加 50 行日志，读起来像批量任务坏了，其实只是没配模型。本机实测（`D:/DSH/.dsh/sessions`，limit 50 / days 90）：**836 个会话文件、识别到 0 条导入会话、0 次调用**——插件默认关、还没导入，这一格是空的而不是坏的。

  **测试** 3,520 → **3,534**（+14）：`test/backfill.test.js` 覆盖 provider 主判据、整条无 assistant 消息时错误码兜底（并确认普通的 `STREAM_CLOSED` 不被误判成导入）、不认 header/标题、`recentTurns` 25→20 且首条落回第 6 轮、磁盘事件缺 `seq` 时按行号补、`planBackfill` 的六格计数与倒序、`limit` 只切候选不改账目、未配蒸馏路由时 `callsPlanned` 归零且真跑零调用、dry-run 一次 summarizer 都不调、真跑确实传 `bypassPeak` 与 `maxEntries`、一条失败不影响后续，以及一条**按插件真实写盘形状**造的端到端用例（首行 header 无 `seq`、其后事件都带 `seq`、第二轮只有 `turn/end` 带 `DEEPSEEK_EXPORT_*`）：用真 store/service 跑完，断言游标推进到末尾、`distill_records` 落一行、第二次 `planBackfill` 判为已消费且零调用。`SECURITY.md` 两条清单同步登记该路由，`test/security-doc.test.js` 的双向比对通过。

## [0.16.1] - 2026-11-18

- **宿主 HTTP 路由从没问过宿主「这个请求该不该放行」：浏览器里打开的任意网页都能调记忆接口（awesome 市场的条目因此被 maintainer 补了一句安全说明）**。`createRouteRegistrar`（`dsh-mneme/src/api.js:166`）只做 apiToken 判定，而 `open` 策略的路由——`/api/dsh-mneme`、`/info`、`/version-check`、`/list`、`/recall-stats`、`/search`、`/profile` 等——按 `needsToken` 的定义**永不鉴权**，于是这两层之外再没有任何一处问过宿主「这个请求该不该放行」：同机任何进程、以及浏览器里打开的任意网页，都能直接读出这些路由返回的记忆数据。修法是在 handler 最开头、在 apiToken 判定**之前**先问一次 `ctx.connection.requestRejection(req)`——`403`（Host/Origin 围栏不过）或 `401`（未登录宿主）直接结束响应、一个字节记忆内容都不回，只有 `undefined` 才继续走原有的 policy 路径。门控收在 `createRouteRegistrar` 里一次（`gate(req, res)`），新增的每条路由自动带上，不靠各路由自己记得。

- **为什么 `inject` 不加 `connection`（这一处别改回去）**。cordis 的 `_refresh()`（`node_modules/@deepseek-ai/cordis/src/fiber.ts:618-626`）是**全或无**：`inject` 里任一登记服务没绑上，整个 fiber 就不激活。把 `connection` 列进去，等于让插件在 headless、旧版宿主、以及任何没 provide connection 的环境上**整个起不来**——用一次可选的安全增强换掉插件本体，这个交换比不成立。所以改成请求时惰性读：`ctx.reflect?.get` 存在就用它取 `connection`，否则退回 `ctx.connection`（`ReflectService.get` 对未 provide 的服务返回 undefined，不抛），取出后还要确认它有 `requestRejection` 方法才用。宿主没提供、方法不存在、读取抛错——三种情况一律按「没有这道检查」处理，行为逐字退回改动之前：**缺一个宿主服务不能让面板 401**，否则还没跟上这一步的宿主会看见一个打不开的记忆面板。

- **standalone 数据面与面板都不受影响**。`bin/cli.mjs`、`bin/dsh-mneme-mcp.mjs`、`bin/dsh-mneme-serve.mjs` 走的是 `src/api-standalone.js`（8790，Node `createServer` 自起，**不经** `createRouteRegistrar`），CLI 与 MCP 的用法一字未改；面板自己在宿主同源页面里跑，`apiFetch` 用相对路径 `fetch`、同源请求自带 cookie，本来就在围栏之内。

  **测试** 3,650 → **3,657**（+7，`test/api.test.js`）：connection 回 `403` 时连 `policy: "open"` 的路由也挡下、回 `401` 同样挡下且 body 为空、放行之后 policy 照旧（open 仍开放、token 仍要 token）、宿主没提供 connection 时行为与改动前逐字一致、connection 在但没有 `requestRejection` 方法按「没提供」处理、`createApi` 之后才挂上的 connection 对后续请求仍然生效（这条专门锁住惰性读取，避免有人图省事挪回启动时读一次）、读取 connection 抛错时按未提供处理而不是把请求打成 500。`SECURITY.md` 中英两份的安全模型表同步：§5 首条写明宿主侧路由先问访问检查、页面拿到 403/401 而不是记忆数据，并写清「宿主没提供 connection 时跳过」与「这道围栏**不建立身份**」两处边界。

- **默认落盘路径把每个人钉在 `~/.dsh` 里：换掉宿主就得换记忆库（#744）**。库的默认目录原先写死成 `~/.dsh/memory`，字面量在源码与 `bin/` 里散着 **9 处**（`src/config.js`、`src/api.js` 三次、`src/candidates.js`、`src/pipeline-nudge.js`、`src/pipeline-observations.js` 两次、`src/diary/dir.js`），三份各自实现的 `expandHome`、`src/index.js` 与 `src/serve.js` 各写一遍的 `~` 展开，运行时与模型缓存也是 `~/.dsh/mneme/{runtime,models}`。后果不是「看着像绑定了」，而是真搬不动：把宿主换掉，人的库就留在老位置，插件到一个新家后看见的是一张空表。这一版把「家」抽成一层：新 `src/paths.js` 里 `MNEME_HOME` 是正式名、`DSH_MNEME_HOME` 降成别名，默认落在 `<home>/.mneme`；`resolveMemoryDir()` 一条链决定最终目录——显式 `memoryDir` > `MNEME_MEMORY_DIR`（别名 `DSH_MNEME_MEMORY_DIR`）> 新家默认，且**判据是「那个目录里有没有 `memory.db`」而不是「目录在不在」**，空壳目录不该把主库挡掉。四个刻意的取舍：**存量必须继续能用**——新家里没有库、老 `~/.dsh/memory` 里有，就继续用老的并打一行 info 说明「可迁可不迁」，改默认值绝不能把现有用户变成一张全新空库（本机实测：`resolveMemoryDir("")` 返回 `D:\DSH\.dsh\memory`、`source: "legacy"`、`hasDb: true`，845.9MB 的库原样留着）；**缓存与库用不同的兼容规则**——缓存丢了会重下（200MB 量级）不会丢内容，所以旧目录存在就继续用，避免白白重下一个；**旧目录的位置跟着 `DSH_HOME` 走**（用 `legacyHome()` 算，不再写死 `join(home, ".dsh")`）：宿主把家指到别处时，那 200MB 缓存不该被当成不存在而重下。这一条第一版写反了（故意只看 `home` 以免测试被机器的 `DSH_HOME` 带偏），代价是别人的机器上缓存白丢；现在把 `env` 做成显式参数，测试传 `{}` 就能隔掉环境，不用担心被带偏；**两边都有库时按体积判一次，不静默搬家**——这是本版最要紧的一处修正（评审 Amarre 指出）：原规则「两边都有库就用新家」分不清「已经迁完的人」和「不小心建了一个」——谁在 `MNEME_HOME` 下跑一次 standalone 或一次测试，新家就长出一个几 MB 的库，下次启动静默选新的，几百 MB 的主库再也读不到，且一条日志都没有。现在新库比旧库小到 **10%** 以下就判为误建，继续用旧库并 `warn` 出两个路径与各自体积（附逃生阀：真迁过去的人显式设 `MNEME_MEMORY_DIR` 即可），体积相当或更大才认作真迁完。这条告警文案与判定收在 `src/paths.js` 的 `explainResolution()`，**宿主 `src/index.js` 与 daemon `src/serve.js` 共用同一份**——误建恰恰常从 daemon/测试那边发生，只在宿主喊等于漏掉一半现场；**不删任何东西**，两个库都在，只是选哪本。**测试** 3,599 → **3,620**（+21，新 `test/paths.test.js`）：默认家是中性名、新旧环境变量谁优先、空闲机器落到新家、**旧目录有库就继续用**、旧目录只是空壳仍用新家、**两边都有库且体积相当 → 认新家**、**新库只有 1KB 对着 100KB 主库 → 判误建仍用旧库并报 conflict**、**10% 边界（正好 10% 不算、9.9% 才算）**、**迁移后库更小但同量级（30%）仍认新家**、显式配置永远赢且不看库、运行时与模型缓存沿用旧目录、**旧缓存跟着 `DSH_HOME` 走**、告警文案三档（warn 带两路径与体积、info、正常不吭声）、`expandHome` 口径，最后一条是「**不依赖 DSH 也能跑起来**」的可执行验证——空环境 + 空 home 下走默认值建库、写入一条、按 id 读回，不是「代码里搜不到 dsh 字样」；另有 `test/serve.test.js` 新增一条走 daemon 真实入口的用例：摆出旧家 100KB 真库 + 新家 1KB 空库，断言 daemon 喊了、且写入真落进旧库（直接开旧库按 id 查，不是只看日志）。变异自证六条：把 `MNEME_HOME` 与 `DSH_MNEME_HOME` 的优先序调反 → 优先序用例红；把 `hasDb` 改成只看目录存在 → 空壳目录用例红（主库被空目录挡掉）；把旧库兼容整段删掉 → `source: "legacy"` 那条红；把体积判据的阈值改成 0 → 误建与边界两条红；把 `legacyHome()` 换回写死的 `join(home, ".dsh")` → `DSH_HOME` 缓存用例红；把 daemon 的 `explainResolution` 调用删掉 → `serve` 那条红。`bin/` 四个入口同时收口：`cli.mjs` 认 `MNEME_URL`/`MNEME_TOKEN`/`MNEME_CONFIG_DIR`（`DSH_MNEME_*` 仍认、新名优先），`dsh-mneme-serve.mjs` 与 `dsh-mneme-mcp.mjs` 同口径，`dsh-mneme-choro.mjs` 的 `--db` 缺省值改从同一条解析取而不是自己拼字面量。`src/diary/dir.js` 的 `memoryBase` 与 `test/diary.test.js` 相应断言一起改掉——原先那条把 `~/.dsh/memory` 钉成期望值，机器上一有存量库它就会随机器变；现在只断言「与解析器同一答案」。**评审补齐十一处（#744 复审）**：① `dsh-mneme-choro.mjs` 的 `defaultDbPath()` 把 `resolveMemoryDir()` 的返回值直接当字符串传给 `path.join`，Node 24 会抛 TypeError——未传 `--db` 时默认命令根本跑不起来，改取 `.dir`；② `dsh-mneme-serve.mjs` 的 `firstNonEmpty` 返回未 trim 的原值，`MNEME_MEMORY_DIR` 前后带空格时下面 `startsWith("~")` 判据失效、被当相对路径 `resolve`，可能开出一个空库，改为返回 `v.trim()`；③ `paths.js` 新增 `legacyMemoryDirs()`：`DSH_HOME` 与 `~/.dsh` 不是同一个地方时，只认 `legacyHome()` 会宣布「没有旧库」而开新空库，现在把写死的老位置也留作兼容候选并写明优先级；④ `dbBytes()` 原来只量 `memory.db` 主文件，而 store 开了 WAL，已提交数据可能还挂在 `-wal` 里——旧库主文件小、WAL 大时会误判成「新库更大」而静默搬走主库，现在与 `store.js` 的占用统计同口径量主文件 + `-wal` + `-shm`（读不到算 0）；⑤ `resolveRuntimeDir` / `resolveModelCacheDir` 原判据是「旧目录存在且新目录不存在才用旧的」，新目录只要是个空壳就赢、旧家那 200MB 缓存白扔重下，改成「旧目录存在就用旧的」；⑥ 默认库搬到 `<MNEME_HOME>/memory` 后，`qq-inbox` 从库目录退一级推出的收件箱位置与 onebot 实际写的 `<DSH_HOME>/media/onebot` 错位、日记素材静默读不到，改为三档解析：显式 `diaryInboxDir` > 库旁的老位置（存在才用）> 宿主家下的正式位置；⑦ `src/index.js` 把启动时 `resolveMemoryDir()` 选定的目录钉进给 `createApi` 的配置——`cfg.memoryDir` 是原始配置（没配就是空串），而 `api.js` 的 `/pipeline`、`/candidates`、`/nudge` 每次请求都自己再调一次 `memoryBase(config.memoryDir)`，两边都有库时那个函数按体积重算，启动后旧库长过新库 10 倍就会翻到另一本，store 却还开着这本，旁挂数据写到别人家去；⑧ `test/serve.test.js` 的 `saved` 补齐 `MNEME_MEMORY_DIR` / `DSH_MNEME_MEMORY_DIR` 并 delete，否则开发者本机设了就会绕过双库判断、测试还可能写进真库；⑨ 同处 `rt.dispose()` 未 `await` 就删临时目录，Windows 上有文件锁会删失败并被 catch 吞掉、目录残留，改为 `await`；⑩ `test/diary.test.js` 里保存环境变量的键名与恢复的键名不一致（`MNEME_MEMORY_DIR: process.env.DSH_MNEME_MEMORY_DIR`），删了旧变量却恢复不回来，改成按原名保存；⑪ README 中英文卸载说明补上「用过的每个记忆库目录都要检查删除，包括自定义路径」，并说明新旧目录可能同时存库、只删当前选中的那个另一个还在、以后还可能被重新选中。新增测试 4 条：`paths.test.js` 两条（`DSH_HOME` 与 `~/.dsh` 不同时老位置仍作兼容候选；旧库体积算上 `-wal`/`-shm`）、`runtime-layout.test.js` 一条（旧缓存目录存在就用旧的，空壳新目录不参与判定）、`diary.test.js` 一条（收件箱三档）。变异自证：把 `legacyMemoryDirs()` 退回只认 `legacyHome()` → 兼容候选那条红；把 `dbBytes()` 退回只量主文件 → WAL 那条红；把缓存判据退回 `existsSync(old) && !existsSync(next)` → 旧缓存优先那条红；把收件箱三档退回只从库目录退一级 → 收件箱那条红。

- **想圈一块地单独放导入的会话，圈不住：`auto` 标注根本不是墙（硬墙工作区名单）**。`strictScope` 的硬过滤只对 `workspace_scope_source = 'explicit'` 的行生效（`src/service.js:143`、`:147`，`src/store.js:2008`/`:2011` 与 `:2638`/`:2641` 的 SQL 同口径），而三条写入路径——`memory_save`/`register_document`/`memory_organize` 的 `autoStamping` 与蒸馏的 `writeScope`——落的全是 `auto`。`auto` 只吃软加权（他 scope ×0.5，仍然可见），于是「把一个工作区当成封闭记忆区」这个想法在实现上不成立：实测在内存库上把 `strictScope` 与 `scopeEnabled` 都打开，`isVisibleInScope` 对 auto 跨区返回 `true`、`searchMemories` 从别的项目照样召回、`injectCandidates` 照样注入——**注入面也漏**，不只是检索面。这不是 bug 而是 #170 4.3 的裁决（「auto 不可信」），所以没有改 `isVisibleInScope`、没动 auto 语义，而是走它明说保留的那条通道：新增配置键 `scopeHardWallWorkspaces`（`z.array(z.string()).default([])`），**命中名单的工作区在写入时把 `workspace_scope_source` 落成 `explicit`**，硬过滤从此对它生效。两条落库路径都盖：工具侧三处收成一个 `stampScope` 辅助，蒸馏侧在 `writeScope` 之后单独盖一次——只改工具侧会留下一个由后台任务开着的门。四个刻意的取舍：**名单留空 = 行为逐字节不变**（没有「装了新版就自动圈地」）；**比较前去掉末尾分隔符且不分大小写**（值可能来自 registry realpath 或会话 `cwd`，字面比会让墙时灵时不灵）；**解析不到非空标签就退回 `auto`**（`normalizeExplicitScope` 会把 `global`/`*`/空白落成 `NULL`，而 `explicit` + `NULL` 是全局可见——那等于把墙拆了）；**agent 维不套硬墙**（按工作区圈地，不能让同一 agent 在别的工作区的记忆一起被圈）。配套两条出口：`memory_list` / `/list` / standalone API 加 `workspace_scope` 过滤（**选料清单，不是可见性闸门**——只等值匹配、不看 scope source、不碰 `NULL` 行，`total` 与行同过滤）；新增 `POST /scope/promote`（`token`，逐条搬、每条成功落一行 `scope_changes` 审计，非本区 id 回 `not-in-scope` 并报出实际 scope 而不是静默跳过）——「自己挑着搬」不能只删不改标注。**测试** 3,599 → **3,613**（+14：硬墙本体 11 条，评审修复 3 条）：三面跨区皆不可见而同区可见（`isVisibleInScope`/`searchMemories`/`injectCandidates`）、名单判定容忍尾分隔符与大小写、`resolveScopeStamp` 四路（含「硬墙遇空标签不许盖章」）、`memory_save` 区内落 `explicit` 而区外落 `auto`、空名单逐字节不变、选料过滤只列那一格且不越过可见性闸门、出库逐条回执加审计、出库异常请求三条（缺 ids / 缺 to / 51 条）、蒸馏区内落 `explicit` 而区外落 `auto`。变异自证四条，每条只让一条用例红：`tools.js` 的 `hardWall` 恒 `false`、`summarize.js` 的 `hardWall` 恒 `false`、`scope.js` 的 `norm` 去掉归一、`store.js` 删掉选料子句。顺带补齐了两处会漂的平价：MCP（`bin/dsh-mneme-mcp.mjs`）与 standalone API 的 `workspace_scope` 入口，以及 `docs/CONFIGURATION.md` 键表、`SECURITY.md` 中英两份受门控清单里的 `/scope/promote`。

  **评审补齐三处漏口（`#743` 复审）**：硬墙建好了，墙外还有三扇没关的窗。① **独立数据面**：`GET /memories` 一直只把 `workspace_scope` 当**选料清单**，`strictScope` 开着时他区的 `explicit` 行照样出现在列表与 `total`/`typeCounts` 里——宿主内 `/list` 用 `strictVisibility` 挡着，standalone 却成了绕过它的侧门。现在列表、`total`、`typeCounts` 三处吃同一份 `visibility`，判据与 `src/tools.js` 同口径（flag 关或没声明身份 → 空对象，老调用方逐字节不变；声明了身份就照传，store 侧 fail-closed）。`GET /memories/:id` 与删除预检也补同一道墙，**不可见一律回 404 而不是 403**——403 等于承认这条存在，硬墙在「有没有」这一层也得是墙。② **标签口径不一致**：名单比较去尾分隔符且不分大小写，写入却只 trim 存原始标签、读取按字面比，于是 `C:\Work` 与 `c:\work\` 两会话命中同一名单，写入方盖的章与另一会话查的键对不上——**名单命中、章也盖了，可就是看不见，且不报错**。新增 `workspaceLabelKey()`（只用于 workspace 维，`agent_scope` 是人给的标识符不动），写入盖章、`store.list`/`pushCountFilters` 两段 SQL（`lower(rtrim(workspace_scope, '\\/')) = ?`）、`service.isVisibleInScope` 与 `scopeMultiplier` 五处统一用同一把钥匙。③ **JSON `null` 请求体**：`parseBody("null")` 返回 `null`，`/scope/promote` 读 `body.ids` 抛 `TypeError`，而外层 `try/catch` 是同步作用域、捕不到 `.then` 回调里的抛错——请求既不回包也不落 500，连带崩掉整个进程。现在读字段前先挡非对象回 400，链尾补 `.catch` 兜成 500。三条各自变异自证过一次（`visibility` 改 `{}` → 独立数据面用例红；`workspaceLabelKey` 去掉归一 → 两条红；两段 SQL 退回字面比较 → 同样两条红）。

- **中继会话的注入查询恒为空：把「谁是人提问」从 `kind === "user"` 改成来源白名单（#745）**。`dsh-mneme/src/inject.js` 里 `lastUserMessageInfo()` 与 `inboxMessageQuery()` 共用一条判据——`kind !== undefined && kind !== "user"` 就丢弃——而宿主 0.2.x 里人类输入并不都叫 `user`：经 DS Bot / 群聊中继进来的消息是 `{ kind: "bot", form: "relay" }`。本机 853 个会话文件、40,584 条 `user/message` 实测：`user` 5,051 条、`bot|relay` 4,986 条，后者被整批当插件注入丢掉，于是 #617 的补位票据**一次也不会被写入**（`if (!text) return;`），`lastUserMessageInfo()` 一路回溯到上一条 `kind:"user"` 的消息（通常就是上一轮），会话刚开始时返回空串。表现就是 #745 报的三件事：轮首 Step 1 拿上一轮文本、长会话每轮多一份全价重算的 `runtime-context` 快照；本机可量化的版本是「近 3 天 27,114 次注入里 24,319 次查询是空串（90%）」。修法是换成显式白名单 `HUMAN_INPUT_KINDS = { "user", "bot", "plugin:dsh-onebot" }`（GUI 直输 / DS Bot 与群聊中继 / QQ 桥中继），两处消费点共用 `isHumanInputSource()`，不再各写一份。**刻意做成白名单而不是「排除 snapshot」的黑名单**：黑名单一旦漏掉一种新注入形态，插件自己的话就会变成检索查询——那是比空查询更糟的失败方向；不在白名单里的传输退回旧行为（查询空串，不回归但也没修好），要支持新传输加一行即可。顺带补可观测性：注入快照新增 `querySource: "ticket" | "events" | "none"`，这次排查大半成本花在分不清「票据没写」还是「事件流没长」，以后一眼能看出来。**测试** 3,599 → **3,603**（+4，`test/issue-617-step1-query-and-fusion.test.js`）：中继消息（`kind:"bot"` + `form:"relay"`）也写票据且 Step 1 拿到当轮输入、无票据时事件流里的中继消息被认成用户提问（不再得到空串）、宿主快照与 Bot 间投递仍不算提问（反向对照，七种 kind 一起喂）、快照记录 `querySource` 三档读数。变异自证三条：白名单去掉 `bot` → 前三条红；`isHumanInputSource` 恒真 → 反向对照红（含 #617 原有的「非人类消息不产生票据」）；`querySource` 恒报 `events` → 第四组红。**同一套判据还在四处各有一份**（`dsh-mneme/src/hot-memory.js:102`、`dsh-mneme/src/summarize.js` 的 `publicTranscriptParts`、`dsh-mneme/src/continuity.js:134`、`dsh-mneme/src/diary/session-provider.js:66`），中继会话里的热记忆、蒸馏素材、continuity 与日记正文同样受影响；那四处改变的是「什么内容进记忆库」的边界，按仓库规矩单独出 PR，本件只动注入查询这一条。

- **同一份「谁算人提问」判据的四处消费点跟上（#745 续）**。上一件只修了注入查询，`dsh-mneme/src/hot-memory.js`、`dsh-mneme/src/summarize.js`、`dsh-mneme/src/continuity.js`、`dsh-mneme/src/diary/session-provider.js` 四处仍各写一份 `kind !== undefined && kind !== "user"`，中继会话的热记忆、蒸馏素材、continuity 与日记正文同样把真人说过的话当机器注入丢掉。现在判据抽成 `dsh-mneme/src/human-source.js` 的 `isHumanInputSource()`（从 `inject.js` 整体搬出，判据一字未改），五处共用同一份。**放宽之前先补闸门**：`dsh-mneme/src/diary/session-provider.js` 的 `collectSessionTranscript` 原先只在 `diary/auto.js` 的 turn/end 触发侧被挡，面板「写一篇」直调 `compose` 与任何直调它的入口都能把无痕会话正文送进模型；闸门现在落在读事件之前（命中返回 `{ error: "session-gated" }`）。`hot-memory` 那侧已有外层闸门（`inject.js` 的 `memoryContext.text`），故未再加第二道——加了也走不到，是假防线，改为用「事件被读过几次」计数的用例把这个顺序锁住。**两个已知取舍**：① 闸门命中在审计里记 `session-gated` 而不是 `no-material`，否则排查「这天为什么没写日记」会被误导成素材不足；② 闸门命中的会话仍会写 `lastDate`（与「当天没素材」同一路径、同一安全语义），**因此把某个会话从闸门名单移出后，那一天的日记补不回来**——这条是为隐私刻意保留的。**测试** 3,603 → **3,615**（+12）：共享判据 5 条、continuity 与 summarize 各 1 条中继进转录、热记忆与日记各 1 条接受中继且机器 form 仍拒、无痕闸门 3 条（`reads === 0`、审计 reason 区分、反向对照）。变异自证十条：白名单只剩 `user`、form 判断恒假、非对象恒真、两处退回旧判据、撤两道闸门，各自都红。

- **人格注入的会话绑定有了入口：#606 的寻址（会话 → 父会话 → 预设 → 默认）早已接进注入，却从来没有写入方 —— `setPersonaForSession` / `listPersonaSessions` / `removePersonaForSession`（`dsh-mneme/src/settings.js:683-708`）全仓零调用，绑会话卡只剩整份 `PUT /persona` 一条路**。机理是硬的：`PUT /persona` 是**全量替换**（`dsh-mneme/src/settings.js:638-649`），面板靠 `personaStoreShape` 把三维一起发（`dsh-mneme/lib/client.js:12443-12460`）；任何只想改一个会话的调用方都得先读整份、改一格、再写回，漏发一维就把别人的卡整片抹掉，读改写还和 dream/画像（同是 user_settings 的写者）抢同一个窗口。对外表现就是 #606 的「按会话设了，可没处设」。落法是**新增单卡路由，不扩展整份 PUT**：`/api/dsh-mneme/persona/session`（`dsh-mneme/src/api.js`，紧跟 `/persona`）读面 `GET ?session=` 原样复用 `resolvePersonaCard(settings, agentId, { strict: personaStrictAddressing, sessionId, parentSessionId })`（`dsh-mneme/src/user-settings.js:61-95`），回 `{ sessionId, source, card, key, enabled }`，source 五档 `session|parent|agent|default|none` —— 预览与注入同源，不许比注入更乐观；写面 `PUT/POST { sessionId, card }` 走 `token-write`，`card:""` 解绑，非空只接受**已存在且启用**的人格卡（从 `byAgent` 取，`unknown-card` / `card-disabled` 各 400，绝不静默建空卡）。它改的是 user_settings、不是记忆库，所以**刻意不发 `mneme:store-changed`**：绑一格会话卡却让 7 个记忆数据视图各白重取一次，代价与收益不对等；人格面板每次挂载本来就会重读。

  **入口在会话头**：`conversation.session.header.actions` 座位新增 `dsh-mneme:persona-session`（`order: 20`，管线那条是 30），沿用座位的 `inject:(sessionId)=>({sessionId})` —— 不注入就只能读到全局层，这条纪律写在同文件的会话头注释里。按钮直接显示当前档位：绑了卡显卡名，`parent` 显「继承父会话」，`agent`/`default` 显「默认卡」，`none` 显「未生效」；点开是挂在按钮下的选单（`role:"menu"` —— `dialog` 角色在这个 bundle 里是被守卫禁掉的，记忆库那扇窗就是被它换掉的），只列启用的卡，`bySession` 档多一条「解绑（跟随上层）」。**总闸关掉入口也关**：`enabled !== true`（`personaEnabled`）时组件直接 `return null`、不占位，与「开关关掉，入口也关」是同一条口径。`lib/client.js` 是独立手写的面板 bundle（`sync-lib.js` 只做 src→lib 拷贝、不碰它），所以前端改动只落在它自身与测试/CHANGELOG。

  **测试** 3,590 → **3,599**（+9：入口本身 7 条，评审修复 2 条）：`test/persona-session-route.test.js` 覆盖 policy 声明（exact + token-write）、绑定落库并回读 `listPersonaSessions()===["s1"]`、空 card 解绑后回落到 `default`、四种入参错误（未知卡 / 停用卡 / 空 sessionId / 非字符串 card）各 400 且零写入、source 五档（`?session=s2&parent=s1` 命中 parent 档；`none` 档要 `personaStrictAddressing:true` 才成立）、**绑定后 `renderUserSettingsBlock` 生成的文本真的从默认卡换成会话卡**（不只看路由回包）、无 Bearer 的 `token-write` 401 且零写入，以及评审补的两条：保留字 `default`（含前后空格）回 400 且零写入、设置层抛错时回 500 而不是把请求吊死。变异自证：把路由里的 `strict` 临时写死 `false` → 五档那条红（6/7），恢复即绿。`SECURITY.md` 的读/写两条清单（英 `:156`/`:157`、中 `:554`/`:555`）同步登记该路由，`test/security-doc.test.js` 的双向比对通过。

  **评审修复（5 条，均已落到代码与测试）**：① 入口原来注册在 `registerPipelineSeats` 里面 —— 那条路在 `actionPipelineEnabled` 关着时会提前 return，而它默认就是关的、面板开关又已经撤掉，等于常规配置下新入口根本不注册；现改为独立 `registerPersonaSessionSeat()`，显隐由 `ctx.effect` 拉 `/features` 判 `personaEnabled`，读不到就 fail-closed 不注册（与日记闸门同形）。② 身份卡清单读失败原来 `setCards([])`，空数组是真值会把后续 effect 早退掉，服务恢复后菜单永远停在「还没有可绑的身份卡」；现在失败走 `setCards(null)` + 独立的 `cardsErr`，菜单显示「读取身份卡失败，再点一次重试」。③ 卡多时菜单会顶出视口、末尾几张点不到，补 `maxHeight`（按按钮下沿到窗口底边算剩下的空间，最少 120px）与 `overflowY:auto`。④ `sessionId:"default"` 是兜底档自己的名字，settings 层拒绝它作键并返回 false，路由却照回 200，调用方以为绑上了；现在直接 400 `{error:"sessionId"}` 且不写入（解绑时「本来就没绑」仍按正常处理）。⑤ `readBody(...).then()` 回调里抛的异常落不进外层 try/catch，路由回不了 500、请求会挂着；回调体整体包进 try/catch，链尾再补一个 `.catch` 兜未处理的拒绝。

## [0.16.0] - 2026-11-15

- **降格一组的情绪，把另一组还在用的那行 pattern 一起归档了：归档前没问「还有谁在引用」（#739）**。升格走的 `applyCreate` 按 (type, title) 去重，而标题模板只吃 person/target 与情绪**原词**（`src/lang.js` 的 `affectiveTrait.title`），聚合键却含归一后的 `normalize_key`（`src/api.js:1810`）——于是「原词相同、归一键不同」的两组在面板上是两组、在库里是同一行 pattern。原来的降格只处理自己那组：清掉本组的边标记、把这行 `setArchived(true)`，另一组随即指着一条已归档的 id——聚合面还报 `attribution=trait`、`traitSessionCount=5`，注入面那条 pattern 已经不存在，两面口径相反且**没有任何一处报错**。实测（内存库，`promote e1` → `promote e2` 复用同一个 id → `demote e1`）：修前 `patternArchived: true`，e2 的 `promotedToTrait` 仍是 true、`traitMemoryId` 仍指向已归档那行。修法是在归档前做引用计数：新增 `store.relationIdsByTraitMemoryId(traitMemoryId, { excludeIds, limit })`，只数**排掉本次请求里的边**之后仍带 `promotedToTrait: true` 且 `traitMemoryId` 指向这里的边——有就**不归档**，把这行留着给别组，回执显式说出来：`patternRetained: true`、`retainedPatternIds`、`retainedPatternRefs: [{ patternId, edgeCount, edgeIds }]`（并写进 journal 的 `after`）。别组最后一位读者降格时才归档，行为与旧版一致。两个刻意的取舍：**未归档必须显式回报**，不再出现「什么都没做但看起来成功了」——这是 #725 那轮定下的规矩，一次静默就是一次最难查的故障；**`metadata` 的 `json_extract` 一律包 `CASE WHEN json_valid(metadata)`**，历史行里有空值也有非 JSON 的脏值，裸写会抛 `malformed JSON` 把整个降格打成 500（新用例专门喂了脏行）。按 (type, title) 去重本身要不要改是另一件事，**不在本件范围内**。回执里 `edgeCount` 取 `COUNT(*)` 的真值，`edgeIds` 只用于点名、受 `limit = 50` 约束，截断时 `edgeIdsTruncated: true` 显式标出——拿数组长度冒充总数，就是「静默截断」换个地方复发。

**测试** 3,569 → **3,574**（+5，`test/graph-api.test.js`）：跨组共用时降格不归档且回执报出 `edgeCount: 1` 与具体边 id、别组最后一位读者降格时才归档、脏 metadata 不把请求打成 500、52 条引用时 `edgeCount: 51` 而 `edgeIds.length: 50` 且 `edgeIdsTruncated: true`、边上的 id 指向一行已不在了时回落按标题归档（否则条件只看「有没有 id」就会跳过回落，又一次静默）。变异自证四条：绕过引用计数（`otherEdgeIds` 恒为空）→ 第 1、3 条红；去掉 `json_valid` 守卫 → 第 3 条红（报 `malformed JSON`）；回落条件改回只看 `traitIds` 是否为空 → 第 5 条红；把 `edgeCount` 改回取数组长度 → 第 4 条红。
- **升格铸出的那行 pattern，降格时可能根本找不到：靠标题在 `list({limit:200})` 里捞，窗口一挤就静默失手（#734）**。`promote` 铸出「稳定倾向」行之后只在边上打了个 `promotedToTrait: true`，没记 id；`demote` 于是靠**当次界面语言重算的标题**回到 `service.list({ type:"pattern", limit:200 })` 里 `find` 一次。两个坑都能实测复现：① 库里 pattern 超过 200 条、目标被别的行挤出窗口 —— 边标记被照常清掉、那一行仍在活跃，`applied: 1`、`failures: []`，于是 pattern 说「稳定倾向 X」、边已掉回单次场合，两处口径相反且**没有任何一处报错**；② 中文界面铸出的是中文标题，切到英文界面再降格，重算出的英文标题与库里的中文行对不上 —— 同样清标记、同样报成功。修法是把身份写下来而不是再猜一遍：`promote` 成功后把 pattern 的 id 写进组内每条边的 `metadata.traitMemoryId`，`demote` 先按这个 id 精确归档（语言无关、与 pattern 总数无关）；老数据没有 id 时回落到同题查找，且换成定向读（新增 `store.findByTypeAndTitle(type, title, { includeArchived })`，无 LIMIT、`TRIM(title)` 与写路径同一把尺），`list({limit:200})` 那条路彻底删掉。顺带两件同一处的问题：**重复 `promote` 原本是「409 却 `failures: []`」**——`applyCreate` 命中同题走 merged、`applied` 为 0，面板拿不到任何原因；现在同题行（含已归档的）直接复用、必要时解档、正文按本次证据刷新，返回 `200 { reused: true, patternId }`，`applied` 仍只数边、形状标记走平级的 `extra` 不掺进去。**`promote → demote → promote` 每轮多留一条 archived 行**（实测 3 轮剩 3 条）也随之消失：复用同一行，不再靠去重候选（只含活跃行，永远命中不到刚归档的那条）。**测试** 3,565 → **3,569**（+4，`test/graph-api.test.js`）：250 条别的 pattern 挤窗口时 demote 仍真归档、中文铸英文删、重复 promote 幂等返回 `reused`、三轮循环后库里仍只有一行。变异自证四条：demote 回退成 `list({limit:200})` → 前两条红；去掉复用分支 → 第三条红；不写 `traitMemoryId` → 前两条红。
- **向量路一开就整个 `memory_search` 报错：`_score` 产出了却没在 output schema 里声明（#735）**。上一版给检索结果加了 `_score`（#713 续），DTO 产地 `service.toApiList` 会条件展开这个键，但 `src/tools.js` 的 `MEMORY_ITEM_SCHEMA` 是 `additionalProperties: false` 且没有声明它——于是 `mode=auto|vector` 命中向量时，宿主 in-process 校验直接把整个返回值判成 `tool "memory_search" returned invalid output: "value.items[0]._score" is not a declared property`，表现为「换个 mode 就全挂、keyword 正常」。修法只有一处：在共享的 `MEMORY_ITEM_SCHEMA.properties` 里加 `_score: { type: "number" }`（可选属性——keyword 路、`memory_list`、`memory_get` 恒不带该键），并就地留注释说明它与 `vectorSearchThreshold` 是同一把尺子、以及 #713 那次为什么没被发现。**测试 3,552 → 3,554**：新增 `test/tools-search-score-schema.test.js`，让向量路真的命中（mock embedder + 余弦 0.5 + 配置阈值 0.4）后拿 `memory_search` 自己声明的 `output.schema` 校验真实返回值，并覆盖 keyword / list / get 三条不带该键的路径；同时补上矩阵 B 层的一个空洞——`test/tools-dto-schema-matrix.test.js` 的「声明键必须被真实产出」原本只喂 `list`，永远产不出 `_score`，加了 `_score` 之后会把这条正确声明判成死声明，故新增 `observeVectorShape()` 补一次向量路形态记账。变异自证：删掉 `_score` 声明 → 新测试立刻红，报错文字与 issue 里那句逐字一致。现有两条测试为什么没抓到：`test/vector-threshold.test.js` 只比 `toApiList` 出来的数值、从不过 output schema；矩阵 A/B 层的 `setup()` 从不挂 embedder，种子形态里没有一条走过向量路。
- **日记本 v2：一个 Agent 一本，素材取全局记忆（#613）**。v0.13 的日记按「项目桶」分，一个人格在几个项目里就散成几本，同一件事的上下文被切开。这一版把分桶改到身份维度：`agents/<agentId>/` 与项目桶**正交并存不迁移**，同 hash 项目桶在 library 读取前 best-effort 归并（日期不重叠整篇归位，重叠就是两份都留着当 `conflict` 副本、绝不静默覆盖，`runs.jsonl` 按行追加不补写历史）。身份解析走三级——标题 `·` 前缀（只认 `source=user`）命中人格卡名单 → `preset` → `_unnamed`，首次写入时把结论落进 `agents/sessions.json`，之后改标题只更新展示名；**改一次标题就多出一本孤儿书**是验收时点名的分叉，落定这一步就是为了堵它。素材换源到 `store.diaryMaterial`，四条实测口径都写进 SQL 而不是留给调用方猜：`source` 两形零重叠、`occurred_at` 为 NULL 占 54.4% 故必须 `COALESCE`、`-480` 偏移带按偏移量认（阈值法挡不住）、日界按本地墙钟；`LIMIT` 截断用 `{total, used, truncated}` 三元组显式暴露，正文末尾与账本 `diaryTruncated` 两处都能看见。类型黑名单 `diaryMemoryExcludeTypes` 默认 `constraint`/`preference`。触发改按 `agentId` 维度（`turn`/`end`、定时巡检、启动 `catchUp`），`agentResolver` 缺席时维持项目维度、行为与 v0.13 逐字节一致。验收红线十条逐条落成 `test/diary-agent.test.js` 用例：时区、`COALESCE`、`-480`、两形、`LIMIT` 不静默、`agentId` 守卫、fallback 不认、冷行回填、同 hash 归并（重叠与不重叠两向）。
- **日记素材在 UTC 以西的时区整天为空，而且不报错（#613 复审）**。`diaryMaterial` 把窗口偏移拼成 SQLite modifier 时写的是 `'+${offsetMinutes} minutes'`——SQLite 只认 `±N minutes`，`+-300 minutes` 这种「加号紧跟负号」判非法、`datetime()` 直接返回 NULL，于是窗口条件恒假：**西半球（美洲、太平洋）的日记素材全部 0 条，一条错误都不留**。实测同一行、同一整天窗口，`offsetMinutes` 为 480/540/0 时 `total` 都是 1，为 `-300`/`-480`/`-840` 时全是 0；`datetime('2026-11-08T00:00:00','+-300 minutes')` 返回 `null`、`'-300 minutes'` 返回 `2026-11-07 19:00:00`，这就是「拼串 vs 符号」的判定证据。修法是把符号与绝对值分开：`offsetSql` 按 `offMin < 0 ? "-" : "+"` 加 `Math.abs(offMin)`，`where`、CTE 的 `datetime()`、`rows` 的 `local_ts` 四处统一用同一个串。**CI 抓不到这条**：UTC runner 上偏移恒为 0，走不到符号分支，所以补了一条在 `TZ=America/New_York` 子进程里跑的用例，并把它跟着的时区矩阵一起跑过 11 个时区（含 UTC+14 与 UTC-11）全绿。测试夹具同时从「以 UTC 字面量为基准」改成按本地墙钟构造——原先那套在 UTC runner 上必挂、在 UTC+14/UTC-11 下也不成立。
- **情绪记忆的人工修正通道：五种操作、一本账、回执不撒谎（#725）**。此前情绪边只能由自动链路写，用户看着一条记错的「稳定倾向」没有任何入口改它。新增 `POST /semantic/graph/affective/apply`（`token-write`）与 `GET /semantic/graph/affective/journal`（与其余 graph 读同口径开放）：`rename`（词表归一，与 #723 的写入纪律同一份常量）、`archive`、`restore`（与 #724 的 TTL 同一个标记，可恢复不删除）、`promote`（铸 `type=pattern`，走 `validateDecisions` + `applyDecisions`，帽额与 #512 的 mint 账本照旧）、`demote`（清升格标记 + 同题 pattern 行归档）。**组内并发失效的边进 `failures` 如实摆出，不整包拒**——一次点击里有三条边、其中一条已被别处归档，把另外两条一起回滚是另一种假失败。账本落在新表 `affective_journal`（幂等迁移）：谁、何时、对哪条边做了什么，**只记账不触发 hook**，配套 `recordAffectiveJournal` / `listAffectiveJournal` / `pruneAffectiveJournal`。前端在情绪页做成行级操作（改词行内编辑、归档、升格、降格，按钮可见性＝操作前提，避免点了才报错），加归档区（默认收起，展开才读）与最近变更账本，`store-changed` 广播后失败以 `role=alert` 出现。`SECURITY.md` 的受门控清单两语言补上 `apply`。
- **情绪聚合端点：`why` / `downgradedFrom` 透出、三档过滤与游标分页（#726）**。睡眠相位写 metadata 时早就采了「为什么记下这条」（截 200 字）与「曾判成特质又降级」的留痕，却被聚合层丢掉，前端想做悬浮说明与降级标示都没数据可用——现在透出。**`promotedToTrait` 的源边归入 trait 组**：铸出 pattern 后只给源边打标、边的字面 attribution 仍留在 occasion（不改写记录语义），严格照字面归组的话「稳定倾向」组在纯 sleep 流下永远空着，所以按展示语义归组、边一个字没改。加 `?person=`（名或 id）/ `?emotion=` / `?attribution=` 三档过滤，`skipped`/`totalEdges` 口径按过滤前全量组算、不随过滤漂；请求带 `cursor` 才进分页模式，边帽放宽到 `4×limit`（下限 800）让组页翻得出去，排序补聚合键 tiebreaker（顺序是数据的纯函数，游标才翻得准），解不开的游标回 400。不带 `cursor` 时边帽、聚合、排序与旧版一致，差异只有每项新增的 `why`/`downgradedFrom` 与顶层 `next: null`。
- **情绪词归一 + valence：同一件事换个说法就不再裂成两组（#723）**。`AFFECTIVE_VOCAB` 进 `src/lang.js`（中英同义词组：主词 + 向性 + 近义词），`affectiveVocabFor` 做写入时归一查找、`affectiveVocabText` 展开 prompt 里的枚举——**查找与枚举必须是同一份常量**，分开放迟早漂。写入时 metadata 增 `normalize_key`（组主词）与 `valence`（组向性）；词表外的词 `normalize_key` 取原词、`valence` 为 `null`，**照常落库**——词表只决定归到哪组，不改写、不丢弃。聚合键优先取 `normalize_key`，组同时透出 `normalizeKey`/`valence`/`originals`（原词全量保留）；组内显示的 emotion 取主词而不是首个原词，因为同毫秒创建的边顺序不定、首个原词不稳定。存量边没有 `normalize_key` 时按词面兜底，行为不变。词表是初始集，扩充只改常量不动代码。
- **单次场合的情绪边有了生命周期：过期归档、可恢复、回执记账（#724）**。新配置键 `sleepAffectiveOccasionTtlDays`（`0`=关，opt-in，0–3650）。新相位 `affectiveTtl`（无 LLM）：超过 TTL 且期间没有合并活动的 occasion 边打 `archivedAt` 标记，**可恢复不删除**，与记忆归档同一哲学；trait 与 `promotedToTrait` 边不过期（稳定倾向没有 TTL）；时间锚取 `max(created_at, lastMergedAt)`，解析不出就不动——宁可留着不误杀。归因相位因无路由跳过时巡检照跑：家务不等模型。合并时记 `lastMergedAt`（合并就是「这条边还活着」的信号，`runId` 保留继续做审计追溯）。聚合端点归档口径分档：默认不含归档边，`?archived=1` 只看归档区，`archivedEdges` 单列；`skipped` 只数「没有情绪名」的边——归档账与缺名词账混在一起，「归档了」会被读成「本来就没记」。注入侧跳过归档边：归档的含义就是「这条情绪过时了」，继续挂等于把归档当没发生。


## [0.15.2] - 2026-11-15

- **网页端桥接：CORS 与预检补齐，`/health` 兼作握手面**。standalone API 一直是给别的进程用的，浏览器里的页面调不动它——不是缺功能，是缺两次「问候」：① 带 `Authorization` 头的跨域请求会先发一个**不带** `Authorization` 的 `OPTIONS` 预检，而预检原先落在鉴权之后（`src/api-standalone.js` 的 `isAuthorized` 那段），于是恒 401，真正的请求根本发不出去；② 即便过了第一关，也没有任何 CORS 头，浏览器照样把响应挡掉。现在 handler 最前面（**在鉴权之前**）先归一 `Origin`、命中白名单就挂头、`OPTIONS` 命中回 `204`、未命中回 `403 {"error":"origin-not-allowed"}`。白名单走新配置键 `externalApiAllowedOrigins`（`z.array(z.string()).default([])`）——**默认空 = 一个头都不发，行为与旧版逐字节一致**，没有「装了新版就自动对外开口」这种事。三个刻意的取舍：**不支持 `*` 通配**（带 `Authorization` 的跨域请求与通配来源在规范里互斥，要放宽就得把 token 挪进 URL，那是另一种安全取舍，不在本键范围内）；**错误响应也带 CORS 头**（`applyCorsHeaders` 改用 `res.setHeader` 而非 `sendJson` 的 writeHead 参数，这样 401 / 413 / 500 这些分支同样带头——否则浏览器把 401 读成一次 CORS 失败，调用方连「token 不对」都看不到）；**配置里的尾斜杠归一**（浏览器发的一定是 `scheme://host[:port]`，尾斜杠只可能来自手写配置，让这种笔误静默失效太不友好）。`GET /health` 从 `{ok:true}` 扩成握手：`{ok, version, contract:{name:"dsh-mneme-http", version:1}, capabilities:[...17 项], cors}`——桥接先握手再注入，契约版本不匹配就降级为不注入、绝不阻断宿主自己的对话；`ok` 字段保留，旧调用方不受影响。`api-standalone.js` 另加 `normalizeOrigin` / `allowedOriginSet` / `applyCorsHeaders` 三个纯函数，`API_CONTRACT_VERSION` 与 `API_CAPABILITIES` 放在顶层常量里，能力表就是路由表的可机读版本。测试 3,513 → **3,517**（+4，改 1 处旧断言）：`/health` 兼作握手面且默认不发头；预检在鉴权之前（204 + 回显 + `Vary`）且 401 分支同样带 CORS 头；未登记 origin 回 403 且不回显；配置尾斜杠归一后仍命中。`docs/CONFIGURATION.md` 键表、README 键表与路由表同步，`README.md` 新增「网页端 / 浏览器桥接」一节说明这条链路的四个前提。

- **Release 正文里多出来的「— 。」：导语把标题的句号又接了一遍**。条目写法是 `- **标题**。正文`——句号属于标题，却落在 `parseBullet` 切出来的 body 头上；`renderNotes()` 把导语原样接在 ` — ` 后面，于是 v0.15.1 的 Release 正文出现「— 。」。修法是在拼之前剥掉导语开头的终止符（`。．.；;，,、：:！!？?` 与空白），**不动 `lede()` 的截断与 `consumed` 记账**（折叠块的切分依赖它，动它会让正文错位）。回归测试 +1：正文以句号开头时渲染成 `- **标题** — 正文…`，且结果里不出现「— 。」。v0.15.1 的正文随后用 `gh release edit` 重渲，不为此发新版本。

- **外部访问 API 的 token 只能生成一次，泄了没有撤销的路（面板「重新生成」+ 活实例热换）**。token 的来历很单薄：`createStandaloneApi` 里「为空就 `randomBytes(24)` 生成一次」，面板只读 + 复制，宿主路由 `/api/dsh-mneme/external-api` 的 PUT 只认 `enabled` / `port` / `host`——**没有任何入口能换掉它**。在「网页端桥接」这条链路铺上之后这件事变得要命：令牌得长期待在别的页面的存储里，一旦泄漏，唯一出路是手改 `user_settings` 里的 JSON。修法分三段凑成一件事：① `api-standalone.js` 的返回值里 `token` 从**快照**改成实时 getter，并加 `rotateToken()`——先落库、再换闭包变量（反过来一旦写库失败，运行中的服务认的是只在内存里的令牌、重启后退回旧值，面板显示的和实际生效的就此分家，是最难查的一种不一致）；② 新增 `src/standalone-registry.js`：一个单槽注册表。必需的接缝在于 **standalone 实例是 `src/index.js` 里的局部变量，host 路由根本看不见它**，于是「改配置」一直只能落库等下次启动；注册表让轮换意图能转交给活着的那一个，`clear` 带句柄做条件清除，避免卸载旧实例时把已被顶替的新实例一起抹掉；③ 路由接受 `{ rotateToken: true }`，成功回 `applied: "live" | "restart"`。三个刻意的取舍：**不接受调用方自填 token**（允许自填等于允许把 8790 数据面的钥匙换成 `123456`，`token` 字段一律忽略）；**`applied` 必须如实**（没有活实例时只落库、旧令牌那时仍然能开门，报成「已更换」就是用户最讨厌的假成功）；**注册表只放一个槽位**（一个 DSH 进程只跑一个 standalone server，做成多实例容器等于再造一份「谁在跑」的真源，与配置 kv 打架）。面板侧加「重新生成」按钮，两步确认（不用 `window.confirm`——宿主 webview 里它不一定存在，同知识库删除那处），成功后自动展开新令牌省一次点击。**已知边界如实写在 README**：独立 daemon（`dsh-mneme-serve`）是另一个进程、启动时读这份 kv，轮换后要重启它才会拿新值——`applied` 只描述 DSH 进程内那个服务。测试 3,513 → **3,517**（+4）：`rotateToken` 铸新值且 `api.token` 跟着变（实时视图，不是快照）/ 新值落库 / 旧令牌立刻 401、新令牌当场 200 / 两条鉴权头通道一起换过去；路由侧三条——没有活实例时回 `restart` 并落库、有活实例时回 `live` 且回显**活实例铸出的那个值**（不从 kv 再读一遍，相同要由代码保证而不是靠调用顺序碰巧成立）、自填 `token` 被忽略且库里的令牌不变。`README.md` 的「启用与鉴权」补这条口径。

- **面板两页读起来顺了：情绪页按「稳定倾向 / 单次场合」分组、情绪词一槽一色，人格页统一成一层纸**。情绪归因页此前把 trait 与 occasion 混在一列、只靠行内小标签区分，现在组头分开并带条数计数，行内档位标签撤销；情绪词新增独立色族 `--mneme-affect-1..5`（绿/琥珀/紫/蓝/红，抄图表色盘的两步混色、不 `var` 继承 `chart-*`），常见词按语义入词典、词典外按词面哈希稳定落槽——同一个词永远同一颗色，沿用「一个类别一颗恒定色」的先例。人格页把卡纸与下方两张通用卡垫上同一层纸感底色（3% 中性混色，与日记纸同配方、随主题翻转），注入预览当引文再垫一档 4%，选中的贴纸补 7% accent 淡填充与 -0.15° 悬停微倾；间距全走 token，px 棘轮零增量，渲染逻辑与既有测试锁未动。已知取舍：图上（`.mneme-relaffect`）的情绪词刻意不上色——它是边上的附加信息，加色相会被读成第三种关系；琥珀槽按图表配比 74% 只有 4.41 对比度，多混一档到 68% 才过文字主锁。

- **`vectorSearchThreshold` 从来没被读过：关掉自适应阈值等于关掉相关性下限（#713）**。`fetchThreshold` 与 `finalThreshold` 两处回落都写成 `threshold ?? 0`，于是 `adaptiveThresholdEnabled: false` 且调用方没显式传值时阈值就是 0——任意查询都返回满 top-K，README 与 `docs/CONFIGURATION.md` 承诺的「关掉 = 回到 0.65」一次都没生效过。这不是边角：三个检索入口（`src/api.js`、`src/tools.js`、`src/api-standalone.js`）本来就不传 `threshold`，所以这个开关实际把**整条 API 的默认语义**从「有下限」翻成「无下限」。键本身也确实是死的——`vectorSearchThreshold` 在 `src/` 里只剩 schema 一处，`git log -S vectorSearchThreshold -- src/` 只有 v0.7.1 的 `5b5a2aa4` 一次，从未被任何路径消费，用户设了等于没设。修法是把回落改成三级：**显式传入值（含显式 0）> `config.vectorSearchThreshold` > 0.65 硬默认**。显式 0 必须保住，热刷新与回填那三条全库扫描（`src/service.js:740` / `:1961` / `:2101`）就是靠显式传 0 要全量的。附带效果：余弦分布偏低的模型（智谱 embedding-3 这类真查询落在 0.5 附近的）终于有了逃生口——关自适应 + 把固定阈值调到 0.45，而不是只能开着一个把结果砍到几乎为零的自适应。自适应自身的 0.65 / 0.7 / 0.6 / 0.5 区间没动，本件只修回落。**测试** 3,513 → **3,517**（+4，`test/vector-threshold.test.js`）：自适应关 + 配置 0.65 → 过滤、配置 0.4 → 命中、键缺席回落 0.65、显式 0 全量返回。变异自证：回落改回 `threshold ?? 0` → 2 红（「配置 0.65 过滤」与「键缺席回落 0.65」两条）。另修一处 fixture 语义：`scripts/benchmark-recall.js` 的 legacy 臂原本靠「关自适应 = 不过滤」才让 toy 哈希嵌入的 winner 浮上来，现在显式声明 `vectorSearchThreshold: 0`——它要的是配方差异，不是相关性下限。

- **检索结果带 `_score`：能看见一条结果离阈值几分（#713 续）**。上一件把阈值修对了，但返回值里没有分数，用户调 `vectorSearchThreshold` 时只能反复试。现在三个检索入口（`src/api.js`、`src/tools.js`、`src/api-standalone.js`）都经 `service.toApiList` 吐出 `_score`，值是**真正参与 `finalThreshold` 比较的那一个余弦**（0…1，与 `vectorSearchThreshold` 同一把尺子），不是 fetch 阶段的阈值常量，也不是融合后的混合分——RRF 的 0.25 与余弦的 0.5 是两把尺子，混着报会让调阈值的人看错数。只有向量路出过分的行才带这个键：keyword 模式、或靠 bm25/实体轴回填进来的行没有余弦可比，就**不带**，DTO 与之前逐字节同形；现有字段名、排序、返回条数一律没动。**测试** 3,517 → **3,520**（+3，`test/vector-threshold.test.js`）：分数等于阈值比的那一个余弦且 DTO 透出、被阈值滤掉的行不残留、没走向量路的行不带该键。变异自证：把 `toApiList` 的透出去掉 → 第一条红。

- **蒸馏失败读数分不出是哪一种失败：`filtered-empty` 只报 `sample_types`，键名被顶掉与分类自造长得一模一样（#712）**。社区报告（0.15.1，11 月 41 成 / 691 败）三条量化事实里，最要紧的两条根本不在判据上：失败率随窗口变大单调恶化（<2k 44.9% → 8-12k 87.2% → ≥16k 100%）、同一个 model id 换线路差 30 倍（trae 2% vs wb2api 71%）——这是模型与线路的分布，代码侧只把它们记下来，不做取舍。真正能就地修的是第三条：845 次 `filtered-empty` 里有 76 次 `type` 其实合法、只是 `title`/`content` 被 `name`/`url`/`notes` 顶掉，而 `describeParseFailure` 只带 `sample_types`，于是这一型与「分类全都自造」在读数上完全一样，下一次诊断还是只能猜。本件只做两处**零行为变更**：① `src/summarize.js` 的 `describeParseFailure` 与 `summarizeParseFailureAudit` 增 `reject_reasons`（`not_object` / `bad_type` / `bad_title` / `bad_content` 逐条计数）与 `sample_keys`（被拒条目的键名签名，最多 5 条），`errorMessage` 一字不改，判定、游标、重试行为全都不动；② `src/lang.js` 的 `codingSummary` 补上 `summary` 早在 #502 就有的那两句（`type` 只能取枚举、不许自造分类；每项只输出列出的键，不许附加 id/source），中英各一份——它只在 `codingRetrospect` 打开时使用（默认关），所以这是给那批用户补的一致性，不是主路径的药。**刻意没动的**：`distillMaxChars`（24000，`src/config.js:30`）与 `summarizeParseFailureMaxRetries`（0，`src/config.js:79`）都是行为开关，改哪个都要先拍板；键名别名归一（把 `name`/`url`/`notes` 救成 `title`/`content`）是**改变入库内容**的改动，按仓库「新行为 opt-in」的规矩该单独给一个默认关的开关。**测试** 3,513 → **3,516**（+3，`test/summarize-parse-diagnostics.test.js`）：键名顶掉这一型能被数出来、自造分类与它读数不同、`codingSummary` 中英都对齐。变异自证：撤掉 `rejects` 传参 → 前两条红；把 `codingSummary` 的两句删回去 → 第三条红。

- **同一对开关被三个消费方解析成三种结果：注入侧说「有矛盾」、处置侧一次都没跑、账本里 22 条死路永远 open（#641 收尾）**。`conflictFreezeEnabled` 与 `conflictLedgerMode` 此前各写各的判据：`dsh-mneme/src/dream.js` 让 enforce 让位给 freeze（**且完全不写账本**）；`dsh-mneme/src/dream/sleep.js` 把 enforce 降成 shadow（记账照跑、处置不跑）；`dsh-mneme/src/service.js` 的注入侧**只看 ledgerMode、完全不看 freeze**，于是冻结开着时仍给矛盾对挂「以其为准」标注——用户看到处置结论，实际没有任何一件事被处置过。修法是把解析收成一个纯函数 `resolveConflictMode(config) -> { freeze, ledgerMode, degraded }`（新增 `dsh-mneme/src/conflict-mode.js`）：freeze 胜出、档位降 shadow（记账是零风险测量，停掉会断掉切 enforce 前的预注册证据；处置必须停），三个消费方全部改成调它，两条方向相反的 warn 收成一条按进程去重的 `degrading to shadow (freeze wins)`。同时把面板的写入侧也归成单选：`settings.setFeatureFlags` 在写 kv 那一刻原子归一「刚点的那个赢」（选 enforce 自动关 freeze、打开 freeze 把 enforce 降 shadow），只在 patch 真碰这两键时才动——归一必须落在写入时刻，因为面板改开关是**下次启动**才合并进 cfg（`dsh-mneme/src/index.js:242-260`）。面板文案中英各三句重写，`enumOverridden` 拆成 `enumFrozen`/`enumDegraded` 两个谓词，「同开时冻结让位」与「它优先于本档位」两句自相矛盾的话不再出现。

- **账本里「已无从消解」的行永远停在 open，注入侧照挂矛盾标注（#641 收尾）**。账本是测量记录不是处置记录：一对只要还被观察到就一直住在里面，但冲突相位的候选池是「未归档且未遗忘」（`dsh-mneme/src/dream/sleep.js` 的 `phaseConflicts`）——一侧归档或遗忘后那一对再也不会进 fresh，于是没有任何代码路径能把账本行翻走。`zombied` 一直是预留位（`dsh-mneme/src/store.js` 注释自陈「当前没有任何代码路径会写它们」）。新增 `zombifyDeadLedgerPairs()`：一条 SQL 把 `status='open'` 且任一侧已退场（或行不存在）的账本行收进 `zombied`，**只动 open**（superseded/differentiated 是终点，改写成 zombied 会抹掉「这一对是怎么结束的」），两侧都退与只退一侧同样处理。调用点在睡眠的 `conflicts` 相位之前，独立 attempt、`status:"noop"`——`deriveStatus` 里 noop 既不算 anyWork 也不算 anyError，整轮成败判定与加这段之前逐字节一致。本机库实测：59 行里 22 条死路（单侧退场 19 + 两侧都退 3），收完之后注入侧的活矛盾对从 37 降到 21。

- **「同一配置键被多处解析」「枚举有人定义没人写」这两类事，做成了会咬人的守卫**。`test/config-consumer-guard.test.js` 只登记「分叉会让不同面行为不一致」的键（`conflictFreezeEnabled` / `conflictLedgerMode`），扫源码里是否出现第二个解析处；另有一张状态枚举登记表（如 `zombied`），写者没登记就红。刻意不做成「所有键都必须单源」——`dreamProvider` 这类天生多读者的键会逼出几十行放宽清单，守卫就退化成装饰。变异自证：在 `service.js` 里塞一句读 `config.conflictLedgerMode` 会点名文件与该去的登记表；把 `store.js` 里写 `zombied` 的语句改成 `open` 会点名该枚举。已知边界：只认 `config.<key>` 直接读法，先 `const c = config` 再 `c.x` 绕得过去（记在 #719）。

## [0.15.1] - 2026-11-13

- **验证基线只记 HEAD：工作区里还没提交的改动，提交之后就永远判不到了（#648）**。`verifiedBaseline` 一直是 `git rev-parse HEAD`，而 claims 的行号取自**磁盘上的内容**——工作区脏的时候，这两者不是同一棵树。机理很具体：改了某文件第 30 行但没提交，这时跑 T1，claim 按新内容算出的行号落库、基线却记成当前 HEAD；等这个改动被提交，`diffSince(HEAD, 新HEAD)` 从改动之后起算，diff 里根本看不到这一段，claim 会被判成「没被动过」，而且**这个窗口不会自愈**——改动永远落在基线之前。修法是**把「工作区状态」单独记一份**，而不是给基线换一种表示：T1 富化时用 `git status --porcelain -z --untracked-files=all` 取脏文件清单（`src/wiki/t0.js` 新增 `gitDirtyFiles`，与 `gitHead` 并列），连同 `verified_baseline` 一起落库（`choro_pages.verified_dirty_files`，幂等迁移补列）与 evidence 旁证，页面 frontmatter 只写一个布尔 `verifiedDirty`（清单太长，不该淹掉给人读的页头）。判定侧在 `src/wiki/claims.js` 的 `summarizeClaims` 里分两层：清单里**被 claim 引用**的文件判新理由 `uncommitted`（行号来自任何提交都证明不了的树），其余文件照旧走精确 diff——**不做整页降级**，一个无关脏文件不该杀掉整页的漂移检测。刻意不写 `git write-tree` / stash 式 ref：那会留下悬空对象或额外 ref，默认 2 周后被 gc 掉，等于把可解释性押在对象存活上；文件清单是纯文本，随库走。`.chorography/**` 从清单里滤掉——那是工具自己的产地（这一轮写盘本身就会让它脏），而 claims 永远不会指向它。**老数据不猜**：`verified_dirty_files` 为 NULL 的页 = 「不知道当时工作区状态」，不判 `uncommitted`、不回填，面板照旧按提交基线比对；空数组才是明确的「当时干净」，两者严格分开。展示面同步：面板的复核理由多一档中文/英文文案，页头 provenance 对脏工作区验证过的页改成「对着 {sha} 验证（当时工作区有未提交改动）」，不再冒充干净提交。回归测试 +4（脏工作区富化记清单且 claim 判 `uncommitted`、提交之后仍不自愈；只有被引用的脏文件才牵连；老数据 NULL 与空数组语义分开；旧库幂等补列），`test/wiki-provenance.test.js` 10/10。变异自证：去掉 `uncommitted` 覆盖 → 前两条红；把脏清单当空数组处理 → 老数据用例红；去掉 `.chorography` 过滤 → 清单条数断言红；迁移不补列 → 迁移用例红。

- **无会话身份的系统写入整片没进写入准入：三类出口在 `if (!sessionKey) return verdict` 处直接把判据跳过了（#663）**。`writeAdmission` 的判据挂在 `service.saveWithDedupe` 的汇流口上，而 `evaluate` 开头有一句「无会话身份 = 系统写入，不进预算」就 `return`——预算确实不该进，**判据却连跑都没跑**。于是 autoSummarize 的蒸馏产出、dream 的总览落盘、`bootstrapFromDirectory` 的整目录导入这三条路，密钥/PII 与空白噪声一次都没判过；`writeAdmission.enforce` 打开时它们照样无条件入库。更麻烦的是三条调用点各自把返回值丢了：`dream.js` 写总览的地方根本不看 `saveWithDedupe` 的返回，`summaryStored = true` 无条件置位（拒绝也被当成「已写入」，直接反映到运行结果与常驻条）；`bootstrap.js` 解构出 `memory` 就往 `items.push({ id: memory.id })` 走，被拒时 `memory` 是 `null`，解引用抛错掉进外层逐条 catch，**拒绝理由与被拒条数一起丢**，只剩一条 warn。修法是把「会话时间线」和「判据」拆开：第 1 级判据（空白/噪声、密钥/PII）与会话身份无关，对所有写入照跑；命中且 `enforce` 时 `gate` 记 `null`（没有会话就没有预算维度）、拒绝照样生效；判据之后才 `if (!sessionKey) return judged;` 挡在预算/同话题冷却/内容哈希之前——这三样都要一条真实会话时间线做基准，硬凑一个假 `session_key` 会把真实会话的分布污染成两截，读审计的人再也分不开。`record` 的落行条件同步改成「放行档必须有会话且有 gate，拒绝档一律落行」：系统写入的放行不该留计量行（读不出分布，只撑大审计表），但**拒绝是一次真实的丢弃，必须留行**，`session_key` 记为 NULL。调用点各自补上拒绝处理：dream 只在非 `denied` 时置 `summaryStored = true`；bootstrap 解构出 `reason`、`denied` 计数与 `items.push({ action, id: null, title, reason })`，返回对象多一个 `denied` 字段——不再让 `null` 掉进 catch 把理由吃掉；standalone HTTP 那条路径的注释从「拦不到」改成「只过第 1 级」，显式 422 分支保留（落到 `toApiList([null])` 会变 500，把「被拒」伪装成「服务器出错」）。`sensitiveScanEnabled` 的文档口径一起校正：它覆盖所有写入的第 1 级，无会话身份的路径同样在内。**两处刻意没接**：`share-import.js` 走 `store.save` 而不走汇流口（`docs/SHARE.md` 把收包侧定成信任边界，要接得先改那条路，不在本件范围）；`saveWithDedupe` 的 `existing` 合并分支在准入之前就 `return`，合并写入整条绕过闸门——这是另一条缺口，同样单独处理。**测试** 3,496 → **3,502**（+6）：`test/write-admission.test.js` 覆盖三档系统写入（默认档不判不落行、观察档落行且 `session_key` 为 NULL / `metadata.gate === null`、拦截档 `denied` 且零行），以及 bootstrap 与 dream 两条真实出口的集成（被拒条数、`id: null`、无 summary 行、审计行带命中类型）。变异自证：把 `if (!sessionKey) return judged;` 挪回判据之前 → 4 红；`record` 恢复旧 guard → 拒绝档落行断言红；dream 改回无条件 `summaryStored = true` → 集成用例红；bootstrap 不接 `denied` 分支 → `report.denied` 与 `items[0].id` 断言红。

- **状态页「8 周沉淀」图看得懂了：图例补颜色色标，柱高的共同基准也写明白了（用户反馈）**。图上每周两根柱（琥珀＝进来的、绿＝稳住的），图例却只有四段纯文字「新增 / 巩固 / 归档 / 巩固·新增」，读者只能猜哪根柱对应哪个数字；「柱高按最近 8 周单周最高新增折算」这件事也一个字没提。现在图例每一项前面挂同色圆点（直接引用 `--mneme-sink-added` / `--mneme-sink-merged` 两个语义色，不另立颜色，避免与 donut 的组件色撞成两义），归档压根不给色块、只在数值后注明「未画入柱」——它本来就不进曲线、只报总量，给它一个色标（哪怕是空心点）就会长得像第三根柱的别名；图下补一行「柱高同基准：按最近 8 周单周最高新增折算」。`lib/client.js` 是独立手写的面板 bundle（`scripts/sync-lib.js` 只做 src→lib 拷贝、不碰它），所以改动只落在它自身与测试/CHANGELOG。回归锁加在 `test/client.test.js` 的沉淀图用例：两个色标必须引用语义色、归档项必须标明未画入柱。

## [0.15.0] - 2026-11-13

- **第三处「默认开」的开关翻过来了：`memoryQualityFilter.enabled` 的读取从 `=== true` 改成 `!== false`，裸配置调用方不再静默拿到「关」（#692 尾巴）**。上一批（同一条 issue 的另两处 `dreamMergeGuard` / `resilientModelDownload`）把这一处刻意留下，理由是它挂在**自身带 `.default({})` 的对象**里、经 Config 的调用方一直是开的；现在按拍板把它翻过来，契约变成一句话：**默认开，只有显式 `false` 才关**。翻的过程中浮出第二层问题，比读法本身更隐蔽——评分块的阈值读取是 `qf.minContentLength ?? 10`，**`qf` 自身缺席时（裸配置不传 `memoryQualityFilter`）这行直接抛 TypeError**，被 `saveWithDedupe` 的 best-effort catch 吞掉，于是「没归档、也没分数」，看起来就像默认关：只改读法、不改这里，翻完等于什么都没发生（第一版实测 3499 条只红 1 条，且那 1 条是 `src/`↔`lib/` 发布漂移）。所以 `minContentLength` / `archiveThreshold` / `exemptImportance` 三处读取全部走可选链，回落到 10 / 30 / 4。**修好之后才是真实代价**：全量 430 条红，全部来自 fixture 用两三字短正文（「入门」「喜欢猫」），靠过滤器默认关才留在库里被检索到——那些测试考的从来不是过滤规则。落法不是逐条改正文，而是把前提**写一次**：新增 `test/helpers/test-config.js` 的 `testConfig(extra)`，返回 `{ memoryQualityFilter: { enabled: false }, ...extra }`；118 个测试文件的 295 处 `config: {}` / `config: {…}` 包成 `testConfig({…})`，另有 15 个自己拼 `config` 变量的 setup 在 `createService` 处包 `testConfig(config)`（调用方传的对象仍优先覆盖，显式 `enabled: true` 照旧生效）。**需要过滤行为的测试自己显式传 `{ memoryQualityFilter: { enabled: true } }`**——`test/quality-filter.test.js` 的 setup 就是这样，它的文件头注释也从「raw configs 保持旧行为」改成「默认开、只有显式 false 才关」。**行为变化**：绕过 `Config` 的程序化 `createService` 调用方（第三方、直连单元的装配）现在默认开着质量过滤，短写入会被归档；要旧行为须显式 `memoryQualityFilter: { enabled: false }`。`docs/CONFIGURATION.md` 与 README 的两处表格本来就写「默认 `true`」，这次是代码终于追上文档，不再改文档。**daemon 那一格是评审照出来的**：`src/serve.js` 自己装配的最小 cfg 原本一个 `memoryQualityFilter` 键都不带 —— 旧契约下缺席等于关，翻成默认开之后缺席就等于开，而 daemon 只从持久化 flags 展开过 `distillRecords.enabled` 一组、结构上看不到宿主的 bundle config。后果不是「多归档几条」，而是**面板上的开关对 daemon 无效**：用户明明关掉了质量过滤，独立服务这边照样把短写入归档（实测 `content:"中文"` / `importance:3` → `archived:true, score:20, tags:["short_content","low_quality"]`）。修法与蒸馏那一格同款：把 kv 里平铺的 `memoryQualityFilter.enabled` 展开进 cfg；**没设过就不写**，默认值只留在 `src/config.js` 的 schema 里，本处不自造第二份默认口径。`docs/DAEMON.md` 的「第一期不吃宿主配置」补上这两个例外，以及那条残留不对称（只靠 bundle 配置打开、从没在面板点过的用户，宿主认、daemon 不认）。**测试** 3,499 → **3,503**（+4）：裸配置下短正文被归档且 `quality_score` 确实落库（这条同时是「阈值读取不许抛」的回归锁——抛了就没有分数）、显式 `enabled: false` 时不评分不归档不打标（分数是 NULL 不是 0）、面板关掉后 daemon 不评分也不归档、从没设过时 daemon 按默认开处理。变异自证：读法回退成 `=== true` → 1 红；`minContentLength` 去掉可选链 → 1 红；撤掉 `serve.js` 的 flags 展开 → daemon 那条 1 红；还原 → 全绿。

- **两个「默认开」的开关用 `=== true` 读取，绕过 Config 的裸配置调用方下默认值落不了地（#692）**。`dreamMergeGuard`（`src/dream.js` 的 dream 主链路、`src/dream/sleep.js` 的 sleep 链路各一处）与 `resilientModelDownload` 的默认值都只写在 zod schema（`src/config.js`）里：走宿主没问题——`src/index.js` 先经 `Config(config)` 解析，默认值已落进对象；但**绕过 Config 的调用方**（测试、第三方程序化 `createService`、直接 import 单元的装配）拿到的是 `undefined`，`=== true` 把它当 false，于是「默认开」等于默认关。两处统一改成 `!== false`（与 `autoInject` / `autoDream` / `hybridInject` / `heatEnabled` / `summarizeBatchCrossTypeDedupe` 同一惯例）。`resilientModelDownload` 的落点特意**不在构造函数**：`LocalEmbedder` / `Reranker` 刻意「只在显式 true 时启用」（直连构造的旧调用方保持裸 fetch，见 `src/local-embedder.js` 的 issue #194 注释，`test/local-embedder.test.js:79` 锁着这个契约），所以判据收成 `resilientDownloadEnabled(cfg)` 放在装配层（`src/semantic.js`），两条装配路径共用。schema 里的默认值一律不动，关掉仍然靠显式 `false`。

  **第三处 `memoryQualityFilter.enabled` 本批刻意留下，已由上一条翻过来**。当时不动的理由与上面两处不同：它挂在一个**自身带 `.default({})` 的对象**里，经 Config 的调用方（也就是宿主与所有正常装配）一直是开的；`=== true` 与 `!== false` 的差别只出现在「整个对象都不传」的裸配置调用方身上。把那半边也翻过来，等于重定义「程序化 `createService` 的默认契约」——当时按既有 fixture 估算会让断言 **421 条变红**（复测确切是 430 条，差在 #695 之后新增的用例），因此这属于要单独拍板的接口决定，留在 issue #692 里跟进，不与本批两处混在一起。

  **测试** 3,496 → **3,499**（+3）：`test/issue-692-default-on-reads.test.js` 三条——裸配置下 guarded 类型（`constraint`）的 merge 被 skip 且理由点名 `dreamMergeGuard`、显式 `dreamMergeGuard: false` 时同一条 merge 落库、装配判据三态（`{}` / `undefined` / `true` 为开，`false` 为关）。变异自证：两处各自改回 `=== true` → 2 红（默认开那两条），还原 → 3/3 绿；「改成恒真」会被那两条反向对照抓住。

- **知识库未启用时的空态文案指错了分组名（#668 尾巴）**。空态一直写「设置 → 记忆(mneme) → 功能 → 知识库」，但 v0.13 起 `group.ext` 是独立分组、标签是「扩展功能」（英文 `Extensions`），「知识库」只是组里的一项——照这句话去设置页找「知识库」分组会找不到。中英两版都改成「功能 → 扩展功能」并点名组内那一项，`test/client.test.js` 的文案锁同步跟上。

- **跨类型同义双录：蒸馏提示词里「宁可拆成多条」把同一件事记了两遍，而三处去重各守一道类型闸（#687）；实体表 75% 的实体只被提过一次、名字只按大小写敏感精确匹配（#688）**。两条 issue 报告的是同一个根病：**记忆的「类型」被当成了「对象身份」**。#687 上报者（xueyue33）给的分布很刺眼——他自己库里 `sim>=0.85` 的 81 对近重复中 **72 对跨类型**、`>=0.90` 的 7 对中 6 对跨类型；`sim>=0.88` 的 24 对里 21 对跨类型。四处夹缝逐个核过都成立：`src/lang.js` 的 `codingSummary` 明确让模型「宁可拆成多条」而 `pitfall`（现象+根因+规避）与 `constraint`（约束+来源）本就是同一结论的两种写法；`src/service.js:1480` 的 `findSessionDuplicate` 用 `store.list({ type: memory.type, source, limit: 200 })` 锁死同类型同会话；`src/dream/clustering.js:117` 的 `findPotentialConflicts` 首行 `if (memories[i].type !== memories[j].type) continue;`；dream 巩固提示词同样写着「仅合并同类型」。**我们不开常开类型闸**：本机活跃库 9,275 条带向量的记忆里跨类型 `cosine>=0.90` 共 45 对，逐对读正文后 **36 对（80%）确为同义，9 对合并会丢信息**（5 对时间序列/状态快照、2 对症状 vs 修复、1 对结论反转、1 对版本号不同）——也就是说「凡是跨类型高相似就合并」每 5 对要吞掉 1 对真互补的信息，而这类对只占活跃总量 0.97%，收益与风险不对称。落地的三层是**源头互斥 + 批内去重 + 存量一次性处置**：① `codingSummary` 提示词（中英双语）补一条互斥约束——同一结论只记一条，`pitfall` 与 `constraint` 不双写，时间序列/状态快照写进同一条；② 蒸馏落盘前做**批内**跨类型去重，只对 `pitfall↔constraint`、`history↔project` 两组生效（正是实测最集中的应用对：9 对 + 8 对），`planBatchCrossTypeDedupe(entries, { minSim })` 是纯函数——按相似度降序、每条最多被退休一次、不许链式藏行（A 取代 B 的同时 B 又取代过 C 会把 C 永久埋在链底）；门槛 `BATCH_CROSS_TYPE_MIN_SIM = 0.85`（textSim，不是余弦，词面重合是这两组对的主特征）、`BATCH_CROSS_TYPE_MIN_CHARS = 24`、`BATCH_CROSS_TYPE_MIN_LEN_RATIO = 0.5`；③ 处置走 `store.supersedeChain` 只写 `superseded_by` / `superseded_at`，**保留正文更全的一条、被取代者正文零改写、不归档、不 merge**——判错时旧行仍在库里、显式搜索照旧读得到，且 `supersededIds()` 的 `JOIN ... AND w.archived=0` 让继任者一旦被归档旧行自动回到可见，等于自带回退。刻意**没有**复用 `src/dream/decisions.js` 的 `supersedeInfoFirstPair`：它走 `service.update` 会在正文尾部追加「已被取代」前缀，与「正文零改写」直接冲突。**默认开**（2026-11-13 拍板）：这个开关存在的意义就是让新写入不再双录，默认关等于修了不生效，所以 `src/config.js` 给 `true`、设 `false` 是 kill switch，且关时审计行的 `batchDeduped` / `batchPairs` 两个键根本不出现——加开关之前的行为逐字节不变。两个键同时登记进 `settings.js` 的 `FEATURE_FLAG_BOOLEANS` 与 `FEATURE_FLAG_NUMBER_RANGES`，面板上能改。存量 17 对**不由代码处置**：只读脚本 `scripts/cross-type-dedupe-dryrun.mjs` 出清单（输出**禁止落在仓库内**，清单里含记忆原文），复核后由人决定、按纯 SQL 打链。

  **#688 的修法只落在写入侧**。上报者库里 12,700+ 实体、38,500+ 关系、孤儿 41%、`mention_count=1` 占 72%；本机 live 库（只读打开）实测实体 **25,474**、关系 **59,715**、`mention_count=1` 占 **75%**、大小写/空白重复 262 组；而按 `entity_relations.memory_id` 真实连接口径，孤儿是 **17.9%（4,560 行）** 而不是 41%——口径不同，这里写清楚。存量**不做合并**：实体 id 是 `randomUUID()`，合并要重指 59,715 行关系且 `entity_relations` 没有唯一约束，重指过程一旦中断会造出重复边，收益（0.68% 的实体）与风险同样不对称。改的是查找键——`findEntityByName` 从 `WHERE name = ?` 改成 `lower(trim(name))` + `type` 的等价比较并为此建表达式索引（`DeepSeek-V3` 与 `DeepSeek-V4` 是两个不同对象，不剥版本号后缀；`createEntity` 落库只去首尾空白、**保留原大小写**用于展示）。类型维度不能省：实测去掉 type 会误并 95 组（`constraint` 与 `pitfall` 常同名）。另外 `entities.canonical_memory_id` 是 v0.7.1（`5b5a2aa4`）引入的预留列，**从没接通线**——`src/store.js` 里只有 DDL、行映射、`INSERT`、`UPDATE` 四处 plumbing，没有任何调用方写它或读它，25,474 行全 NULL；这次按幂等迁移删列（`PRAGMA table_info` 判断 + `ALTER TABLE ... DROP COLUMN`，宿主 SQLite 3.51.3 支持）。迁移成本实测：25,474 行旧 schema 表首次 `createStore` **396ms**（含建表达式索引），二次 24ms。

**升级不可逆，降级前必须备份**：`ALTER TABLE ... DROP COLUMN` 是单向门——旧代码里没有 `addColumn`，把插件降回仍带 `canonical_memory_id` 的版本后，`UPDATE entities ... canonical_memory_id` 会报 `no such column`；`src/entities/extractor.js` 逐实体 catch 后 `extractEntities` 降级为 `{ ok: false }`，即**记忆写入照常、实体与关系停止落库**（warn 变多），直到重新升级。历史库本身安全：`sqlite_master` 里没有引用该列的 view / trigger / index。

  **测试** 3,488 → **3,496**（+8）：`test/summarize.test.js` 覆盖默认路径打链、kill switch 完全不碰、跨类型对之外的组不并、链式藏行被拒、`dup` 已有值跳过；`test/entities.test.js` 覆盖大小写/空白命中、版本号不归一、type 隔离、旧库补列删列幂等。变异自证：把默认改回 `false` → 2 红；`MIN_SIM` 降到 0.5 → 2 红；去掉 type 维度 → 1 红；`lower(trim(...))` 改回精确匹配 → 2 红。另外如实记一处**两份尺子**：dry-run 那 17 对是按 `cosine>=0.90` 挑的，线上规则判的是 `textSim>=0.85`，报告里 `textSimBands` 是 `0.9-1:1 / 0.8-0.9:2 / 0.7-0.8:3 / 0.6-0.7:5 / 0.5-0.6:6`——这 17 对里只有约 1–3 对会被线上规则真认出来，所以存量清单**不能**当作「新规则会抓到什么」的证据，线上规则偏保守是设计。

- **仓库地志的身份与位置分家：`portable_key` + 每机位置表，双系统 / 双机共享同一个 memory.db 时地志第一次可以跨端复用（#581）**：mneme 把「库共享」做到了（`memoryDir` + WAL + busy_timeout），chorography 是唯一一处因为记了本机绝对路径而破坏这个前提的功能——Windows 端登记的行，macOS 端拼出来的路径不存在；再跑一次 T0 又多出第二行，从此不带 `repo` 参数的调用命中 repo-ambiguous；T1 的逐字符严格匹配更意味着**每端都必须先各自跑一次 T0**。修法按 issue 的最小方案落地，三个概念各就各位：**身份** = `choro_repos.portable_key`（新列，幂等迁移），取 `remote.origin.url` 归一化——协议头 / 尾斜杠 / 尾 `.git` / 大小写剥平，scp 形态（`git@host:path`）的冒号换 `/`，**userinfo 整体剥掉**（token 不进键：泄进库里是一回事，令牌轮换后同一仓库算出不同键是另一回事）；无 remote 退化到**根提交哈希**（`git:<hash>`，跨副本恒定且与「碰巧同名的别的仓库」天然区分——issue 提的「退化为仓库名」不能用，目录名与 package name 重合率太高，第二次登记会吃掉别人的行，实现期在测试夹具上当场撞到）。**位置** = 新表 `choro_repo_paths(repo_key, host_id, root_path, last_seen_at)`，`host_id = os.hostname()`，T0/T1 登记时 upsert。**读侧**（`queries.js` 的 `localRootPath`）按当前 host 取本机路径、取不到回退身份行的 root_path——单机库两个值恒等、行为逐字节不变；本机没登记过时落进既有的 page-missing / unreadable 失败口径，不会拿别的机器的路径读出错误内容。**T1 的登记校验**从「root_path 逐字符相同」改成「本机路径命中**或**身份已登记」——同一仓库在另一台机器登记过，本机直接认领那一行富化，消灭「每端先各跑一次 T0」；认领同时落本机位置行。写路径（`/choro/run`、`/choro/t1` 后台任务、`/choro` 命令的过期判定）同样改吃本机根。**两个刻意的取舍**：① 同键登记收敛到同一行，但 root_path 的 UPDATE 前先查目标值是否被别的行占着（被占保留原值、位置走位置表）——升格期已跨端登记出的重复行**不合并**（页面与 claims 挂在 repo_id 上，机器间合并行等于改写归属），强行改会撞 `idx_choro_repos_root` 直接抛；② 升格存量行的键留 NULL，由它自己的机器重跑 T0/T1 时补上，不猜。已知边界：kb 导入的 choro_page source 是导入当时的绝对路径快照，跨端复用时会失配，另账处理。回归测试 +10（URL 归一化形态表含凭据剥离 / 无 remote 退化链与恒定性 / 旧库补列补表且重开幂等 / 位置表同键同机覆写 / 同键跨端登记收敛同一行且 created_at 不动 / 升格期 root 被占不强改 / 读侧三 host 各解析各的 / **T1 跨端认领端到端**：克隆检出直接富化身份行并登记本机位置），另把四个「同库登记两个相同夹具」的既有用例显式区分开（无 remote 键是根提交哈希，同秒提交的相同内容会同键收敛——这本身就是退化链设计的防误并性质）。变异自证 3 例（删 `upsertChoroRepoPath`/`choroRepoPathFor` 的 return 出口 → store 用例 3 红；读侧 `localRootPath` 去掉位置行解析 → queries 用例红；T1 去掉 byKey 认领 → 端到端用例红），恢复后全绿。**评审补丁（PR #679，六条 Major 全部成立）**：① **路径回退要核验身份**——两台主机的同一条绝对路径可能各自检出不同仓库，`upsertChoroRepo` / T1 的登记校验、读侧 `localRootPath` 都改成「身份优先，路径回退只接受无键存量行或键一致的行」；核验用 `portableKeyFor`（一次 git 读取，按「键+路径」记忆化），不符时读侧返回空串并按 `page-missing` / 不可读上报，绝不 `join("", rel)` 去读进程 CWD；`claimDrift` 的 `hasT1` 同样加了空根守卫。② **身份唯一**：`portable_key` 加部分唯一索引（`WHERE portable_key IS NOT NULL`），插入撞唯一键时回读同一身份行改走更新——并发登记不再产生重复行；索引建失败（存量重复键）退成非唯一索引，不让插件起不来。③ **URL 解析分清端口与 scp 分隔符**：带协议头时 authority 的冒号是端口（默认端口 ssh 22 / https 443 / git 9418 剥掉，其余保留），只有 scp 形态的冒号才是路径分隔符；④ **userinfo 只在 authority 段内剥**，仓库路径里的 `@`（`repo@stable`）不再把主机与路径一起切掉。⑤ `repoByCwd` 的最长前缀改为比较候选自身路径长度（原实现拿身份行里那条外地路径比长度，内层本机路径永远赢不了）。新增回归 5 条（端口 vs 路径段 / 路径里的 @ / 同路径另一身份拒绝且原行不变 / 回退目录身份不符报 page-missing / 前缀比较用候选长度），变异自证 6 例逐条变红。**二轮评审补丁**：① **写路径补空根守卫**——`/choro/run` 原先直接吃 `localRootForRepo` 的返回值，该方法在本机未登记位置、且回退目录身份核验不过时返回空串，`resolve("")` 即宿主 cwd，T0 会把那里的模块与页写进这条 repo 行（「同一路径不同仓库」事故的另一半：读路径挡住了、写路径漏了）；现在空根直接 409 `repo-not-reachable-here`，并对旧装配沿用 `typeof` 守卫退回 `root_path`。② **userinfo 只在主机段内剥**：scp 形态先在冒号处切开再找 `@`，`github.com:team/repo@stable` 不再退化成整段丢失的 `stable`。③ 唯一索引建失败退普通索引时补一行 warn，不再静默降级。新增回归 2 条（空根 409 且不触 T0 / 旧装配缺方法退回 `root_path`），URL 形态表补 5 条断言；变异自证 4 红（撤守卫 + 退回全串 `indexOf("@")`）。
- **取代链与遗忘的接缝修好了：继任者被 `memory_forget` 之后，被取代的旧值不再回潮成为「当前答案」（#532 存储层半边）**：#532 主楼的现象是「更正两个事实、只忘一个，保留的那个答回更正前的旧值」。`docs/FORGET.md` 的定案把根因拆成三段接缝（更正落新行且旧行活跃 / `memory_forget` 行粒度 / 旧值行成了唯一幸存载体），其中第二、三段的交互有一个**确定性**缺陷：`#650` 给 `supersededIds()` 加的守卫把「继任者归档、遗忘、删除」统一当成「继任者退场」，于是继任者一旦被遗忘，被它取代的旧行就重新回到注入面——而 `memory_forget` 的语义恰恰是「我不要再记得这个内容」，让用户明确抛弃的旧答案借继任者的退场回潮，正是本报的现象。现在两种情况分开：**遗忘继任者**不再恢复旧行可见性（旧行仍留在 suppressed 集合里、注入面不选它，但显式搜索照旧读得到——`fuseRecall` 只降权 0.5，不是沉默的不可逆失效）；**归档继任者**维持 #650 原语义恢复可见（归档是整理面退场、可恢复、且常是合并落点，旧行可能是唯一载体），并加回归锁防止这条修正顺手改掉它。`memory_forget` 的回执同时报出连带面：新增只读 `store.supersedeContext(id)`（`{ supersededBy, predecessors }`）经 service 透传，抑制一行时若它取代过 N 条更早的记忆，回执明写「它们保持隐藏（显式搜索仍可达）、不应被当成当前值」——模型不必自己猜；恢复与无链行不渲染那句话。**明确没修的部分**（写进 `docs/FORGET.md` §5，别读成闭环）：没有取代链的库（dream/sleep 未运行或 `conflictLedgerMode` 关着）里 `memory_forget` 依旧行粒度，§4 合成轨迹的「旧值幸存」断言依旧成立——写侧自动识别「同主题改值」需要 LLM 判断进热路径，仍按 R2/R3 等排期。回归测试 7 条（遗忘继任者旧行保持抑制且不入注入面 / 显式搜索仍可达 / 恢复继任者后仍抑制 / 归档继任者按 #650 恢复 / 回执报连带面且恢复时不报 / `supersedeContext` 空行返回 null 与计数只认指向本行的行 / **旧装配缺 `supersedeContext` 时回执降级、遗忘本身照常完成**）。最后一条补齐了审计发现的一处健壮性缺口：工具层原本裸调 `service.supersedeContext`，旧装配或手写测试替身没有该方法时会抛 `TypeError` 把整条遗忘操作打掉——回执增强不该有否决权，现按「无链信息」降级（与 `service.js` 的 store 层守卫对称）。变异自证 5 例（把 `forgotten = 0` 条件加回去 → 1 红；去掉 `archived = 0` 守卫 → 1 红；回执 `predecessors` 恒 0 → 2 红；恢复时也渲染连带面 → 1 红；删掉工具层 `typeof` 守卫 → 1 红），恢复后全绿。**评审补丁（PR #681，两条 Minor）**：回执只承诺「现在真的成立」的事——`supersedeContext` 增 `chainActive`（与 `supersededIds` 同判据：继任者被归档 ⇒ 旧行已恢复可见，不再声称被压住）与 `activePredecessors`（仍活跃的前序条数）；渲染句改成「不计为当前值」，可查承诺只给活跃的那部分（`the N that remain active`），全退场时不作可查承诺。变异自证 3 例（归档后仍称链生效 / 可查计数不筛活跃 / 渲染不看 `chainActive`）逐条变红。
- **设置页加搜索：一张框扫全部组，两层折叠里的行也够得到（#653）**：设置页攒到 30+ 个开关后，「新增功能找不到入口」成了反复出现的抱怨（#607 的知识库、#653 的原话「浏览器的搜索功能在设置页面也搜不到『知识库』」）。浏览器 Ctrl+F 搜不到的机理很具体：**收起的组根本不在 DOM 里**——「全部设置」与「高级」两层折叠把不渲染的行藏在了 React 树之外，页内查找无从谈起。修法是在设置页顶部加一个常驻搜索框：有词时目录（#518）让位（跳转目标多半已被过滤掉，留着只会点到没反应），五组卡片按节过滤——**组标题或该组任一卡标题命中则整节原样显示**（搜「连接」应该看到全节而不是几行），**功能开关卡则切成命中行平铺**，两层折叠被绕开：折叠里的行恰恰是搜索最该够到的地方。行目录从六张常量表拼出来（`FEATURE_GROUPS` / `FEATURE_CHILDREN` / `FEATURE_ADVANCED_BOOLS` / `FEATURE_ENUMS` / `FEATURE_STRINGS` / `FEATURE_NUMBERS`），刻意不立第二份清单——任何一张表被绕开，那一层的行就从搜索里消失；四个没有通用渲染器的枚举键（embedProvider / 思考强度×2 / 地志档位）经 `SEARCH_ENUM_SOURCES` 补登记，取值直接引用各自已有常量。搜索分支的行渲染器与正常视图**同一份**（`boolRow`/`enumRow`/`strRow`/`numRow`，`enumRow` 为此加了 `valuesOverride` 形参而不是被克隆一份）——搜索路径改的行与正常路径逐字一致。子行在搜索结果里不缩进、不带 gate 标注：搜索结果是「这个键存在、可在这里改」，父子关系留给正常视图讲。全搜无果时有明确空态（点名搜索范围是名称/说明/键名），不是白屏也不是空卡。无新配置键（搜索不改任何行为，是纯视图过滤）、无新 CSS 色声明（布局走内联样式与既有类，#178 的对比度锁不受影响）。回归测试 9 条：索引必须走全六张表、**索引里每个键在双语词典各有一条标签**（76 键全量核对，缺一侧就会有一侧把键名当标签渲染）、目录让位与空态在场、`FeaturesCard` 唯一调用点且搜索分支复用四类渲染器、四条 i18n 键恰好中英各一条，以及评审补的四条：**每个用字面量渲染的行键都必须登记进某张可搜表**（`injectRotationTurns` 此前漏登记——它挂在自己的总闸下、不在任何组项数组里，只断言「索引引用了六张表」抓不到这一类）、搜索结果分支必须渲染 `saveError`（PUT 失败时控件回滚，不显示就成了「改了没反应」）、组内每张卡片标题都要在 `SECTION_TITLE_KEYS` 里（`configKeys.title` 此前缺席）、搜索框与空态文案必须分清「开关按行匹配」与「分组/卡片按标题匹配」。变异自证 8 例（索引删 `FEATURE_ADVANCED_BOOLS` / 删 `FEATURE_ENUMS` / 目录不让位 / enumRow 不传 valuesOverride / 漏登记 `injectRotationTurns` / 搜索分支不渲染 saveError / 漏登记 `configKeys.title` / 文案回退 → 各自变红），恢复后全绿。
- **wiki 面板三处「给人看」的口径修正：机器标记不再露、文件 status 与库同步、树的缩进看真父子（#582）**：chorography 的价值主要在「人看」，但面板把三件「给程序看的东西」也摆了出来。**① `<!-- CHORO:T1:START/END -->` 等机器标记原样显示**——`renderWikiMarkdown` 没有 HTML 注释分支，t0/t1 用来剥段与回填的段落边界成了一行行裸文本；现在渲染层跳过「整行以 `<!--` 开头」的行，且**挂在代码围栏分支之后**（``` 块里的 HTML 注释是内容不是标记，先剥了它示例就缺行）；`choro_read_page` 的工具回执与磁盘文件原样不动——真源纪律只约束数据面，渲染层另有一层口径。**② frontmatter 的 `status` 在 T1 之后不回写**——T1 成功只改库（`markChoroPageEnriched`），文件里那行永远停在 T0 写的 `skeleton`：11 个已富化模块页的文件与数据库状态全部不一致，看文件的人会以为从没富化过。现在 T1 成功路径（`enrichPageFile` → `markChoroPageEnriched` 同一条）把 `status: enriched` 一起写进 frontmatter（键名进 `render.js` 的 `FM_STATUS`，与 verified 两键同住——frontmatter 的形状属于页面格式）；失败路径不写，文件停在 skeleton 与「首次失败不标 failed（骨架仍是有效产物）」的库侧口径一致；重富化幂等覆写、不重复插行。**存量已富化页的文件不做批量回填**（那些文件有用户手写的 HUMAN 保留区，机器批量改写内容文件不可逆），重跑一次 T1 即自然对齐。**③ 左侧模块树的缩进按 slug 连字符数算**——slugify 把路径分隔与一切非字母数字都变成 `-`，目录名自带的连字符与去重序号（`-2`）都会冒充层级，`packages-computer-use-src` 被画成三层深而 `docs`/`root` 顶格；现在用 `moduleMap` 本来就返回的 `id`/`parent_id` 建真父子序：根（无父或父不在表里）按 slug 序先出、孩子紧跟父后，环成员防御性归入根层兜底（宁可用根层平铺也不能静默丢行——树少一页等于入口没了）。回归测试 5 条：T1 成功把文件 status 推进到 enriched / 重富化幂等且 status 只有一行 / 失败路径不动文件 / 渲染器跳过分支必须挂在围栏分支之后 / 树构建必须用 parent_id 且连字符计数彻底退场。变异自证 4 例（删标记跳过 → 红；树退回连字符 → 红；撤 status 回写 → 红；回写错值 skeleton → 红），恢复后全绿。
- **`dream_runs` 第一次有了保留期：`dreamRunsTrimDays`（opt-in 默认 0）裁掉窗口外轮次的重载列，行与骨架一个字节都不动（#557）**：这张表是四个 `*RetentionDays` 都不覆盖、也没有任何 `DELETE` 路径的唯一一张——单行 `input` 快照体量随记忆数涨、轮数随天数涨，两个因子**相乘超线性**（报告库占约 43% 的页），再叠加热快照 `VACUUM INTO` 是整库副本，它同时放大库与备份两处开销。issue 的建议 1（加保留期键 + 启动期清理）方向对，但按 11-04 的评论对齐口径落地：维护者 2026-09-23 拍板 3 是「**裁列同意、删行不同意**」，而 `dream_runs` 的每一行能回放一次巩固是 `distill_runs` 不复用它的理由——所以这里**不删行、不判「最近 N 轮」**（那三处读最新行的消费者 `lastDreamRunAt` / `lastDreamBaseline` / `getLatestPolicyEpoch` 读的全是骨架列，不受裁剪影响，自然也不必为它们保尾）。裁的是三列重载：`input`（记忆库快照，可由库重建）、`decisions`（原始 LLM 决策）、`outcome`（action 映射）——issue 评论实测列文本 13.26 MB 里 50.1% + 30.5% + 17.8%；`snapshot_hash` / `status` / `provider` / `receipt` / `policy_epoch` / `store_count` 等骨架列与行本身永远保留，窗口外轮次的离线回放降级为**骨架级**（与 `reclaim` 清 input、`dreamInputSummaryEnabled` 的瘦身同一条口径，`docs/CONFIGURATION.md` 写明三处互不冲突）。**`organize` 行整体豁免**：它的 `input` 是 apply 的重放载荷、`outcome` 挂着 `dry_run_id` / `applied_at` 链，裁了会让 apply 静默空转并锁死报告——谓词与 `clearDreamRunInputs` 同一条边界。**opt-in 默认 0 = 不裁**：升级后行为逐字节不变，键的形态对齐 `recallRetentionDays` 一族（顶层扁平键、只从配置文件改、`settings.js` 白名单同族现状一样不进——族里还没人开「进面板」这个头，要开得同时补 `api.js` 的 NESTED 表与 `client.js` 的面板行）。启动期执行（与其余四张表同策略：读装配后的 cfg、失败只 warn 不挡启动），**真裁到了才出一行 info**——常态一个字都不出，别把启动日志刷成心跳。`dreamRunsTrimStats` 与 `trimDreamRunPayloads` 共用同一谓词，报告数字与执行数字同源。回归测试 7 条（窗口外裁三列且骨架列逐列不变 / 行永不删 / organize 整体豁免 / 重跑 changes 为 0 / stats 与执行同口径 / 空表与无命中不抛 / 配置键默认 0 与边界 + 文档面列出该键 + 接线锁「0 不裁、读 cfg、失败只 warn」）。变异自证 4 例（删 organize 豁免 → 2 红；`> 0` 改 `>= 0` → 1 红；默认改 90 → 1 红；裁剪 SQL 漏掉 `outcome` → 3 红），恢复后全绿。

## [0.14.0-beta.3] - 2026-11-12
- **品牌视觉换新：README 头图与插件列表图标**。三处 README（根、`dsh-mneme/`、`mcp/`）顶部改用 `images/mneme-banner-hero.webp`（1672×941，282 KiB）——原图 2.1 MiB 的 PNG 会让 `images/` 目录体积翻倍。根目录用相对路径，两个子目录用 raw 绝对地址：npm 详情页不解析相对图片路径，`../images/...` 在 npmjs.com 上必然裂图。
- **插件列表图标从手绘 SVG 换成位图**：`package.json` 的 `icon` 改为 `assets/icon.png`（256×256 RGBA、圆角透明、120 KiB，仍在宿主 `iconOf()` 的 256 KiB 上限内）；`assets/icon.svg` 删除。列表图标不再要求与客户端内联 mark（`MNEME_MARK_D`）同形，`test/client.test.js` 的图标用例改验 PNG 魔数、IHDR 边长、位深与 RGBA 通道——宿主对坏文件是静默回落成通用插画，不报错。

- **远程 embedding 下第一步的注入拿不到向量：预取还没回来，渲染已经同步跑完了（#683 第 1 条）**。`prefetchQueryVector` 在 `agent/inbox/claimed` 就发出去了（`src/inject.js:430`），渲染体在 `systemPrompt.context` 里同步读 `queryVectorCache`（`:555`）——本地 embedding 几毫秒，HTTP embedding 一个往返 20–200ms，于是本机看不出问题，走远程 embedding 的用户第一步恒退化为只有 BM25 词法路。上报者（#683，xueyue33）说的正是这条。
  - **不能按建议写在 `agent/pre-step` 里等**。查宿主源码（`@deepseek-ai/dsh-agent-loop` 的 `src/agent.ts:290-324` 的 `preStep()`）：`:294` 先 `inbox.claim()`，`:301` 就 `await systemPrompt.assemble(...)`，`:303` 才 `dispatch.waterfall('agent/pre-step', …)`。**assemble 在 pre-step 之前**，监听器跑到时记忆文本早已渲染进消息，在那里等只能影响下一步。
  - **唯一还能改这块文本的位置是 `system-prompt/assemble`**：`@deepseek-ai/dsh-system-prompt` 的 `src/index.ts:685` 在 context 求值之后、装配结果被拿去渲染之前走异步瀑布，且 `:622` 的 `assemble(context)` 会把带 `agent` 的 `AssembleContext` 传进来（`@deepseek-ai/dsh-agent` 的 `src/dispatch.ts:176`），所以监听器拿得到 session、能重放同一个渲染体。
  - **等到就重算，等不到原样放过**：渲染体提成 `memoryContext` 常量（瀑布与 `systemPrompt.context` 共用一份实现，避免两处漂移）；监听器只在「这次查询的预取还在飞」时才等，`PREFETCH_WAIT_MS = 250` 封顶、计时器经 `sleepUnref` 卸载（不吊住进程）；拿到向量就把装配结果里 `memory` 条目的 `text` 换成重算的那份。没有预取、预取失败、超时三种情况一律 `return next()`——注入防线不能变成新的卡顿点。
  - **重算不会污染注入历史**：同一步本来就会求值两次（assemble + 注入侧刷新），`recordInjection` 对同一 query 是覆盖 `last.ids` 而不是追加，embedding 请求由 `inflightPrefetches` 去重。
  - **`text` 必须保持同步**：`PromptContext.text` 的类型是 `string | ((context: AssembleContext) => string)`，等待只能发生在瀑布里。测试夹具刻意复刻这条约束（先同步求值各 context，再走异步瀑布），任何把等待写进 `text` 的改法都会让用例直接挂掉。
  - **测试**：`test/issue-683-stale-vector-and-fusion.test.js` 前 4 条（等到向量并重算、没有预取不等也不重算、预取失败不重算不抛、超过上限放弃等待）。反向对照：撤掉瀑布注册后第 1 条立刻变红。

- **没有 embedding 的老记忆被判 0 分：词法精确命中反而输给「意思像但只有向量」的行（#683 第 2 条）**。`src/service.js` 的 `scopedSim`（`:2103-2113`）里 `0.5 * (s ?? 0)`——索引建立前入库的行没有向量，`sim.get(m.id)` 是 `undefined`，于是整条词法路白跑。上报者给的修法是 `s ?? 0.5` 中性基线。
  - **账要算清**：两条路各排一份名单，各自的第 1 名都拿到 `1/(60+1)` 的 RRF 分、归一化后各贡献 0.25；余弦只占剩下的一半权重。于是词法命中那行的融合分本来是 0.25，纯向量命中那行是 `0.5×余弦 + 0.25`——余弦只要落在 (0, 0.5) 区间，「词面撞上但没有向量」就被系统性压到下面，而这正是专有名词、issue 编号、函数名这类查询最该命中的一行。
  - **两路都缺的行仍然沉底**：`:2106` 的 `if (s === undefined && rrf === undefined) return -1;` 一字未动，中性基线不会把没有信号的行复活。
  - **测试**：同文件后 2 条（余弦 0.42 时词法命中回到首位；两路都缺的行不会被基线抬到有信号行之前）。反向对照：把 `?? 0.5` 改回 `?? 0` 后第 1 条立刻变红。

- 测试 3440 → **3446**。

## [0.14.0] - 2026-11-12

- **注入的规则池只看得到前 200 条记忆：候选池此前固定 `store.list({ limit: 200 })`，合格行 8400+ 条里 8200 条永远进不了窗（#619）**。这个窗口按 `importance DESC` 取，于是注入位实际上由「谁更重要」决定一个固定的前 200 名，而真正的排序规则（summary 优先档 → preference → importance×quality×heat×scope）只在这 200 条**内部**生效。实测本机库 9067 条活跃记忆里，按注入闸门（`injectType` / 非 narrative / importance ≥ 3）合格的有 8421 条，其中 8210 条永远进不了候选窗；窗口内 200 条的 importance 分布是**全部 5**——也就是说 summary 优先档这条规则，在最需要它的场景里根本没机会触发。
  - **窗口改成只限制回表条数，不再决定谁能参与排序**。`store.listInjectPool()` 取全部活跃行的排序键（12 列：`id / type / source / importance / quality_score / last_accessed_at / created_at / updated_at / agent_scope / workspace_scope / archived / forgotten`），过滤与排序都在 JS 侧做，最后只对入选的 `max(200, poolSize)` 条回表补正文。回表深度与改动前一致（200），所以 backfill（槽位没填满时往下补）的行为不变。
  - **不走 `store.list({ limit: null })`**：list 的投影由 PRAGMA 派生、搬全部列（含 content），9k 行实测 340-400ms；这里 12 列实测 200ms，正文只对 200 条用 `listByIdsForInject` 点查回来（6.8ms）。加起来仍低于改动前那条 `LIMIT 200` 查询的 ~76ms + 后续排序，但账要算清：**这不是变快，是把「看不见的记忆」换成了「多扫一遍排序键」**，换来召回覆盖面。
  - **排序键按 `mirror_state.generation` 缓存**，与词法索引同纪律（水位每次现读、读不到时不写缓存）。但 `heatEnabled && injectHeatEnabled` 同时打开时**绕开缓存**：heat 依赖 `last_accessed_at`，而 `touchLastAccess` 刻意不 bump generation（读不该让镜像变脏），缓存会让 heat 停在上一轮的读数上。
  - **补上末位平局键 `updated_at DESC` 再 `id`**。此前同分组的次序靠 `Array.sort` 的稳定性继承 SQL 行序，等于随数据库返回顺序漂移——实测全库只有 43 种排序键取值、37 个并列组、最大一组 2276 行，改一行 `updated_at` 就能造成上千对交换。现在同分组的次序可复现，轮换窗口不会因为一次无关写入而整批换人。
  - **测试**：`test/inject-pool-full.test.js` 4 条（250 条 importance 5 填充 + 一条 importance 1 的 summary，后者必须排在第一位并进注入——旧实现下它在第 251 位、根本进不了窗；同 generation 内多次注入只取一次排序键；heat 双开关打开时每轮都重取；入选条目带完整 `content`/`tags`，证明走了回表而不是排序键快照）。变异自证四轮各自变红：语料改回 200 行窗口（3 红）、去掉排序键缓存（1 红）、去掉 heat 绕开缓存的判断（1 红）、直接返回排序键快照不回表（2 红）。
  - **如实记一处变异假绿**：删掉 `updated_at` / `id` 两个平局键后 4 条用例全绿。原因是 `updated_at` 由 `save()` 铸造、精度到毫秒，测试里造不出「同分且同 `updated_at`」的两行；靠毫秒碰撞来造这种数据的用例本身就会随机红绿。所以平局键的收益（同分组次序可复现）今天只能靠代码审查守住，不能靠测试——与 #616 的删除补偿是同一种情况，不假装它被覆盖了。

- **词法召回只看得到前 500 条记忆：BM25 语料此前固定 `store.list({ limit: 500 })`，语料超过 500 行时，排在 500 名之后的记忆永远进不了检索（#616）**。500 名按 `importance DESC, updated_at DESC` 排，所以越旧、越不重要的记忆越容易掉出窗口——而它们恰恰是最需要靠检索才想得起来的那批。实测 8 个查询里，500 行窗口的 top10 与全量语料只有 1-4 条重合（`记忆 审查` 2/10、`矛盾 冻结` 1/10、`注入 规则池 截断` 4/10）。这是**静默的召回缺失**：不报错、不变慢、日志里什么都没有，只是「有这条记忆但搜不到」。
  - **不是把 500 改成 null 就完事**。全量重建一份索引实测 340-356ms，而现在 500 行只要 14-23ms；只放开截断，每次写入后的重建会从 ~110ms 涨到 ~680ms，等于用一个可感知的卡顿换召回。所以这次拆成两件事：语料放开到全量，同时把索引改成**增量维护**，重建成本随变化的行数走而不是随语料规模走（实测 upsert 50 行 3.4ms，单行 0.5ms）。本库 9052 行活跃记忆中，最近一小时变化的只有 49 行。
  - **新开口 `store.listBm25Corpus()`，不走 `store.list({ limit: null })`**。后者的投影由 PRAGMA 派生，搬全部列，无界时 9k 行实测 340-400ms；这里只要 `id / title / content / updated_at` 四列，实测 74-108ms，且 `ORDER BY updated_at DESC` 命中 `idx_memories_updated`。**刻意不取 `content_hash`**：把这一列加进查询会让耗时涨到 310ms（覆盖索引失效），比省下的分词还贵——所以判据用 `updated_at`，它同时覆盖「改内容」「归档」「遗忘」三类变更（这三类都会刷新它），只有删除不在行上留痕。
  - **删除靠 id 集合差集收掉**。语料每轮全量取一次（这一步省不掉，只能省分词与建索引），拿本轮存活 id 减去索引里还留着的 id，差集逐个 `remove`。所以「每轮取一次全量」不是浪费，是删除补偿的唯一依据。
  - **索引表示选紧凑数组而不是 Map**。`src/search/bm25.js` 新增 `createCorpusIndex()`：每文档存升序 `Int32Array`（termId）+ `Uint16Array`（频次），查询时与查询词项归并求交；`vocab` 只增不减（删掉的词保留 id、df 归零），槽位数组复用空位。同一 tokenizer、同一 K1=1.5 / B=0.75、同一打分式，实测 80 组 top10 与 `createBM25Index` **逐位相同**，全量 build 418ms / 堆 +38MB（Map 版 +53.8MB）。`createBM25Index` 保留给知识库那边——它的语料本来就不截断，且 docs 带额外 `row` 字段。
  - **索引只留 id，命中后回表**。`bm25Recall` 拿到 `{ id, score }` 后用 `store.listByIdsForInject` 批量补全（60 条 1.12ms）。这一步不可省：融合层把行直接塞进结果集，字段必须完整。回表时取不到、或已经被别的宿主进程归档/遗忘的命中直接丢弃——索引与回表之间是有窗口的。
  - **失效键仍是 `mirror_state.generation`**，逻辑与 #617-O2 一致（水位每次现读、读不到时不写缓存、只缓存索引不缓存查询结果）；只是缓存条目多带一份 `seen: Map<id, updated_at>` 用于增量判断。
  - **测试**：`test/bm25-corpus-index.test.js` 6 条（与批量索引命中与分数逐条一致、重复 upsert 不重复计 df、remove 后分数等于「从没插过它」、更新后新词命中旧词不命中、limit 与归一化、空索引空查询）。`test/bm25-corpus-full.test.js` 4 条（第 621 行记忆仍可召回、同轮多查询只取一次语料、删除后退出、更新后按新内容召回）。`test/bm25-corpus-cache.test.js` 的观测点从「`store.list` 被以 `limit:500` 调用几次」改为「`store.listBm25Corpus` 被调用几次」，8 条断言值一个没动。变异自证三轮各自变红：把语料查询改回 `ORDER BY importance DESC LIMIT 500`（1 红）、把增量判据从「`updated_at` 变过」改成「见过就跳过」（1 红）、删掉删除补偿（未变红——见下）。
  - **如实记一处变异假绿**：删掉 `index.remove` 那一段后「删除后退出词法召回」仍然绿，因为 `bm25Recall` 回表时查不到行会丢弃命中，把索引里的死行挡住了。这是防御性冗余，不是漏测——但它意味着「索引必须干净」这条契约今天只能靠代码审查守住，不能靠测试。删补偿的代价是索引随删除行数膨胀（内存不回收），不是结果错误。
- **后台 LLM 调用一个 session id 都没带，走 OpenCode 路由必然 400（#668）：七个调用点统一补上固定后台会话标识**。插件自己的后台调用（整理、蒸馏、实体抽取、注入门控、图像描述、连通性探测）此前只传 `provider`/`model`/`messages`，`sessionId` 全程缺席。这在多数网关上无声无息，但 OpenCode 适配器是硬要求：pi-ai 的 `dist/providers/opencode-headers.js` 里 `withSessionHeader` 只在 `options.sessionId` 存在时才注入 `x-opencode-session` 头，缺了就直接 400。上报者（#668）说的正是这条。
  - **一处收口，不散点补**：新增 `src/llm-session.js`，`BACKGROUND_SESSION_ID = "dsh-mneme"` 与 `withBackgroundSession(options)` 两个导出。七个点全部经它包一层——`src/dream.js` 与 `src/dream/sleep.js` 各有本地 `streamText`，改单点即覆盖全部 7 个 dream/sleep 相位；另五处是 `src/index.js`、`src/summarize.js`、`src/pre-inject-gate.js`、`src/api.js`、`src/image-describe.js`。
  - **固定标识而不是按 run id 派生**：按 run id 会让网关把每次整理当成一个新会话，限流按会话计数时反而更容易撞墙，排障时也分不清请求来自哪一层。固定成一个，既满足头部要求，也让网关侧能一眼认出「这是插件的后台流量」。
  - **不覆盖宿主已经给的真会话**：`options.sessionId` 已存在时原样返回，不覆盖。注入链路上宿主可能带着真实用户会话进来，那时把 id 换成插件标识等于伪造来源。
  - **测试**：`test/llm-session.test.js` 6 条（填 id 且不改入参、已给真 id 时不覆盖、容忍 undefined/null、七个调用点源码各含预期 needle、`src` 全域不得再出现裸 `.stream(options)` 或 `.stream({ ...route,`、常量值就是 `"dsh-mneme"` 且长度 1–64 符合网关约束）。变异自证五轮各自变红：撤掉 `src/dream.js` 接线、把 helper 改成恒等返回、撤掉 `src/image-describe.js` 接线、改成无条件覆盖 sessionId、撤掉 `src/summarize.js` 接线。

- **情感记忆此前只写在库里、模型看不见：单次场合的情绪（occasion 档）补上注入出口，`affectiveInjectEnabled` 默认关**。`sleep` 的 affective 相位从 0.13 就在跑——它扫情绪归因、往 `entity_relations` 写 `affective_context` 边（`emotion` / `attribution` / `sessionCount` / `evidence`），面板的「情感」页也能按「谁·情绪·对象·场合/倾向」聚合展示。但**边不是记忆**：`INJECT_TYPES` 是 memory 类型白名单，边不在里面，所以 occasion 档一百条也进不了模型视野。跨够 `sleepAffectiveTraitMinSessions`（默认 3）个独立会话升上来的 trait 会铸成 `type: "pattern"`，那是真进注入的——可模型读到的是一条普通 pattern，不知道它是情绪归因。于是最典型的「她那天很焦虑」写进了库、面板看得见，问模型的时候它答不出来。
  - **复用 #641 的注释通道，不新开块**：`src/inject.js` 渲染每行时已经会拼 `m.conflictNote`（矛盾对标注），情绪线索挂在同一位置、另起字段 `affectiveNote`，顺序是「正文 → 情绪 → 冲突」——情绪说明背景，矛盾标注是决策指令必须贴最后。这样不新增 `ctx.systemPrompt.context`（那会改变整个注入块的顺序与预算分配），也不动 schema。
  - **挂哪条边、挂不挂由 service 决定**：`src/store.js` 新增 `affectiveRelationsByMemories(memoryIds, perMemory = 1)`，一次 SQL 按候选记忆 id 批量取边（`WHERE relation_type = 'affective_context' AND memory_id IN (…)`，两端 LEFT JOIN entities 取人名与对象名），按 `created_at` 倒序、每条记忆最多一条。`src/service.js` 在 `injectCandidates` 的 superseded 过滤之后、pinnedStats 之前挂注释，**trait 档跳过**（`attribution === "trait"` 或 `promotedToTrait === true`）——它已经以 pattern 身份进来了，再挂一遍等于同一件事说两次。名字为空的边（实体被删）直接跳过，不渲染「unknown 对 unknown」。
  - **注释吃注入块预算，所以限长**：`MAX_BLOCK = maxContent + 600`，一条超长注释会把同批候选挤成降级标题行。`AFFECTIVE_NOTE_MAX = 160` 字，超了整条不挂（不是截断——截一半的情绪说明比没有更误导），`why` 单独截 60 字。
  - **开关是子项，不占新座位**：`affectiveInjectEnabled` 默认 false，父开关是 `sleepAffectiveEnabled`（后端 `INJECT_CHILD_FLAGS`，面板 `FEATURE_CHILDREN`，两表同源由 `test/inject-parent-gate.test.js` 锁）。父关时子项一并不挂但持久值保留，父开关缺省（未写过）时只按子项自己判。进 `LIGHT_MODE_OFF`：低资源档本来就连 `sleepAffectiveEnabled` 一起关，情绪边都不会产出，留着这个注入开关没有意义。
  - **测试**：`test/affective-inject.test.js` 8 条（默认关不改注入、开着带全四项事实且单次场合不写次数、trait 档不重复挂、父关一并不挂与父缺省只按子项判、实体被删不挂、超长整条放弃但记忆仍在块里、同一记忆多条边只挂最新一条、配置默认值与轻量档）。变异自证五轮各自变红：删掉 `inject.js` 的拼接、删掉 trait 跳过、把父闸换成裸读子项、把「任一侧名字为空」写成「两侧都空」、删掉长度闸。

- **描述进得了转录、留不进记忆：蒸馏提示词补一句「描述行是事实来源」，让图里写了什么真的落库、真的能被检索到**。上一版的描述档只把 `描述：…` 并进转录，然后把转录交给蒸馏——但蒸馏提示词从没提过「描述」这回事，模型不知道那一行值不值得记。实测最坏的情况是把描述当排版噪音丢掉，蒸馏出来只剩「用户发了张截图」，而那张图里唯一能复原的信息（报错原文、界面上的数字）在落库前就没了，等于描述档白跑一次视觉调用。
  - **只在真有描述时加**：`describeStats.described > 0` 才把这句拼进 system prompt。没有描述却说「描述行是事实来源」，等于让模型去找一行不存在的文本；默认关着、或描述全失败时，提示词与 #611 逐字节一致。
  - **前缀字面量从生成端导入**，不在提示词里手抄一遍 `[图: ` / `描述：`。这两处一旦漂移，症状是「提示词让模型去找『描述：』，而转录里写的是别的」，不报错、不崩、只是安静地不生效——最难查的一类。
  - **不扩大自由度**：这句话只陈述「描述里的内容属于事实来源，与用户原话同等对待」，仍然受既有的立场纪律约束（不记对用户本人的评价）；它让模型可以抄图里的关键文字进 content，而不是把「发了张图」当成记忆的全部。
  - **测试**：`test/image-description.test.js` 再增 3 条（有描述才加且前缀同源、描述失败不加、默认关逐字节不变）。变异自证两轮：把提示恒置空（1 红）、把 `> 0` 放松成 `>= 0` 让失败态也加（2 红）。

- **图像描述档此前整档静默：开了开关、配了模型、一次都没跑成，审计里与「这个窗口没有图」长得一样——现在四种结局都留痕**。`describeImages` 的 `catch {}` 吞掉所有异常，provider/model 留空整档不跑也不报，宿主 `textOnly` 降级同样无声；审计 metadata 里只有一个 `imageCount`（图块数）。于是「我明明开了」和「库里从来没进过图」在运维上无法区分（实测本库 273MB 里含 `[图` 的记忆 6 条，全是关于这个功能本身的说明文字，没有一条来自真实图片）。
  - **计数走出参，不认开关态**：`describeImages(..., options.stats)` 多一个可选出参（口径同 `injectCandidates` 的 `pinnedStats`：不传时行为逐字节等于改前），逐张记 `attempted`、成功记 `described`、空描述与抛异常各记 `failed` 并留首条错误原文（截 120 字）。`src/summarize.js` 加的 `describeAuditPatch(stats)` 是唯一出口，三处写审计的分支（窗口过小 / 解析失败 / 成功）共用，避免抄三遍漂移。
  - **四条结局**：跑成了写 `imageDescribed` + `imageDescribeFailed: 0`（失败数显式给 0，缺键会被读成「没跑」，那正是要避免的模糊）；试了失败写失败数与 `imageDescribeError`；开着没配路由写 `imageDescribeSkipped: "no route"`；模型明确不能看图写 `"model-cannot-see-images"`。**默认关着时一个 `imageDescribe*` 键都不写**，老档位审计行逐字节不变。
  - **测试**：`test/image-description.test.js` 增 5 条（跑成 / 失败带原文 / 没路由 / 看不懂图 / 关闭态不写任何键）。变异自证三轮：去掉成功分支的 patch（4 红）、去掉 no route 的记账（1 红）、去掉 `attempted` 计数（2 红）。

- **图像记忆只到「图变成一句文字」为止：新增图像溯源表，让每条记忆能回指它来自哪张图（`imageMemoryEnabled`，默认关）**。此前图像链路的终点是转录：图块转成 `[图: …]` 占位、描述档再给它补一句 `描述：…`，两者都只是蒸馏的输入。落库的记忆与那张图之间没有任何关联——想知道「这条记忆是从哪张截图里看出来的」，除了翻会话日志没有别的办法；而会话日志会被 DSH 的图像 offload 机制永久改写（超预算的旧图换成占位文本，不再回来），也不保证还在。
  - **不新增 memory type，只加一张溯源表**。`image` 若作为一种记忆类型，要同时改 `src/store.js` 的 `TYPES`、`src/mirror.js` 的 `TYPE_FILE`、`src/share.js` 与 `src/document.js` 的类型表，以及两处把差异量钉死的测试；牵一发动全身，与「溯源」这件事本身无关。做法是 `CREATE TABLE IF NOT EXISTS image_sources`（11 列，主键 `(memory_id, session_id, seq, fallback_key)`），与既有的 `memory_provenance`（记忆 ← 蒸馏窗口）合成完整链路：**记忆 ← 窗口 ← 图**。
  - **粒度是窗口级，不是「这张图贡献了这条记忆」**。蒸馏是模型读完一整段转录后提炼的，没有任何信号能证明「第三张图只贡献了第一条记忆」。按行去猜，会把「这条记忆恰好也提到了图里的词」写成「确有此证」——那是伪造证据，比没有证据更糟。所以只记「这批记忆来自这个窗口，而窗口里有这几张图」，叉积写入，读的时候靠人工判断，不替模型下结论。
  - **只在描述真的跑成时才写**。没有描述时图只是一个占位符，把记忆挂到它上面等于编归因。前置条件五重：有图、有落库的记忆、父子开关都开、本轮至少描述成功一张、`service.saveImageSources` 存在。三条不写库的分支（默认关、描述全失败、父开关关）在测试里各自断言「`image_sources` 一行都没有，且审计里没有 `imageSources` 键」。
  - **只存引用，不存图字节**。`attachment_id` 直接取宿主 `ImageAttachmentRef.attachmentId`（不透明标识，宿主的文档明确承诺它不是文件路径）；降级情况下拿不到 id，就存 `fallback_key`（`name|mediaType|宽x高|序号`）并把 `key_stability` 标成 `unstable`——这种键在同名同尺寸换图时会撞车，标出来是为了让读的人知道「这一行的键不可靠」，而不是假装它和稳定键等价。`attachment_id` 落 NULL，不落空串。
  - **`IMAGE_SOURCE_MAX = 50`**：一张图不是一行——它与本轮每条记忆叉积。50 张图 × 20 条记忆就是 1000 行，而它们要在蒸馏的同一个事务里提交；不设上限，毫秒级的提交会被拖成秒级，还会把长会话的蒸馏变成写放大。超出的图不记，且这个上限只在采集时生效，不改变「没有图」与「图被漏记」在审计上的区别（后者会少行，`imageSources` 计数会低于 `imageCount`）。
  - **两个新导出**：`src/image-describe.js` 的 `attachmentKey` 从私有改为导出（描述缓存与溯源行必须是同一个键，否则同一张图在两边被认成两张），新增 `imageRefOf(block, index)` 返回 `{ attachmentId, fallbackKey, keyStability, mediaType, name, width, height }`。
  - **开关是子项**：`imageMemoryEnabled` 默认 false，父开关 `imageDescribeEnabled`（后端 `INJECT_CHILD_FLAGS` 与面板 `FEATURE_CHILDREN` 同源，`test/inject-parent-gate.test.js` 锁）。进 `LIGHT_MODE_OFF`——轻量档连描述档一起关，没有描述就没有溯源可言。
  - **测试**：`test/image-sources.test.js` 9 条（建表幂等与空库读空、默认关一行不写、父关子项持久值保留、开着写 stable 键且字段对齐、叉积两条记忆各一行而一张图只一行、描述全失败不写、无 attachmentId 降级 unstable 且 `attachment_id` 为 NULL、配置默认值与轻量档、审计键随行数出现）。变异自证七轮：去掉写库整段（7 红）、去掉「描述必须成功」闸（3 红）、`keyStability` 恒 stable（5 红）、审计键恒写（7 红）、store 里跳过 unstable 行（3 红）、降级键掺随机数（5 红）；**第七条（把子开关换成裸读 `config.imageMemoryEnabled`）未变红**——它今天被「描述必须成功」完全覆盖（父关就没有描述），保留是因为两者表达不同契约，代码注释里如实写明它当前不可被单独触发。
  - **不做**：不做按图找图（没有图像向量，也不打算为它引入多模态 embedding 与索引迁移），不做 OCR（描述档已经覆盖「图里写了什么」这个需求，OCR 是另一条成本线）。这两件事在 `docs/DISTILL.md` 里写明是「暂不做」而不是「已做」。

## [0.14.0-beta.3] - 2026-11-12

- **情绪页白屏（beta.1 起的回归，beta.2 仍在）：点开「情感」页整块面板变空白，且此后每次打开都空白**。根因是 `lib/client.js` 的 `AffectivePanel` 里一行 `formatRelativeTime(it.lastSeen)` 漏传第二个参数 `t`——该函数内部要调 `t("memory.time.now")`，缺参就抛 `t is not a function`，而这行跑在 render 里，React 整棵树卸载，日志里什么都不留。引入提交是 #619（`244da66d`），`v0.14.0-beta.1` 与 `v0.14.0-beta.2` 都带它；只有库里存在带 `lastSeen` 的情绪边时才触发，所以不是每个用户都会遇到。修法是补上 `, t`，并加一条静态断言：扫出所有 `formatRelativeTime(` 调用点，逐个做括号配对、数顶层逗号，实参不足 2 个就红。全库只有这一处漏传（`formatDate`/`formatDateShort` 本来只收一个参数，扫描器报的几处是误报）。变异自证：撤掉修复后断言变红并直接指出 `:8168 (argc=1)`。
- **选了「off（人审队列）」却仍不断刷出待审冲突卡片，原因是「矛盾冻结」优先于档位，此前这条互斥关系只在设置项提示语里，下拉旁边看不到**。档位为 `off` 或 `shadow` 且 `conflictFreezeEnabled` 为真时，判成 conflict 的对照旧停车进 `conflict_pending`，档位选哪一档都不会减少；只有 `enforce` 且冻结关闭时才绕过队列，两者同开时冻结让位（`src/dream.js:1535` 的 `ledgerEnforce`，sleep 侧同款降级）。现在在档位下拉下方直接标一行「⚠ 冻结正在覆盖本档位」，判据与后端同源（`enumOverridden`：仅 `conflictLedgerMode`、仅 `off`/`shadow`、且读 `effective` 里的冻结值），文案中英各一条。**不改默认值、不改语义**——只是把已经在发生的事写明白，用户仍要自己关「矛盾冻结」才会停止新增。

## [0.14.0-beta.2] - 2026-11-11

- **模型从此看得见记忆有多旧（时间线索）：注入行与三个检索工具的回执都带日期，`occurred_at` 优先、缺省回落到 `created_at`**：模型此前拿到的记忆只有标题、类型与正文——`created_at` 从头到尾没进过任何一条渲染路径（`src/inject.js` 全文零命中，`memory_get` 连 `updated_at` 都不给，唯一露出的时间戳是 `renderTimePrefix` 的「当前时间」一句，且默认关）。于是「三天前用户说要 A、昨天改口说 B」在模型眼里是两条等重的陈述，先后关系全靠正文里有没有恰好写着日期。
  - **为什么年龄必须看 `created_at`**：`updated_at` 会被巩固刷新——实测本库 `updated_at > created_at` 的 4528 行里，2765 行差值不足 1 分钟（插入时两列写同一个毫秒，正常），真漂移（≥1 天）656 行、中位 30 天、最长 51 天。拿 `updated_at` 当年龄，最长会年轻一个半月。
  - **只给日期不给时分**：注入块预算紧（`MAX_BLOCK = maxContent + 600`），秒级精度在这里没有信息量，`2026-11-11` 足够回答「这是什么时候的」。新增 `src/date-hint.js` 统一切法：只认 `YYYY-MM-DD` 前缀、按 UTC 切、坏值返回空串（不渲染占位符也不抛错）——落库是 ISO UTC，跨机器要确定性，最坏差一天不影响「多旧」的判断。
  - **改动面 3 个文件 4 个位置**：`src/lang.js` 的 `entryLine` / `graphHintLine` 各加一个可选 `date` 参数（不传时输出逐字节不变，三条旧断言一条没动）；`src/inject.js` 在类型括号后、标题前插入日期，**降级标题行是独立渲染点，同步带上**；`src/tools.js` 三处（`memory_search` / `memory_list` / `memory_get`）由新的 `MEMORY_AGE` 同时给出 `created` 与 `updated`。`MEMORY_PROVENANCE` 一个字节没动——它有「未标注行渲染与 A2 前逐字节一致」的契约，往里加字段会让所有行都变。
  - **测试**：`test/date-hint.test.js` 8 条（形状、优先级、不传时逐字节不变、传时位置正确、三工具回执同形、降级行、坏值不渲染）。三条变异各自变红：降级行去日期、`MEMORY_AGE` 里 `created` 置空、`entryLine` 不传 `date`。
- **图像描述档（`imageDescribeEnabled`，默认关）：蒸馏前让一个能看图的模型给每张图写一句描述，把描述并进转录**：图片此前只以 `[图: 文件名 image/png 1543x983]` 占位进蒸馏（#611 补的，`src/attachment-text.js` 明确不调 vision、不读字节、不落原图）。占位能让模型知道「这里有过一张图」，但不知道图里是什么——用户发一张报错截图再问「这个怎么修」，蒸馏出来的记忆只剩「用户发了张图」。库已 273MB，原图档不做是既定口径（`docs/DISTILL.md`），描述档是它的替代。
  - **不碰图字节**：`@deepseek-ai/dsh-llm` 的 adapter 会按 `modelInfo.inputModalities` 决定编不编——含 `image` 就原样把字节发出去，不含就换 `textOnlyImageText` 占位。所以本档只负责「把 image 块放进一次调用」，不读文件、不做 base64、不需要 attachments store。
  - **必须独立 provider 槽，留空 = 整档不跑**：蒸馏路由（`summarizeProvider` 或会话主模型）多半是纯文本模型，拿它看图只会换回一句「本模型不支持图片」的占位，白花钱且看不出错。`imageDescribeProvider` / `imageDescribeModel` 两条留空的语义与其它 provider 键**不同**：不是「跟随当前模型」，是「这一档不跑」。
  - **准入三态，unknown 照发**：`canSeeImages` 返回 `true` / `false` / `unknown`，只有模型**明确声明**不含 image 才跳过；查询能力失败、`inputModalities` 非数组、根本没有 `resolveModelInfo` 全按 `unknown` 处理并照发。理由与宿主一致：对未知能力是不投影，赌它不支持会静默丢掉描述。
  - **300 字、单行、同附件只描述一次**：四张图各写 800 字会把真正要蒸馏的正文挤出 `trimTranscript` 的尾部窗口，所以压到 300 字并折成单行。同一次蒸馏里同一个 `attachmentId` 只描述一次（按 attachmentId 缓存），重复挂载的图不会产生两行「描述：」。
  - **描述失败绝不影响蒸馏**：单块 try/catch 吞异常，失败的图退回占位、带 `描述：` 前缀的行不出现；`finish` 报 `error` / `aborted` 就停手。默认关着时蒸馏输出与 0.14.0-beta.1 逐字节一致。
  - **测试**：`test/image-description.test.js` 14 条（准入三态、只有明确不支持才跳过、能力查询抛错、默认关逐字节不变、路由留空整档不跑、描述进转录且 attachmentId 未被改写、同附件只描述一次、失败退化、300 字截断、换行压平、只替换第一处、imageBlocks 过滤）。变异自证三条，其中「把 `sight !== false` 改成 `sight === true`」第一次跑出假绿——因为用例传 `undefined` 正好落进解构默认值，改成 `null` 才真变红。
- **设置面板三处「有渲染、没登记」（#656）**：`FEATURE_FIRST_SCREEN` 缺整个 `group.dream`（巩固与睡眠那一组的 `sleepModeEnabled` 是与 `group.ext` 同级的总闸，却整组躺在二级折叠里，首屏可点项 11 → 13）；`affective` / `diary` 两个页签无条件注册，总闸关着时能点进去看一页全关的开关（改成由各自总闸决定，`features` 未到手前先不渲染，拉取失败按全关处理）；`conflictLedgerMode` 那个三档下拉是手写的——**渲染里有、常量表里没有，意味着它被误删也不会有任何测试红**，而它确实被误删过（#641）。收进 `FEATURE_ENUMS` + `enumRow` 后由表驱动，并补上 i18n 完整性测试对枚举行标签与每一档取值的扫描（那四组文案此前从没被任何测试碰过）。
- **仓库地志两个子开关各渲染两遍（#658）**：`chorographyAutoRefresh` / `chorographyT1FromPanel` 既在 `FEATURE_CHILDREN` 里（`flagRow` 会展开），又由 `choroSub` 手写了一份——5c41d31 先写手写行，5bad8a6 补父关系时没删旧的。面板上这两个开关各出现两行、点上面那行下面不动，看起来像开关失灵；持久值与后端行为一直是正常的。子项回到 `flagRow` 统一展开，顺带补上父关时的「不生效」标注（值保留仍可预置）。**复现条件是地志总闸开着（默认 false）**，所以只影响开了这个功能的用户。附带改掉一句误导人的注释：`FEATURE_CHILDREN` 是面板渲染关系，`INJECT_CHILD_FLAGS` 只收「父关但子项仍有执行路径」的键，两张表本就不必相等。

## [0.14.0-beta.1] - 2026-11-11

- **冲突裁决改成可查账的账本（#641，beta）：矛盾对先记进 `conflict_ledger` 再按档位处置，`enforce` 档下存储层不再由 LLM 决定谁赢**：此前「两条记忆打架」只有一条路——交给模型判一条留、一条归档（#126 之前的自动裁决），判完只剩结果、没有过程：哪一对判过、按什么理由判的、有没有反复判，库里都看不出来。报告者统计 788 对已裁决里近重复 46%、跨作用域 20%、真矛盾 27%、时序演进 5%，而两侧 `created_at` 差不到 1 天的占 76%——「谁更新谁赢」在这个分布上约等于掷硬币，P(毒胜出) 86.8% 正是这么来的。

  - **新的账本表**：`conflict_ledger` 记 `memory_a / memory_b / tier / status / similarity / reason / first_seen_at / last_seen_at`，四档分诊——T1 近重复（相似度过 `conflictLedgerDupMinSimilarity`，默认 0.9）走取代、T2 跨作用域只记账不处置、T3 时序演进落 `superseded_by` 取代链、T4 真矛盾两条都活。`recordLedgerTriage` 是唯一写入点，同一对重复出现只更新 `last_seen_at`。
  - **三档开关**：`conflictLedgerMode: "off" | "shadow" | "enforce"`，默认 `off`（行为与 0.13.0 完全一致，不产生任何账本写入）。`shadow` 只记账、不做任何处置——先让账本在真实库上跑一段，看分档分布合不合理再决定是否开处置；`enforce` 才真正归档与落链。与 `conflictFreezeEnabled` 同时开启时降级并 warn（保持 freeze 语义 / shadow 只记账），**不抛错**：这两键都是用户配置，撞车时让既有行为继续跑比让启动失败更安全。
  - **enforce 档不经过 LLM**：`src/dream/sleep.js` 的 enforce 分支在三道 skip 之后、LLM 调用之前直接返回处置结果，`src/dream.js` 的 applyList 也过滤掉 `action === "conflict"` 的决策——存储层的胜负由确定性判据（信息量 → `updated_at` → id）决定，模型不再参与。冲突条目的 LLM 裁决、人审队列在 enforce 档下都不再消费冲突候选。
  - **检索侧（T3/T4）**：被取代的行整行不进注入（不是降权，是剔除）；同批出现仍 `open` 的矛盾对按 epistemic 信任级（`observation > inferred > subjective`）排位、平手取新者，两条各自带一句冲突标注（`src/inject.js` 渲染时接在记忆正文后）。取代链一旦成立**不是单向门**：继任者归档或遗忘后，旧行重新可见（`supersededIds()` JOIN 继任者判活）。
  - **回执不再说谎**：`enforce` 档真实归档 + 落链的数量此前不进 `applied`——库里明明改了，`dream_runs.applied` 与回执都记 0（与 #619 同一形状）。现在 sleep 侧返回 `applied: t1Resolved + t3Chained`，dream 侧 finish 用 `applied + ledgerApplied`。
  - **幂等**：`supersedeChain` 加了指向守卫，同一对每轮重跑不再刷 `superseded_at`、不再虚增 `t3Chained`；T1/T3 处置前先确保账本行存在（此前 dream 侧只 `UPDATE` 不插行，命中 0 行时状态推进静默丢失）。
  - **两档暂未接线**：`differentiated` / `zombied` 已进枚举与展示，但暂无写入点，代码与文档都标为预留——不当作已实现宣传。
  - **测试**：`test/conflict-ledger-enforce.test.js` 19 条（分档、幂等重放、继任者退场后旧行复权、回执计数、互斥降级）；变异自证四轮——删幂等守卫、删 JOIN 判活、删 dream 侧账本写入、把失败退化成空列表，各自都能让对应用例变红。

- **autoDream 永久停摆（#634）：阈值基线只随成功轮前进，归档把活跃量压到基线之下后巩固从此静默失联——修法是判定口夹回基线，归掉的量不必重新长回来**：这不是调度器坏了，是阈值语义里藏了一个单向棘轮。基线（上次成功轮结束时的活跃库规模）只在成功轮刷新（`startRun` 的 `result.baseline` 落 `dream_runs`，#89 半边），而触发判据 `overBase = 活跃 ≥ 基线 + 阈值` 的左侧会被归档/删除/合并压下去——活跃量一旦跌破基线，`overBase` 恒为假，**越整理越不可能再巩固**，且不跑的时候一个字的账都不留（`maybeSchedule` 的阈值不满足分支与 #89 的最小间隔口径一致：静默跳过）。报告者实测两次停摆：13 天与 22 小时零轮，末轮基线 1,475 条/299k 字符，归档后活跃 798 条/261k，门槛永不满足；同期 `sleep` 轮正常，面板只能看到「最近巩固：很久以前」。

  - **修法选在判定口（`shouldTrigger`）而不是各写路径**：活跃量跌破基线的轴把基线夹回当前值（每轴独立取 min），阈值从新的低点重新起算。归档路径本就不触发 `notifyWrite`（service 里「状态开关不算内容写入」的既有口径），且收缩的来源不止归档——删除、合并、暂停作用域（`filterPaused`）、外来行占比变化都压 `activeStoreSize` 的读数，逐写路径维护基线碰的面大、漏面也大；调度器判定口是所有收缩来源的必经汇点，一处收敛。夹回后基线 == 活跃量，直到下一轮成功把基线抬高，所以每次「收缩 → 再触发」周期至多夹回一次。
  - **不落库也能跨重启自愈**：夹回只动调度器闭包里的基线。重启后种子若仍是旧峰值（`lastDreamBaseline` 读的还是收缩前的成功轮），第一次判定在 `shouldTrigger` 里同样被夹回——写入本来就要过判定口，夹回不会漏。不新增持久化形状（`dream_runs` 的「每一行都能回放一次巩固」契约不受扰动），下一次成功轮自然把收缩后的规模写成新基线。
  - **夹回可观测**：夹回发生时走新的 `auditBaselineClamp` 回调落一行 `llm_audit_logs`（`status: "skipped"`、`error_message: "baseline-clamp"`、metadata 带 `previous`（旧峰值）与夹回后的活跃量），与 `auditPeakSkip` 同一 fail-safe 口径——`llmAudit.enabled` 关掉不写、写失败只 warn 绝不反噬调度、调度器侧再兜一层 try/catch。status 与 peak-hours 同用 `"skipped"`：审计聚合（`auditSummary`）按状态分组计数，不会把这行算歪；「为什么 X 天没巩固」从此有账可查。
  - **语义边界**：夹回不改变阈值的「增长」语义——收缩后的第一次写入就把基线钉在当前水平，之后仍要净增 `thresholdCount`/`thresholdChars` 才触发，不会因为归档了一大批就立刻开跑一轮；零基线（新库/非法种子）路径不变（活跃量不可能低于 0）。
  - **报告者建议的其余三项不在本修复里夹带**：面板补「当前活跃/门槛」状态行、手动「立即巩固」入口（`runDream` 目前只有调度器一个调用点）、净增长口径重定义——各自需要独立的产品决定（手动入口是新路由，要过 policy 分类与 SECURITY.md 表），留给后续。
  - **测试**：新增 `test/dream-baseline-clamp.test.js` 五条——①活着的调度器亲历收缩（归档 10/12 条后增长阈值量仍触发，修复前此路恒假）；②重启后旧峰值种子在第一次判定被夹回；③夹回记账恰好一次、不收缩不记、同周期内不重复；④两轴独立夹回（只缩字符不缩条数时条数轴基线不动——用例走 `_overwrite` 更新路径制造纯字符收缩，去重命中默认是 `appendContent` 追加，这点在用例注释里钉了）；⑤`index.js` 接线的源码级锁（#291 同款：注入行被删即红）。变异自证：把夹回条件改成恒假 → 五条里四条行为用例全红（接线锁不受影响，符合分工），还原后全绿。全量 3267 tests / 3266 pass / 0 fail / 1 skipped（既有跳过项）；`npm run sync` 后 check-sync 平价通过。
- **注入块轮内快照洪泛（#637）：热记忆不再回放「正在组装的这一轮」，同一轮的注入块文本恒定、快照数降到每轮一份；`injectRotationTurns` 进面板白名单**：报告者晒的现象是「大量重复注入、内容整体一致，一轮里 4 次强制插话」，自己已经把三层原因拆完（数据不脏、`injectRotationTurns` 默认 0、热记忆让注入块在一轮内至少变两次）。宿主对动态 systemPrompt context 的契约是「**文本变了就追加一份 runtime-context 快照，旧份永久留在会话历史**」——所以 mneme 侧能根治的是快照洪泛那一半：让块在一轮内别变。

  - **抖动源是尾部 pending 轮**：`roundsFromEvents` 把「正在组装的这一轮」也配对出来——本轮提问已落事件日志、回答还没来，于是热记忆里渲染一行 `Q: 本轮提问\nA: `（空 A:）。这一行的内容与 prompt 里的真实 user message **逐字重复**，是纯冗余；回答落地后它又抖成正文。修复前一轮内每次组装的块文本都在变（报告实测：4 轮 → 10 份快照、36.7 KB 里 75% 是已出现过的行；记忆段与用户设置段恒定，抖动全来自热记忆）。修法是注入侧 `omitPendingRound: true`（`src/inject.js` 的 `extractRounds`）：一轮内块文本恒定，回答落地时恰好变一次——快照数降到该机制下的理论最小值（每轮一份）。循环中途被新 user message 顶掉的历史 pending（双发消息的已被放弃提问）不属于「正在组装的这一轮」，照旧渲染空 `A:`。
  - **为什么是加参数而不是改默认配对**：`roundsFromEvents` 是直调的纯函数（单元测试直接锁它的形状，含「保留尾部 pending」的既有断言），后台渲染等直调方要的是完整配对——「截断在最后一条 user/message」那个更激进的方案会把后台渲染时的最近一轮也丢掉，且要改三个既有测试的语义。省略尾部 pending 是唯一同时满足「一轮内恒定」「后台渲染零损失」「既有断言全保」的切口。
  - **快照的轮间节奏**：第 N 轮回答落地 → 块从「1..N−1 轮」变成「1..N 轮」（本轮唯一一次变化，宿主追一份快照）；第 N+1 轮开头的组装里第 N+1 问是 pending 被省略 → 块与上一轮收尾逐字节一致 → 不再追快照。会话首轮无已完成轮次 → 热块整块不渲染（原来渲染一行空 `A:`，模型看到「模型自己刚被问的问题」的复读）。
  - **`injectRotationTurns` 进白名单**（报告者自愈时只能写宿主 patch 文件 `cordis.patch.yml`，面板上连键的存在都看不见）：走 `FEATURE_FLAG_INT_RANGES` [0,20]（与 config.js schema 成对），面板挂在 `autoInject` 下的 `rotationSub`（整数行 + 双语提示），计数锁 128 → 129。**默认值维持 0 不动**：跨轮轮换是 #205 的 opt-in 语义，它拿「最优相关的同一批」换「覆盖面」，是质量取舍不是缺陷——默认翻转留给评审拍板。
  - **测试**：`test/hot-memory.test.js` 四条（pending 轮省略 / 闭合恰好变一次且轮间稳定 / 中途被顶掉的历史 pending 照旧 / 与 surface 投影叠加），`test/inject.test.js` 三条（本轮提问不进热块 / 同一轮多次组装逐字节相等——快照洪泛的直接反例锁 / 回答落地是轮内唯一变化且轮界稳定）。变异自证：把 `omitPendingRound` 还原为 `false` → 七条全红；还原全绿。全量 3269 tests / 3268 pass / 0 fail / 1 skipped（既有跳过项）；`npm run sync` 后 check-sync 平价通过。

## [0.13.0] - 2026-11-10

## 🆕 新增

- **错峰时段串写错不再静默：启动日志告警 + 面板红色提示（#622，可观测性）**。`parsePeakSpec` 的失败语义是「整串视为未配置」——排程是省钱手段，绝不因为写错格式把蒸馏/巩固停掉，这个契约不动。但它的代价是配置写错的唯一症状是「功能悄悄没生效」：用户明明写了 `summarizePeakHours` / `dreamPeakHours`，排程却回到全天候，日志、面板、审计里没有任何痕迹（#424 主楼的排查只能靠「高峰期还在巩固」倒推）。#621 的全角归一收掉了等价类写法，但 24:00 越界、点号当冒号这类只能靠可见性。

  - **启动告警（`src/index.js`）**：cfg 装配后对两个时段键各跑一次解析——**非空**且解析为 null 时 `logger.warn` 一条（键名 + 原串 + 正确写法示例）。空串是合法的未配置，不告警（否则每个没配错峰的用户开机都被警告一遍，验收第 2 条）；行为零变化，只 log，不改 cfg。
  - **面板提示（`lib/client.js` + `src/api.js`）**：`GET/PUT /features` 答复新增 `invalidPeakHours`（服务端用同一份 `parsePeakSpec` 算好，面板只渲染——独立 bundle 复制解析器必然漂移，与 config-keys 卡「分类在服务端算好」同一纪律）。两个时段键的输入行下，值非法时出红色提示行（含正确写法）；保存（PUT 同走 `featureSnapshot`）后提示立即跟着换。
  - **单一口径（`src/peak-hours.js`）**：新增 `PEAK_SPEC_KEYS` + `invalidPeakSpecs(cfg)`——告警点与提示点认同一份键表，helper 只转述 `parsePeakSpec` 的话：等价类归一（PR #621，评审中）落地后救得了的写法自然不再告警，两批无需联动。
  - **验证**：`test/peak-hours-observability.test.js` 新增 3 条（helper 只报「非空且解析失败」+ 接线锁：启动告警读装配后的 cfg 且不改写它 + 解析语义原样未动）；`test/api.test.js` 新增 1 条（GET/PUT 的 `invalidPeakHours` 与 helper 同源、合法/空串不报）；`test/client.test.js` 新增面板锁（提示行走服务端字段、反拷贝锁匹配调用形态、i18n 双语键）。全量 3159 用例 / 3158 通过 / 0 失败 / 1 跳过；check-sync 通过。

- **记忆面板的「共 N 条」与分类 chip 改读服务端真分布（#597）**。浏览页被 type 筛过又分了页，页内现数两头都数不出真分布：页头「共 N 条」用 `visible.length`（滚动一次后恒停在 200），分类 chip 从已加载页现数——选中任一类后其它类计数为 0 被整条滤掉，分类栏塌剩两枚、数字从 5 跳到 200。

  - **服务端**：`store.count()` 的 WHERE 构造抽成共用的 `pushCountFilters`，新增 `countByType(opts)`（同一份筛选、**不带 type**，一次 GROUP BY 拿全库分布）；宿主内 `/api/dsh-mneme/list` 与 Bearer `/memories` 两张面同口径补 `typeCounts` 格（按 id 取单条的答复不带——分布无意义，客户端据此降级）。
  - **客户端**：页头 = 服务端 `total`（搜索态的 total 本就是命中数）；chips = `typeCounts` 全库分布、缺类补 0（选中一类后分类栏恒定不塌）；「全部」chip = 分布合计（不再从 5 跳到 200）。老服务端没有 `typeCounts` 时退回页内现数——功能不炸，只是回到旧的「只数已加载页」行为。
  - **验证**：`test/store.test.js` +1（分布合计恒等于 `count(undefined)`、筛选同口径）；`test/api.test.js` / `test/standalone-api.test.js` 各 +1（带 type 请求下分布仍全量、合计 = total）；`test/client.test.js` +1 源码断言（服务端源 + 降级路径同时在）。顺带一提：状态页 `MemoriesStatusCard` 的每类一次请求（N+1）是同一痛点的另一处，可后续切到 `typeCounts`，不在本 PR。

- **仓库地志侧栏入口改旗标门控：`chorographyEnabled` 关着（默认）时侧栏不再常驻那一格（#598）**。此前侧栏座位无条件注册（P11），从没用过地志的用户侧栏永久多一个图标、点进去只有一句「未启用」。

  - **成对规则拆成两半**：`main`（key `"dsh-mneme-wiki"`）**无条件保留**——#562 那堵墙（布局存着 `activePanelId="dsh-mneme-wiki"` 时少注册 main，宿主 selectPanel 直接抛）；侧栏 glyph 的登记挪进座位闸，与 M.O.（v0.9.0）/日记（v0.13）同一形态——读一次 `/features`、fail-closed（读不到就不注册，不猜）、开关改动重启生效。
  - **提示文案跟着说准**：两语言 hint 的「关着时它们全部不存在」现在包括侧栏入口（此前这句与实现不符，正是 #598 的另一半）。
  - **kb 座位刻意不动**：契约 §3.6 选的是「入口常驻 + 空态自解释」（#607 的另一种写法），两种形态并存是 #598 评论区 §四的拍板；独立开关（issue 建议②）是已排期的 D2 形态，不在本 PR。
  - **验证**：`test/client.test.js` 座位闸断言重写（main 无条件 / glyph 在闸内 / fail-closed / panellist 清理扫帚少了 wiki glyph）；panellist 结构测试更新（无条件集合只剩记忆 + kb 两对 glyph，main 仍三份）。

- **引导请求不再被 tab 关闭吞掉：任务态搬到模块级，重开标签页回放结果（#558）**。面板「⋯ → 从目录引导」的请求在飞时关掉整个 better-sidebar 标签页，MemoryExplorer 与引导弹层随标签页体一起卸载——keepMounted 覆盖隐藏与切视图、**不含关闭**（它自己的设计文档写明「记录的寿命只由原生 tab 关闭与会话消失回收」）。请求照样跑完、行照样落库（三元组去重 + _overwrite 刷新，重复执行不写坏数据），但成功/失败提示没地方显示、忙碌态也丢了，重开还能再提交一次。

  - **状态住模块级（`lib/client.js`）**：新增 `bootstrapJob` store（phase: idle/running/done/failed + dir/result/error）与 `useBootstrapJob` 订阅钩子——就是 `overlayListeners`/`setOverlayOpen` 的现成形状。busy/msg/err 全部从 store 派生，弹层只是任务态的视图；prop 钻孔链（弹层 → explorer → overlay 的 `onBusyChange` 三段）整条拆掉，MemoryOverlay 的 Esc/背板/✕ 三条关闭守卫改为直接订阅——**顺带修掉 tab 注册路径守卫为空的老缺口**（那条路径没有 onBusyChange，busy 从来报不上去）。
  - **存活规则一条：「只存活用户没来得及看的那一份」**。卸载发生在 running 时（tab 关闭 / 切视图），结果还没人看过——terminal 化发生在卸载之后，这份留给重开回放；卸载时已是 done/failed（用户见过），explorer 的卸载兜底把它回 idle，保持「重开是干净弹层」的既有行为。人看得见的关闭（取消 / 自动收口 / ⋯ 菜单收起）都显式回 idle 并保留目录（重试同目录是最常见的下一步，输入框从上次的 dir 播种）。
  - **弹层的两处跟随调整**：① terminal 化只写 store——tab 关闭后结果落地时组件已卸载，写 store 才有人接（这正是要修的路径）；② fresh done 的 900ms 阅读窗锁提交钮但**不锁取消**——旧实现靠 busy 连 cancel 一起锁，那时 busy 是本地 state 必然随组件解锁；现在 done 是 store 态、可能被重开回放，取消若也锁死，旧结果会把弹层永久焊住。
  - **同步性顺带变强**：旧链的「同步报 busy」靠回调在渲染提交前追那一拍（#4452539705）；现在 `setBootstrapJob(running)` 一落，三处订阅者同步被唤醒，那一拍不存在了。
  - **验证**：`test/client.test.js` 更新两条旧锁到新形状（⋯ 收起连带回 idle、overlay 从 store 派生 busy）+ 新增 #558 专项锁（模块级 store、弹层为视图、存活规则、fresh-done 与回放的按钮差异、terminal 只写 store）；全量 3155 用例 / 3154 通过 / 0 失败 / 1 跳过；check-sync 通过（client.js 是 lib-only 手写件，无 src 对应物）。

- **选择性遗忘 × 事实更正的根因定案：失效关系在 dream 第一次运行之前不存在（#532，分析文档 + 行粒度警示）**。#532 的现象——更正两个事实、只忘一个、保留的那个答回更正前的旧值——不是某一行写错，而是三段契约的接缝：更正由蒸馏落成**新行**（`(type,title,scope)` 三元组不命中；清理并存的 dream 冲突裁决是阈值门控的，现场 0 次）→ `memory_forget` 是**行粒度**的（接口契约：按 ID 翻 `forgotten` 标志）→ 合流在新值行里的其他事实连带退出可见面，旧值行成了唯一幸存载体。三个确认请求在 `docs/FORGET.md` 逐条给出源码级回答：**Q1** 更正/遗忘的推荐操作顺序（update 原行 / archive 旧行 / 遗忘前先 get 看行里还装着什么）；**Q2** 旧行与新行之间没有任何持久链接——失效关系今天只存在于 document supersede（#230）与 dream 冲突裁决两处，普通蒸馏行在 dream 首跑前无失效关系，历史回溯与当前答案也无法机械区分；**Q3** 配置无遗漏，现象在当前 main 上结构成立。修复方向（蒸馏拆分粒度 / 写侧更正失效关系 / dream 触发前移 / 遗忘回执带同侪提示）的取舍涉及 LLM 判断进哪条路径，按 R2/R3 纪律列表待拍板，本 PR 不擅自实现。

  - **本 PR 落地两件零争议的**：① `memory_forget` 工具描述补行粒度警示（抑制的是一行——合流事实连带退出；请求只针对一个事实时先 `memory_get` 看行、`memory_update` 拆分或在回复里说清连带）——这是 #532 对话 5 模型误用的直接对策，模型无从得知语义粒度与能力粒度的落差，除非描述告诉它；② `docs/FORGET.md`（已挂 README 文档表）含**零 LLM 的最小合成轨迹**（议主要求的最小复现：`test/forget-corrections.test.js` 四步断言，存储层等价物，机制修复落地时第 ⑤ 条翻转——注释写明翻转条件，防止被当成「永远该绿」的现状锁）。
  - **验证**：`test/forget-corrections.test.js` 新增 2 条（合成轨迹 + 描述锁锁语义不锁逐字）；全量 3156 用例 / 3155 通过 / 0 失败 / 1 跳过；check-sync 通过。
- **dream 审计行输入快照瘦身（#557 建议 2，opt-in 默认关）**。`dream_runs.input` 的单行体积随记忆量涨（#557 实测平均 40-79 KB/轮，绝大部分是 content），轮数又随天数涨，两者相乘超线性增长（报告库占 43% 的页；`recall_runs` / `llm_audit_logs` 都有保留期与回收口，这张表只有手动 reclaim 一个口）。新增 `dreamInputSummaryEnabled`（默认 false = 审计行逐字节一致）：开启后 auto 轮的快照只落骨架（id/type/title/importance/updated_at，不含 content）。

  - **判定与回执不受影响**：巩固的 LLM 输入由记忆库现算、`snapshot_hash` 在内存里对含 content 的快照计算，两者都不经过落库副本——prompt 与 receipt 完整性不变；变的只是离线回放（原文不在库里就重算不出 hash，#512「每一行都能回放一次巩固」对瘦身轮降级为骨架级）。
  - **organize 轮结构性豁免**：整理轮的重放载荷走 `organize.js` 自己的 `saveDreamRun`，不经过 dream.js 的快照构造——与 #275 reclaim 清 input 的 `run_type != 'organize'` 谓词同一条边界，apply 重放永远不会被瘦身破坏。
  - **不删行**：拍板 3（裁列同意、删行不同意）不动，`receipt_chain` / `memory_mints` 的 `run_id` 指针不涉及悬空问题；存量库的大行仍走 `dsh-mneme reclaim` 回收（#275）。
  - **验证**：`test/dream.test.js` 新增 2 例（默认关 content 原样落库 / 开启后骨架 + 判定回执不变）；`test/api.test.js` 计数锁 121 → 122 并钉默认值；`docs/CONFIGURATION.md` 补键说明、`docs/STORAGE.md` 补写入期瘦身与拍板边界。
- **容量预警（#275 空间维度）：库体积 / 归档区规模过线时，`/health` 与面板都看得见**。维护者 2026-10-21 对照 `main` 的现状盘点里，这是「还缺什么」第 2 条：保留期（`retentionDays`）给了时间维度，空间维度一直缺着——库在涨、归档区在涨，但没有任何地方会说过线。接手口径点得很直白：「`/health` 已经有镜像健康卡，加一个库体积卡是同一条路径」。

  - **三道阈值，全是观察口（`src/config.js`）**：`capacityWarning.dbSizeWarnMb`（256 MB）、`capacityWarning.archivedRowsWarn`（5000 行）、`capacityWarning.archivedRatioWarn`（0.95）。默认值全部锚定 #275 议题自己的实测，不拍脑袋——55 MB 库 VACUUM 0.8s，256 MB 起代价才值得先看数字（议题「现在便宜、以后贵」）；归档 5,000 是「数千条这个量级」的上沿（议题实测 2,400 时还没坏）；占比健康区就在 0.8~0.9（活跃数百 / 归档数千，议题实测 0.90），预警线刻意放 0.95，不然对着健康库天天报警。**没有 enabled 总开关**：预警没有周期性消费者（`/health` 被读到才算一次），也不自动归档 / 删除任何东西（#275 拍板：真删由人显式确认）——数字恒在，某条检查不要就把阈值设 0（0 = 显式关）。
  - **判级一层、答复一处（`src/service.js` + `src/api.js`）**：`service.getCapacityHealth` 与镜像健康的 fail-safe 同款——读失败显式 `status:"unknown"`，绝不伪装 ok；store 关掉不抛。`GET /api/dsh-mneme/health` 的四个答复分支全带上 `capacity` 块（镜像读失败不该把容量数字一起藏掉，两个半张互相独立）。每条检查回 `value / threshold`，报警要能对上数字；`:memory:` 库的体积检查**缺席**而不是 ok（「量不到」≠「零体积」）；答复只带数字、**不带库文件路径**（storageStats 里有 path，`/health` 是半张对外面）。
  - **面板「库体积」卡（`lib/client.js`）**：进「库内一览」组，大数字是磁盘足迹，行给活跃 / 归档（含占比）/ 可回收空闲页；过线的检查逐条列出并走 `--mneme-warn` 预警色（新增 `.mneme-statrow--warn` / `.mneme-statusnum--warn` 两层，`StatusCard` 加了 `numWarn` 与逐行 `warn` 两个可选参数，不传的卡渲染逐字节不变）。三种拿不到数据的情况（fetch 失败 / 老宿主没这个块 / 后端 unknown）全部 fail-closed 渲染「未知」。增速刻意不算：归档净增速率是 recall-stats `archive` 块的第五指标，同一个数字长两处就会分叉。
  - **键的三件套成对登记**：`settings.js` 白名单（两个 int 走 `FEATURE_FLAG_INT_RANGES`、占比浮点走 `FEATURE_FLAG_NUMBER_RANGES`）+ `api.js` 的 `NESTED_FLAG_PATHS` 三个点号键 + 计数锁 121 → 124。阈值改动是启动快照（与 `panel_mode` 同节奏），面板显示「待重启」。
  - **文档与验证**：`docs/CONFIGURATION.md` 新增「容量预警」一节、`docs/STORAGE.md` 补「容量预警（#275 空间维度）」节（含三道阈值的过线含义与读法边界）、README 键表补 `capacityWarning` 行（docs-config-keys 的全键闸与键名断言都要过）。`test/capacity-warning.test.js` 新增 9 条（行数口径、schema 边界、三道检查各自的过线与关闭、fail-safe、`/health` 挂载与不泄露路径、没接线时显式 null）；`test/client.test.js` 新增面板卡形状锁（fail-closed 表达式、warn class、i18n 双语键各出现两次）；`test/api.test.js` 往返测试补三个点号键。全量 3164 用例 / 3163 通过 / 0 失败 / 1 跳过；check-sync 通过。
- **目录归属文档（#278 第 3 子项）**：新增 [docs/DIRECTORIES.md](docs/DIRECTORIES.md)，把散在注释里的「哪个目录是什么」收成一处总账。开篇钉死三个相似名：`~/.dsh/memory` 是记忆库（SQLite 正本 + 镜像 md + 候选 / 提议 / 观察 / 日记 / 文档目录），`~/.dsh/mneme` 是模型与运行时缓存（**不是记忆库**，可整目录删掉重来），`~/.dsh-mneme` 是 CLI 连接配置——把模型缓存当成记忆库是这个项目真实踩过的坑。每个落点标了拥有者（人改 / 机器写 / 外部只读）与出处文件，另附「删了会怎样」速查、七张路径配置键的展开规则差异（`memoryDir` 一族做 `~` 展开、模型 / 运行时一族不做）、与已知坑（`documents.md` ≠ `documents/`、镜像手改窗口、两个 CLI 的默认落点各站一边）。README 中英文档表与 AGENTS.md 模块地图同步加了索引行。#278 的另两个子项（`~/.dsh` 迁出、统一导出）是大活，按 issue 建议拆批另行落地。
- **情绪终于有地方可放，而且「这一次很焦虑」不会被记成「你是个焦虑的人」**。此前库里根本没有情绪这一维：`memories` 的 34 列没有一个 affect 字段，`entity_relations` 的 `relation_type` 只认识 `uses` / `depends_on` / `part_of` / `related_to`。于是「答辩前一晚很焦虑」和「他这个人遇事就焦虑」在存储上长得一模一样——两条普通记忆，一句自由文本。对用户是越用越像刻板印象，对研究线是主指标没有载体。

  - **关系类型的写入权收紧到一处（`src/entities/extractor.js`）**：`affective_context` **没有**加进 `VALID_RELATIONS`，唯一的写入者是 sleep 的情感相位。理由不是保守：实体抽取发生在写入当下，手里没有会话边界，判不了「这一次」和「反复出现」——让它也能写，等于给 `entity_relations` 开第二个只带 `{model}` 的入口，同一张表两种 schema（相位写的边有 `emotion` / `attribution` / `sessionCount`，抽取器写的没有）。prompt 里加了一句明确的禁令，别让模型去猜为什么抽不出来。DB 侧本来就不用动：`relation_type` 只是 `TEXT NOT NULL`、无 CHECK（`supersedes` 早就是这么写进去的）。
  - **顺手拆掉一个会毁掉整件事的静默降级**：`sanitizeRelationType` 原来对白名单外的类型一律 `return "related_to"`。这意味着模型抽出的情感边会被**悄悄改写成一次普通关联**——写入成功、不报错、图上没有情感轴，日志里也看不出异常。现在改为返回 `null`、丢弃该条边，并把原始类型名放进 `rejectedRelationTypes` 一起返回、同时 `logger.warn` 点名。这里与 `sanitizeType`（未知实体类型回落 `concept`）刻意不同：实体类型猜错只是分类粗糙，关系类型猜错是往图里加一条错误事实，而这条事实正是要测的东西。`sanitizeExtractedData` 因此多收一个可选 `logger`。
  - **新相位 `phaseAffective`（`src/dream/sleep.js`）**，排在 relations 之后、独立 try/catch：先让孤立实体的结构边补完，两相写的 relation_type 不同，不抢同一批对。为什么不接现成的 `relation_completion`：那一相只扫**孤立实体**（`getRelations(e.id).length === 0`），而且 `inferRelationType` 末行硬编码 `return "related_to"` 兜底，两者都不适合承载一条带归因的语义边。
  - **护栏写在代码里，不写在 prompt 里**。模型可以「声称」这是 trait，但声称不算；代码拿 `service.provenanceFor` 逐条查 evidence 落在几个**互相独立**的会话里，不足 `sleepAffectiveTraitMinSessions`（默认 3）就**降级成 occasion 而不是丢弃**，并把降级痕迹写进 `metadata.downgradedFrom` 与返回值 `downgraded` 计数——被降级的那个数正是探针要抓的误归因，丢了就没得测。够格的 trait 才走 `validateDecisions` + `applyDecisions` 铸 pattern，与 `pattern_discovery` 共用 create 预算。
  - **四种「消失」都记账**：实体名对不上或指向同一实体（`unknown entity`）、evidence 不在本轮扫描池（`no real evidence`）、没给情绪词（`no emotion`）、超过 `sleepAffectiveMaxRelationsPerRun`（`relation cap`）——全部进 `dropped` 带理由，不静默过滤。同场合的边不再丢：命中即把证据并集写回既有边，计入 `merged` 与 `mergedList`。
  - **配置三个键**：`sleepAffectiveEnabled`（默认 false，关着时整相跳过：不调模型、不写关系）、`sleepAffectiveTraitMinSessions`（2–10，默认 3）、`sleepAffectiveMaxRelationsPerRun`（0–50，默认 10）。阈值下限刻意取 2 而不是 1：N=1 就是单次场合，正是这套东西要拒绝的那个情形，允许配 1 等于留了个后门。前两个进 `FEATURE_FLAG_*` 白名单，`sleepAffectiveEnabled` 同时进 `LIGHT_MODE_OFF`（要调模型且依赖实体抽取，与低资源档双重互斥）。
  - **踩到的坑**：① `parseJsonArray` 解析失败返回 `undefined` 而不是 `[]`，`if (items.length === 0)` 直接抛 `Cannot read properties of undefined`——改成 `?? []`；② `test/dream-fence.test.js` 那条锁要求每个 `role: "user"` 行**同一行**里出现 `text: fenceListBody(`，我先前把 body 提成变量 `promptBody` 就假红了，改回内联；③ 同一次改动把 `test/dream-maxtokens-fallback.test.js` 的接线锁从「sleep 两条」变成三条（新增第三处 `withMaxTokensFallback`），`test/api.test.js` 的 effective 键数 121 → 124——这两处是**期望值过时**，不是代码错，改的是锁不是行为。
  - **验证**：`test/entities.test.js` 42/42（新增 3 条：`affective_context` 被拒且 warn 点名、未知类型被拒而非降级、类型不是字符串也拒），`test/sleep.test.js` 52/52（新增 13 条：默认关、单会话降级、三会话铸 trait、坏候选进 dropped、绝不产生 `related_to` 边、重放不重复写边、重排 evidence 不重复写边、同记忆两种情绪各写一条、receipt 记到写入数、中断报 aborted、trait 落地计数如实）；全量 `node --test test/*.test.js` 3170 用例 / 3169 通过 / 0 失败 / 1 跳过；`check-sync` 118 一致。**变异自证五条**：把 `sanitizeRelationType` 改回静默降级 → entities 2 红；把 `downgraded` 硬写成 `false` → sleep 1 红；把落库的 `relation_type` 改成 `related_to` → sleep 2 红；把判重键退回只看 `evidence[0]` → sleep 2 红（重排 + 双情绪）；把情绪从判重键里去掉 → sleep 1 红（双情绪）。五条都验完还原。第三轮又补两条：把「按会话集判同场合」改回「按证据交集」→ sleep 1 红（同会话两条记忆被拆成两条边）；把合并时的 metadata 回写去掉 → sleep 2 红（同会话合并 + 后续场合扩充）。

  - **审计后补的四处（Ephor 第一轮）**：① receipt 只累加 `applied`，写边不算决策 ⇒ 一轮写了一堆边、审计行却是 `:0`，读成「跑了但什么都没做」；现在相位单独报 `edgeWrites`，`totalApplied` 一并累加，但两个数仍分开，不混淆含义。② `entity_relations` 没有 UNIQUE，同批段重放会叠出完全相同的边，把 `sessionCount` 抬高、主指标失真；写前先查这条边是否已存在，重复的进 `dropped: duplicate edge`。③ 中断时相位报 `noop`（「看过了、没什么」），实际是断在任意下标、没扫完；现在只要 `signal.aborted` 就报 `aborted`，即使一条没写。④ `validateDecisions` 拒绝 trait 决策时 `if (ok)` 没有 else、照旧返回 `noop`，把「被拒」伪装成「没得铸」；现在报 `failed`。另外把 trait 的标题与正文从硬编码中文挪进 `STR.affectiveTrait`（en prompt 要求 why 用英文，标题却是中文会中英混排），`.replace("N", …)` 改 `replaceAll`（两处占位符原来只换第一处，第二处会把字面量 `N` 发给模型），面板 `FEATURE_GROUPS` 补上 `sleepAffectiveEnabled` 与中英文案，`src/settings.js` 一处 `};//` 挤行拆开。
  - **审计第二轮：判重键从 `evidence[0]` 换成 `(person, target, emotion)` + evidence 交集**（Ephor 实测出两个真缺口，一个假警报）。① 只比 `evidence[0]` 时，模型把 `[m1,m2]` 写成 `[m2,m1]` 就会再插一条——LLM 给 evidence 的顺序本来就不稳定，`parseJsonArray` 也不排序，而重复边会把 `sessionCount` 抬得比真实场合数高，正是这个守卫要防的事。② 同一个键还会把「答辩前又焦虑又期待」里的第二种情绪当成 `duplicate edge` 丢掉，`dropped` 里写的理由读起来像「本来就重复」，实际是丢了一条真信息，与本相位「降级不丢弃」的承诺直接冲突。现在情绪进键：换序同情绪算重复，同一条记忆的不同情绪各算一条。他报的假警报（from/to 写反）确认无问题——`getRelations` 是无向的，写反仍只有 1 条。**仍然只在相位侧挡，不给 store 层加 UNIQUE**：库里 1924 组同一三元组来自不同 `memory_id`，那是合法形态（多条记忆支持同一关系），加唯一索引会误伤。真正零幂等的是抽取器那条路（`src/entities/extractor.js` 直写 `store.saveRelation`，live 库同 `(三元组, memory_id)` 重复 53 组、多出 74 条边），它单开 issue，不并进 #619。
  - **审计第三轮：判重从「按证据交集丢弃」改成「按会话合并」**（Ephor 在 `64a17a0` 上又实测出两个边角，都属「同会话」这一类）。① 同一会话的两条记忆各说一句「他很焦虑」，证据天然不相交，按交集判会各写一条——边数虚高，而真正要数的「几个独立场合」并没增加。② 边一旦落库证据就停在第一次：第一轮 1 条证据写边，第二轮攒到 2 条（含新会话）被判重复丢掉，库里那条边的 `sessionCount` 仍是 1，将来拿它算归因覆盖率会一直读到 1。两条同一个根因：键选的是「证据有交集」，不等于「同一场合」。现在键落在会话层——同一 `(person, target, emotion)` 且两边**会话集**有交集即同一场合；命中时把 evidence 并集与按并集重算的 `sessionCount` 写回既有边（新增 `store.updateRelationMetadata`，只改 metadata，不动 weight/source/created_at），计入返回值新字段 `merged`，而不是丢弃。合并放在 relation cap 之前——合并既有边不新增行，不该占名额。
  - **审计第四轮：合并也要进 receipt，明细字段每条路径都得在**（Ephor 实测出只做合并的一轮 `merged=1, edgeWrites=0`，receipt 读成 `:0`）。这是第一轮那个谎换了个形状：实际写的是「扩充一条已有边」，审计行却读成「跑了，什么都没做」。修法上做了个取舍——**不新增 receipt 段，把 `merged` 也累加进 `totalApplied`**。理由：`buildReceipt`/`parseReceipt` 是八段契约，`organize.js` 与四个测试文件共用它，加第九段会连带动到 `parseReceipt` 的 `parts.length !== 8` 判断；而 receipt 只该回答「这一轮到底改动过库没有」，三个计数（`applied` / `edgeWrites` / `merged`）的区分留在 `phases` JSON 里，那才是读明细的地方。另外 `aborted` 与 `failed` 两条返回路径原来只带 `merged` 计数、没有 `mergedList`，消费方读明细会静默拿到 `undefined` 而不报错——现在三条路径字段对齐。
  - **审计第五轮：trait 的标题吞掉了另一条结论，`occasion` 边升格后还在装「一次性」**（Ephor 实测，第一条是这几轮里最严重的一处）。① 同一个人、同一个情绪、两个不同对象（答辩 / 面试）各给三个独立会话报 trait，`traits = 2`、`applied = 2`、`failures` 空，而库里只有**一条** pattern——因为标题是 `稳定倾向：${person} 在多次独立场合 ${emotion}`、不含 `target`，而 `applyCreate` 走 `service.saveWithDedupe`、按 `(type, title)` 找同题行，第二条被判为重复后静默跳过。前几轮的问题要么是计数不准、要么是多了一条边；这条是**把一条真实结论吞掉，而返回值说它已经写入**，正好落在本相位「降级不丢弃」的反面。修法按 Ephor 建议的第一条：`target` 进标题（`稳定倾向：桉桉 对答辩在多次独立场合焦虑`），去重键自然分开，标题本身也不再需要读者去正文里找「对象是哪个」。② 先落一条 `occasion` 边、后来同类情绪证据够了判成 `trait` 时，边留在库里且 `sessionCount` 停在 1，与 pattern 各说一套。这里不改写边的场次数——边表示「这次场合观察到过」，升格后这句话仍然为真；改为给它写 `promotedToTrait: true` 与 `traitSessionCount`。不标的话两份记录互相打脸且不会自愈：边不参与 trait 判定，trait 只看当轮 evidence。
  - **验证（第五轮后）**：`test/sleep.test.js` 55/55（新增 2 条：两个对象各铸一条 pattern、`occasion` 边升格后被标记），全量 `node --test test/*.test.js` 3173 用例 / 3172 通过 / 0 失败 / 1 跳过，`check-sync` 118 一致。变异自证两条：标题改回不含 target → sleep 2 红（新那条 + 原有的单 trait 用例断言标题含对象）；跳过 `promotedToTrait` 标记 → sleep 1 红。
  - **审计第六轮：pattern 正文被一轮轮追加（`applied` 虚报只是表象）**（Ephor 在 `746383d` 上重放同一 payload 三轮实测：正文 161 → 355 → 549 字，`content_history` 0 → 1 → 2）。没铸新行，是把同一段结论一遍遍 `appendContent` 粘到旧 pattern 后面，还带一串重复的 `[证据: …]` 尾巴——而 pattern 正是注入面消费的东西。根因：`saveWithDedupe` 命中同题活跃行时返回 `{ action: "merged", memory: existing }`，`applyCreate` 只看 `created?.memory` 有没有、不看它是新铸还是并入，于是 `applied` 记 1、`applyDecisions` 的 `skipped` 分支永不触发。这条**不是 #619 引入**（`applyCreate` 对 merged 的处理是既有代码，live 库 121 条活跃 pattern 里 0 条被追加过），但 #619 的模板化标题让「同一 (人, 对象, 情绪)」天然同题，把它变成可稳定复现。两处都补：① **pattern 走 `_overwrite` 原地刷新**（`applyCreate` 里 `const overwrite = type === "pattern"`，把 `_overwrite: true` 传给 `saveWithDedupe`；`_overwrite` 是既有逃生口，`src/bootstrap.js`、`src/dream.js` 的 narrative 与 dream summary 都在用）。只对 pattern 放开——其他类型被 create 撞上同题行时仍按合并语义走，整段覆盖既有行比追加更危险。② **`applied` 不再把并入算成新铸**：`applyCreate` 判 `created?.action !== "created"` 即 `applied: 0, merged: 1`，committed 的 action 记 `create_merged`；`applyDecisions` 汇总 `merged`；`phasePatterns` 与 `phaseAffective` 在 `applied === 0 && merged > 0` 时报 `refreshed` 而不是 `ok`/`noop`，`deriveStatus` 把 `refreshed` 算作「有产出」。三个状态各有含义：`ok` 真铸了、`refreshed` 改动了库但没铸新条目、`noop` 什么都没发生。
  - **验证（第六轮后）**：`test/sleep.test.js` 57/57（新增 2 条：重放三轮正文长度与证据尾巴不变、只刷新的一轮报 `refreshed`），全量 `node --test test/*.test.js` 3175 用例 / 3174 通过 / 0 失败 / 1 跳过，`check-sync` 118 一致。变异自证新增三条：`overwrite` 硬写 `false` → sleep 1 红；`refreshed` 硬写 `false` → sleep 1 红；`refreshed` 从 status 三元里摘掉 → sleep 1 红。累计变异自证约十四条，全部验完还原。
  - **审计第七轮：`refreshed` 拆出来之后三处没跟上，三份记录各说一套**（Ephor 在 `2cdcc25` 上实测，根因是同一个：「没有铸新条目」这个判定被用在了两个不同的地方，一个该用、一个不该用）。① **receipt 与 status 打架**：第二轮 `phase.status=refreshed`、`refreshedTraits=1`，整轮 `run.status=ok`，而 receipt 第 7 段还是 **0**——`totalApplied` 只累加 `applied + edgeWrites + merged`，`refreshedTraits` 不在表里；更麻烦的是 affective 相位的 `merged` 指的是**边**合并数（`merges.length`），同名不同义。漏掉它，就是「相位说改了、整轮说没改」，正是上一轮刚修掉的那个形态又回来了。修法：把 `refreshedTraits` 计进 `totalApplied`；`merged` 一词三义（pattern 刷新数 / 边合并数 / `applyDecisions` 的 create_merged 数）的区分留在 `phases` JSON，receipt 仍是单一的写入计数（八段契约不动）。② **`create_merged` 没进 `buildOutcome`**：`buildOutcome([{action:"create_merged",id:"…"}]).byId` 返回 `{}`,一个只刷新不铸造的轮在审计行里看不出任何目标被处置过——#126 review 在 supersede 上踩过同一个坑，注释就写在那函数里。补上两个 disposition：`create → created`、`create_merged → created-refreshed`（刷新不能冒充新生）。注意这里是**审计面读的结果**，与 `buildRecordReceipts` 产不产行是两件事，新行没有「改动前后的账」可记，故那边仍不产行。③ **`saveMemoryMint` 在刷新路径上仍记账**：同一个 pattern 跑两轮，`memory_mints` 从 1 行变 2 行、`run_id` 各不相同，面板上（`mintsFor` 由 `src/provenance-http.js` 读）显示同一条记忆「出生过两次」。本表语义是「这条记忆出生自哪一轮」，一次刷新不该算再一次出生；既有 `merge`/`update` 路径刻意不记 mint（「再造一份就是第二套账」），只是 `create_merged` 这条新路没被那条规矩覆盖。修法：`applyCreate` 里 `refreshed === true` 时不写 mint。live 库当时 `memory_mints` 48 行、同一 memory 多轮铸造 0 条，尚未显形，属修在显形之前。
  - **验证（第七轮后）**：`node --test test/*.test.js` 3177 用例 / 3176 通过 / 0 失败 / 1 跳过，`check-sync` 118 一致。新增 3 条用例全部驱动生产函数：`sleep: a refresh-only trait run reports refreshed…` 里直接 `parseReceipt(second.receipt)` 断言第 7 段为 1、并断言 `mintsFor(pattern.id).length === 1`；`issue#619r: buildOutcome names the create dispositions…` 直接调 `buildOutcome`；`issue#619r: a refreshed pattern does not record a second birth` 两轮 `applyDecisions` 后查 `mintsFor`。变异自证三条，逐条回改均已实测变红：摘掉 `refreshedTraits` 的累加 → sleep 1 红；跳过 create/create_merged 分支 → sleep-action-set 1 红；去掉 `!refreshed` 守卫 → mint-source 1 红 + sleep 1 红。验完三份文件已还原，全量复跑仍 0 失败。
- **T1 不再按一种安装布局写死路径：DSH NEXT 上能跑起来了，起不来时也说得出原因**（issue #578）。报告者在 DSH NEXT 2.0.22-next 上跑 `--t1 --apply`，0.7 秒返回 `{"failed":[{"slug":"packages-host","reason":"headless 退出码 1：(无输出)"}]}`——两个独立的定位缺陷叠在一起，而失败信息一个字都没说。

  - **cli.js 位置改成按优先级探测（`src/wiki/t1.js` 的 `resolveCliJs`）**：旧实现硬编码 `<exe>/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js`，而 DSH NEXT 的 asar 顶层没有 `dsh/` 这层，可用 CLI 是 `app.asar/lib/desktop-cli.js`。现在候选顺序是 `DSH_CLI_JS` 环境变量 → 新布局 `lib/desktop-cli.js` → 旧布局 `dsh/node_modules/...` → `node_modules/...`，逐个 `existsSync` 试。**新布局排前面**：老机器升级后可能两种目录并存，让旧路径赢等于「升级了但还按旧位置找」。
  - **顺带纠正一条写进 CHANGELOG 的错误断言**（旧版本 M2 那条）：原文说「cli.js 在 app.asar 内部，**不能 existsSync 校验**（CLI 是普通 node，没有 asar 支持）」。前半句对的是**CLI 子进程**，而探测发生在**插件进程**里——Electron 主进程与 `ELECTRON_RUN_AS_NODE` 子进程都给 fs 打了 asar 补丁。本机实测：`existsSync` / `statSync` / `readFileSync` 对 asar 内路径全部正常工作（`readFileSync(app.asar)` 整个包才会 ENOENT，那是虚拟目录不是文件）。所以探测是可靠的，**探测不到时（裸 node 等）退回旧布局老路径并标 `verified:false`**，失败信息里如实说「这次没探测」。
  - **exe 定位放宽（`locateDshExe`）**：旧实现只认 `basename === "deepseek harness.exe"` 或 `%ProgramFiles%\DeepSeek Harness\DeepSeek Harness.exe`，DSH NEXT 的 exe 叫 `DSH NEXT.exe` 且常装在别处，两个条件同时不满足 → 直接 environment 失败。现在按名字白名单（`deepseek harness.exe` / `dsh next.exe` / `dsh.exe`）+ `[ProgramFiles, ProgramFiles(x86)] × ["DeepSeek Harness", "DSH NEXT"]` 逐个试。**刻意不认「同目录任意 exe」**：装了两套宿主时那会挑中错的那个。
  - **「(无输出)」的根因是 stderr 被扔掉（`consumeHeadlessStream`）**：原来 `proc.stderr.on("data", () => {})` 一行注释「诊断进 stderr，不影响结果」就完了——而 headless 起不来时真正的原因（缺 credential、NO_ADAPTER、模块解析失败、CLI 路径不存在）全在 stderr，stdout 一个字都没有。现在收 stderr 尾巴（4 KiB，够一条栈顶报错、不至于把几万行 usage 端上来），失败时优先用它拼 reason；环境级判据也同时看 stdout + stderr。**只做诊断、不参与成败判定**：stderr 有输出不代表失败。
  - **找不到 CLI 时把试过的路径全列出来**：只报「找不到」的话，用户连自己装的是哪种布局都不知道（报告者只能靠读源码猜）。reason 里带完整候选清单，并指明 `DSH_CLI_JS` 这个人工出口；新增 CLI 旗标 `--dsh-cli <路径>`（走环境变量接线，不再造一条平行的传参链）。
  - **`--dsh-exe` 不再污染进程环境**：原来写进 `process.env.DSH_EXE` 就不还了，同一进程里后续每次定位都继承旧值（面板切仓库还是那个 exe），属于会记很久的脏状态。改成 `try/finally` 还原。
  - **可测性**：三种定位（exe / cli.js / spawn）全部做成可注入参数（`makeHeadlessRunner({ spawn, locateExe, resolveCli })`）——布局差异只有真机上看得见，**不能测的东西迟早会错**，这条 issue 就是证明。
  - **验证**：`test/wiki-t1.test.js` 新增 7 例（此前 235 行全是 stub runner，定位层零覆盖）：新布局压过旧布局、只有旧布局仍认、`DSH_CLI_JS` 压过一切、全不中时 `verified:false` 且候选清单完整、`locateDshExe` 认 `DSH NEXT.exe` 与标准安装位且不瞎猜、stderr 尾巴进 reason（不再 `(无输出)`）、`--dsh-exe` 轮后 env 还原；`test/wiki-t0.test.js` 的 CLI 解析用例补 `--dsh-cli`。全量 3183 用例 / 3182 通过 / 0 失败 / 1 跳过。
  - **仍未验证的边界**：本机装的是旧布局，**新布局分支只有假目录树覆盖、没在真 DSH NEXT 上跑过**——报告者的实测（换 `lib/desktop-cli.js` 后 T1 立刻正常，packages-host 72 秒 / 18 条 claims）是这条分支唯一的外部证据。

- **自动刷新不再静默丢掉语义段：有富化页就整轮拒绝，宁可没刷也不能白刷**。`chorographyAutoRefresh` 开着的时候，打开一个仓库看到「代码有变」会顺手跑一次 T0 重建骨架——而 T0 apply 的既定语义是「保留 CHORO:HUMAN 块、整页重写、清空 claims」（`src/wiki/t0.js:215-251`）。也就是说：用户只是点开一页想看看，那些花了几十秒模型时间富化出来的架构/约定/技术栈段落连同 claims 锚点一起没了，而且没有任何一处拦一下。T0 自己其实一直有清点（`collectT1Loss`），只是那份清点只写进回执 warnings，没人拿它做决定。

  - **为什么整轮拒绝而不是跳过那几页（`src/wiki/t0.js`）**：`store.replaceChoroGraph` 是单事务的整仓替换。只保留几页的话，会留下「页面上有 T1 正文、库里 claims 已被清空」这种半截状态——比干脆不写更糟，因为面板从此对这几页显示「有结论但零条证据」，也就是 `inconsistent`，用户完全不知道怎么修。签名加 `guardT1Loss = false`，命中时抛 `ChoroRefusal("would-drop-t1")`，消息里带页数与前三页名，并指明「确实要重建骨架请在面板里手动点『重建骨架』」——**把决定权交回用户，但这次是显式的一次点击**。
  - **守卫只挂自动刷新那条路（`src/api.js` 的 `autoRefreshOne`）**：手动重建与 CLI 一字未改。理由很直白：用户点「重建骨架」的时候，回执里如实列出丢了什么，那是他要的；而「点开一页」从来不等于「我同意重建」。所以 `src/index.js` 的 `runT0Apply` 把 `guardT1Loss` 原样透传，只有自动刷新调用处传 `true`。**这个参数漏传就等于守卫不存在**——实现时踩过一次，测试里也钉了。
  - **判据看库账不看磁盘（`src/wiki/queries.js` 的 `enrichedPageCount`）**：`SELECT COUNT(*) … WHERE m.repo_id = ? AND p.status = 'enriched'`。不逐页 `readFileSync` 找 T1 段标记：几百页的仓库每次打开都扫一遍磁盘是不必要的 IO，而 `status='enriched'` 本来就是 `markChoroPageEnriched` 写下的账。`repoFromRow` 把结果透出成 `enrichedPages`。
  - **「我们主动没做」和「试了但失败」必须分开（`src/api.js`）**：新增 `autoRefreshSkipped` / `autoRefreshSkipNote` 两个字段，与既有的 `autoRefreshError` 各走各的。混在一起的话，面板就没法给出正确的语气——前者是正常状态（而且刷新条件还成立着），后者是异常。`catch` 里 `err?.code === "would-drop-t1"` 也归到 skipped，并且**不打 warn 日志**：这是设计好的拒绝，不是故障。
  - **面板用常驻提示条而不是 toast（`lib/client.js`）**：`autoRefreshSkipped === "t1-loss"` 时按 `data.repo.enrichedPages` 走 `wiki.autoRefresh.skipped`（含 `{n}`）拼一句人话，渲染成 `.mneme-wikidriftbar--warn`。**不用 toast 的原因**：「为什么这次没自动刷新」是一个仍然成立的状态，两秒后消失的提示等于没说；切仓库或手动重建成功后清空。文案在客户端拼而不是直接用服务端那句，是因为服务端只出中文，英文界面用不了。
  - **验证**：`test/wiki-t0.test.js` 新增用例断言 `err.code === "would-drop-t1"`、页面逐字节未动、claims 仍 1 条、`status` 未被改，随后不传 guard 的手动路径仍按设计丢弃并清点（12/12）；`test/wiki-api.test.js` 两例覆盖「repos 路径遇到富化页时 T0 一次都没被调用」与「库账与磁盘不符时 T0 抛错仍回 skipped、正文照常返回」（22/22）；`test/client.test.js` 一例锁住 skipped 与 error 不合并分支、渲染成 bar 而非 toast、中英文案各一条且中文说「没…做」不说「失败」（119/119）。全量 3177 用例 / 3175 通过 / 1 跳过；唯一的失败是 `test/bootstrap.test.js` 在 Windows 上 `rmSync` 报 `EPERM`（临时目录被占用），主树跑同一用例同样失败，与本次改动无关。

- **语义段记下「对着哪个提交验证的」：结论的行号从此有了自己的起点（上一档那条判据的补漏）**。上一档的「证据复核」把结论级失效判定做出来了，但比对起点取了全仓的 `choro_repos.git_baseline`——那是 **T0 跑骨架时**的 HEAD。而 claims 的行号是 **T1 富化时**才数出来的：只要 T1 晚于 T0（正常流程都晚），`baseline..HEAD` 这段范围里就包含了「T1 之前就发生、结论早就把这行算进去了」的改动。结果是一批结论被误报成 `touched`——明明那条说法就是照着改完的代码写的。

  - **记录点扩到两个 frontmatter 键（新增于 `src/wiki/render.js`）**：`verifiedBaseline`（这次富化时仓库的 HEAD）与 `verifiedAt`。配套 `readFrontmatterKey` / `setFrontmatterKeys` 两个纯函数：只认顶层键（缩进的列表项不误命中）、值走 JSON.parse 剥引号、空值等于删键、没有 frontmatter 的文件原样返回。**这两个键只由 T1 写，T0 一个字节都不产出**——T0 的 `stateStable` 会在 `planFingerprint` / `repoFingerprint` 相同时复用 `generatedAt`，让同一份输入重跑逐字节相同；T0 顺手写个时间戳就把这条不变量打掉了。T0 重跑整页重建时这两个键随 T1 正文一起消失，与「T0 丢弃 T1 语义段」是同一件事，不新增语义。
  - **写入三处同源（`src/wiki/t1.js`）**：富化时 `gitHead(rootPath)` 取一次，同一个值同时落到页 frontmatter、`choro_pages.verified_baseline` / `verified_at` 两列、`.chorography/evidence/<slug>.json` 的 `verifiedBaseline` 字段，回执里也带一份。**不从 `choro_repos.git_baseline` 抄**：那个值可能在 T1 之后又被一次 T0 改掉，抄它就等于把起点重新挪回骨架时点。表结构走幂等迁移（`PRAGMA` 检查 + `ALTER`），存量库启动即建。
  - **老数据不装作有起点（`src/wiki/queries.js` 的 `claimDrift`）**：每页 `effective = verifiedBaseline ?? (baseline || null)`，退到全仓基线时透出 `baselineApprox: true`——**这是保守方向不是近似免责**：起点比实际更早，只会多报不会漏报。`baselineUnknown` 单独一档（连全仓基线都没有），骨架页强制 `baselineUnknown: false`（没富化过本来就没结论，不该被标「判不了」）。diff 按页分组后缓存，同起点只跑一次 git 命令。排序从 3 档扩到 5 档：atRisk / inconsistent / anchorStale / baselineUnknown / 干净——**「算出来没事」「算不出来」「压根没起点」在屏幕上必须是三句不同的话**，这是 #607 那个病根的正解。
  - **clean 判据改了三版才对，写下来免得下次再错**：① 首版删掉 `baseline === head → clean:true` 的早退，`test/wiki-queries.test.js:291` 立刻红；② 第二版改成「所有页都在 HEAD」又让 `test/wiki-queries.test.js:304` 的 `atRiskClaims` 变 0（按页 diff 拿到了 null）；③ 最终是 `repoAtHead` 短路：`clean = totals.atRiskClaims === 0 && (repoAtHead || (totals.claims > 0 && !undecidable && !repoStale))`。`repoAtHead` 这一段同时兜住两个真实场景——刚跑完 T0 还没富化（`test/wiki-api.test.js:660` 要求 clean=true）与老数据缺逐页列。**仓库级 `anchorStale` 保留原义**（骨架能不能对着 HEAD 核）与逐页级（claims 从哪儿起算）各自成立，谁也不掩盖谁。
  - **面板（`lib/client.js` 的 `pageProvenance`）三分支**：有 `verifiedBaseline` 说「对着 `{sha}` 验证」；只有近似起点说「这页是早期富化的，没记下自己的验证点；下面按全仓基线 `{sha}` 比对（起点比实际更早，只会多报不会漏报）」；两样都没有但有结论则说「没记下验证点」。**近似起点绝不能长成「对着 xxxx 验证」**——那正好是本轮要修的错误。
  - **验证**：新增 `test/wiki-provenance.test.js` 6 例，核心那条是真 git 场景：T0 → 改 `a.js` 提交（早于 T1）→ T1 → `atRiskClaims === 0` 且 `clean === true`（旧实现误报 touched）；随后再改锚点行 → `atRiskClaims === 1` 且 reason 为 `touched`。另外覆盖 frontmatter 增删改、缩进列表不误命中、T0 骨架页不含这两个键、三处存储同源、老数据 `baselineApprox` 与 `baselineUnknown` 两条降级路径。全量 3172 用例 / 3171 通过 / 0 失败 / 1 跳过。

- **结论级失效判定：代码变了之后，能知道具体哪几条结论被改到了**。此前「仓库地志」只有仓库级的 `stale` 标记（上次生成之后有过提交），页面一旦标记为「代码已变」，用户唯一的动作就是把整仓重跑 T1——而绝大多数提交并没有碰到任何一条语义结论，重跑一遍既烧 token 又要等几十秒，最后得到的正文往往一字未变。更糟的是没有人能回答「我改了这行，地志里哪几条说法现在可能不对」。

  - **判据放纯函数（新增 `src/wiki/claims.js`）**：`parseDiffRanges` 把 `git diff --unified=0` 的输出解析成「文件 → hunk 的新旧行区间」，顺手把 `+++ /dev/null` 收进 `deleted`（整文件删掉时该文件上的结论全废）；`assessClaims` 逐条按 `sourcePath` 归一后比区间——**`touched`（改动落在结论自己那几行）与 `shifted`（上方有增删、只是行号挪了）刻意分成两档**：混成一个「失效」，面板就会对一堆其实内容没变的结论喊「要重写」，喊几次这个标记就没人信了；`summarizeClaims` 按页聚合，另外单记 `inconsistent`（正文有 T1 语义段、库里零条 claims）——那是 `src/wiki/t1.js` 先写文件后写库、中途崩掉留下的残局，不单独标出来这页会永远显示成「没有可校验的证据」。
  - **算不出来绝不当没变（`diffSince`）**：基线或 HEAD 不是合法 sha 时回 `baseline-unreadable`，git 跑不起来回 `diff-failed`，调用方把这三种结局分别渲染。force-push 过或浅克隆截断过的仓库，会走「基线提交在 git 里已经找不到，建议重建骨架」而不是「一条都没事」。`stdio: ["ignore","pipe","pipe"]` 是必须的：不接管 stderr 时「不是 git 仓库」那几十行 usage 会直接漏进父进程输出。
  - **读侧查询（`src/wiki/queries.js` 的 `claimDrift`）**：一次 `SELECT` 取全仓 claims 连同页与模块信息，再逐页 `readFileSync` 看正文里有没有 T1 段标记（库里没这一列），最后跑一次 diff。三种结局：基线 == HEAD → `clean: true`（真的没事，可以说没事）；`gitHead` 读不到 → `git-unreadable`；diff 失败 → `anchorStale`。不重跑任何模型，只是一次 git 命令加一次字符串比对。
  - **路由与文档**：新增 `GET /api/dsh-mneme/choro/claims`（`policy: "open"`，与另外几条只读 `/choro/*` 同档），闸门/装配缺件/未知仓库分别回 409 / 503 / 404，不把裸状态码丢给面板。`SECURITY.md` 双语两处「五条读路由」改成六条并列出 `/choro/claims`。
  - **面板（`lib/client.js` 的 `WikiMainPanel`）**：顶栏多一枚「证据复核」，**手动触发、不进 `useEffect`**——自动跑的话「没点过」和「点过没事」在屏幕上是同一个样子，那正是 #607 的病。三种结局压在顶栏下同一条回执位上：干净说「基线就是当前 HEAD」，基线找不到说 force-push/浅克隆，比对失败单独一句「比对失败」并带上原因。模块树里每页挂条数徽章（`atRisk` 的条数），正文上方列出当前页的明细：四种原因各自一句文案、文件与行区间、结论原文；判断留给用户，面板不下结论。`inconsistent` 的页单独警示，因为它根本没东西可核。
  - **验证**：新增 `test/wiki-claims.test.js` 6 例（hunk 新旧坐标与缺省计数、四档判定、`shifted` 单独一档且 `shift` 数值正确、排序与 `inconsistentPages`、`diff null` 时不判、`diffSince` 三态）；`test/wiki-queries.test.js` 加 3 例（基线==HEAD 说 clean、改第 3 行使其被判 `touched` 且 slug 对得上、基线置成不存在的 sha 走 `anchorStale`、未知仓库回 null）；`test/wiki-api.test.js` 加 2 例（在册且 policy open、409/503 闸、快乐路径、404 未知仓库）；`test/client.test.js` 加 1 例锁三条结局分支、四种原因文案、手动触发（反向断言不在 `useEffect` 里）与「干净」和「失败」两句文案不许相同。`test/contrast.test.js` 5/5——回执条只用既有 `--dsw-alias-*` 与 `--mneme-fg-dim`，没有新造色。

- **会话头顶那个日记入口撤了；「写今天 / 存到这个项目」补进面板**。两处入口同时存在时，用户点哪一个都像「又开了一本」，而右栏那套是旧版遗留下来的：会话头一个按钮 → 右栏页签 → 里面才是写与导出。现在只留一个入口：记忆面板的「日记」标签页。

  - **删的是什么（`lib/client.js`）**：`registerDiarySeats` 里原本注册三件事——① 右栏页签类型 ② `conversation.session.header.actions` 会话头入口（`id: "dsh-mneme:diary"`、`order: 31`）③ `sidebar.right.pane.tab` 右栏正文。删的是 ②，连同 `DiaryEntryButton` 组件、`.mneme-diary-trigger*` 五条 CSS、`memory.diary.openFailed` 文案。**为什么不是「看着多余」就删**：`openTab` 全仓库只有两处调用（M.O. 一处、日记 ② 一处），所以删掉 ② 之后本插件自己再也打不开右栏那一页。但宿主把页签类型目录 `tabTypes.getSnapshot() => tabs.entries()` 交给了右栏的「新建页签」选择器，用户从宿主自己的列表里仍能打开它——那套正文因此**留着**，不是死代码。
  - **写入口不能跟着丢**：右栏 `DiaryPane` 是唯一带「写今天」（`/diary/compose`）与「存到这个项目」（`/diary/export`）的地方，面板原本只读。所以两个动作搬进 `DiaryLibraryPanel`：`composeToday()` 按 `status === "written"` / `reason === "already-written"` / `"no-material"` 分三种话说明结果，`exportDay()` 遇到 409 说「这篇已经存过了」；新增 `busy` / `notice` 两个状态，结果用 `role="status"` 或 `role="alert"` 的报告条呈现——**点了必须看得见结果**，这是这个面板一直缺的一环。
  - **后端补 `projectRoot`（`src/diary/library.js`）**：「写今天」必须知道项目绝对路径，而桶名只有「目录名 + 8 位哈希」，反推不回去。新增 `readBucketState(root)` 读 `diaries/state.json`，清单里每桶带出 `projectRoot` 与 `agentId`（真实账本结构是 `{ "<桶键>": { projectRoot, lastDate, chatId, agentId } }`）。**账本里没有就留空、面板据此禁用按钮**——宁可按钮灰着并说明「不知道这本书属于哪个项目」，也不猜一个路径把日记写到别的项目里去。`state.json` 整个坏掉时清单照常返回（账本只是附加信息，它坏了不该连日记都看不见）。
  - **验证**：`test/diary-library.test.js` 新增 2 条（清单带 projectRoot/agentId、账本坏掉不塌）→ 10/10；`test/client.test.js` 那条旧用例 `diary tab ships an entry that can actually open it` 改成 `diary has exactly one entry: the panel tab, not a session header button`，既断言会话头入口、`openPane`、`DiaryEntryButton` 都不在，也断言右栏正文注册仍在（不能被顺手删掉）；`test/contrast.test.js` 5/5（报告条用了 `--mneme-accent` / `--mneme-danger`，新色要过 AA）。全量 3154 用例 / 3153 通过 / 0 失败 / 1 跳过。

- **日记正文终于排版了，并且可以「到点自己醒」**。上一版把 `readLibraryEntry` 的返回值直接塞进 `<pre>`：磁盘上写的是 `--- date: … persona: default (ptc) ---` 加 `# 2026-11-08`，界面上也就是这堆字符原样铺开——所谓「本子样」只剩背景纸纹，正文还是一坨 markdown 源码。同时日记只会在「聊完一轮」和「重启 DSH」两个时刻判该不该写，安静一天就一天不写，没有别的唤醒方式。

  - **正文渲染（`lib/client.js`）**：`renderWikiMarkdown` 原本在 `apply(ctx)` 作用域内（缩进 6 空格），日记面板在模块级，够不着。整块 98 行去 2 格缩进提到模块级，`DiaryPane` / `WikiMainPanel` 两边共用一份。新增模块级 `renderDiaryBody(text)`：先吃 frontmatter（首行 `---` 到下一条 `---`）、跳过空行、**只吃掉紧随其后的那一个日期标题**（`/^#\s+\d{4}-\d{2}-\d{2}\s*$/`）——正文中间的小标题是作者自己写的，必须保留。两处 `h("pre", { className: "mneme-diary-text" }, text)` 改成 `h("div", …, renderDiaryBody(text))`。
  - **CSS 跟着改布局**：`.mneme-diary-text` 去掉 `white-space:pre-wrap`（改块级排版），补一组子选择器：段落 13px 段距、`h2/h3` 16/15px、列表缩进 22px、引用左边框、行内 `code` 等宽。**所有块级行高统一 26px**——横线与方格纸的 `background-size:100% 26px` 就是按这个周期画的，有一处不是 26px 格线立刻错开。
  - **定时唤醒（`diaryWriteEveryMinutes`）**：`src/config.js` 新增 `z.natural().min(0).max(1440).default(0)`，`settings.js` 的 `FEATURE_FLAG_INT_RANGES` 加 `[0, 1440]`，默认 `0` = 只在 turn/end 与启动时判，行为与此前完全一致。`src/diary/auto.js` 的 `createDiaryAutoRun` 新增 `everyMs` / `listProjects`；`tick()` 扫一遍已知项目把每个都 `schedule(p, null, "timer")`，跑完再 `arm()` 下一次。**刻意不用 `setInterval`**：写一篇要等模型（p90 五十秒级），固定节拍会在慢的那次之后立刻叠一次，改成「跑完再排」天然不重叠也不会并发两篇。`dispose()` 里清 `ticker`，并暴露 `timerArmed` / `tickNow` 供测试与面板观测。
  - **「一天最多一篇」的边界没被定时器破坏**：定时器只负责唤醒「该不该写」的判定，写不写仍由 `compose` 按磁盘上有没有当天的文件去重。填 5 也不会一天写十篇——这是把定时器做成「判定触发器」而不是「写入触发器」的原因。
  - **面板**：设置页「记忆增强」组里日记开关展开一个数值行（`diaryWriteEveryMinutes`，i18n 明写「0 = 关」「仍然一天最多一篇，写不写由磁盘上有没有当天的文件决定」），文案直说关着时只有哪两个时刻会判。
  - **踩到的坑**：① 定时器的测试得等队列排空，只 `await` 一次 `setTimeout(15)` 会和调度竞速（`flush` 每帧取一个、取完看队列还有没有就再排一帧），改成轮询 `pendingCount()` 才稳；② `minIntervalMs` 是 60 秒，测「同一项目不重复判定」要把时钟拨 10 秒而不是 10 分钟，否则真的越过窗口。
  - **验证**：`test/diary.test.js` 新增 6 条（everyMs=0 不起钟、配了间隔起钟且 dispose 后无钟、定时唤醒排进判定且 trigger 为 timer、`listProjects` 抛错只 warn 且钟重新排上、turn/end 钩子仍在、同项目在窗口内不重复判定）→ 32/32；`test/api.test.js` 的 effective 键数 120 → 121 并补钉默认值 `0`；`test/client.test.js` 的数值清单锁从「整行字面量精确匹配」改成「前三个键顺序不变、允许追加」——原来那种写法每加一个数值键就假红一次；`docs/CONFIGURATION.md` 补该键说明（有「schema 每个键都要有说明」的锁）。全量 3152 用例 / 3151 通过 / 0 失败 / 1 跳过。

- **日记本进面板、长成本子样、导航只写人格名；设置页「个性化」里的画像与自动事实搬到人格页**。上一版日记本的问题全是「看着有、点了不对」：侧边栏还留着旧版第四对座位（面板里同时也有入口，两处各开一个）；风格是一张白纸；导航列的是项目桶键（`QQ---4f061790`、`amarre-c836db6a`），而且写的是 `ptc` 这种 agent 名；用户画像与「自动事实」两张卡躺在设置页的「个性化」分组里，改了一半得翻两个页面。这一档把四件事一起收掉。

  - **侧边栏第四对座位撤掉（`lib/client.js`）**：`disposeDiaryGlyph` / `disposeDiaryMain` 整块与 `return` 里的两行 dispose 全删，`sidebar.panellist` 回到三对（`dsh-mneme` 60 / `dsh-mneme-wiki` 61 / `dsh-mneme-kb` 62）。日记本变成记忆面板内的标签页（`{ key: "diary", label: t("memory.diary.title") }`，`view === "diary"` 渲染 `DiaryLibraryPanel`）；右栏 `registerDiarySeats` 当时保留（下一节把会话头那个入口撤掉了）。
  - **本子观感：四套纸 + 衬线正文**。`DIARY_BOOKS` = 素纸 / 横线 / 方格 / 牛皮；横线与方格用 `repeating-linear-gradient` 配 `background-size:100% 26px`，正文行高同步成 `26px`，横线正好压在字行下沿（这两处必须一起改，改一个就成了歪格纸）。正文从 `font-size:13px;line-height:22px` 的继承字体换成衬线 `Georgia,"Times New Roman","Songti SC","Noto Serif SC",serif; 14px/26px`。纸的选择存 `localStorage` 单键 `dsh-mneme-diary-book`（非法值回落横线），**面板与右栏共用同一个键**：`writeDiaryBook` 写完后派 `mneme:diary-book-changed`，右栏同时听 `storage` 与这个自定义事件——只监听 `storage` 会漏掉「同一个页面里另一个入口改的」这种情况，用户就会看到两处观感不一致。
  - **导航按人格名归并，不再泄出桶键与 agent 名**。原 `diaryBucketName(bucket)` 直接读 frontmatter 的 `persona: <source> (<agent>)`，而括号里是**写日记的 agent 名**（本机 6 个桶里 5 个是 `default (ptc)`），所以导航上一直在写 `ptc`——这正是「不要有那个什么 ptc」的来源。新签名 `diaryBucketName(bucket, store)`：取括号里的 agent → `store.byAgent[agent].name`，没有这张卡就回落 `store.default.name`（与写日记时 `resolvePersonaCard` 的回落口径一致）；**拿不到人格卡 store 时退回项目名，绝不把 agent 名顶上**；最后才退回桶键。同名桶在面板里合成一本书（`byName` Map，entries 按日期倒序），一个身份一本，而不是一个项目一本。悬停提示只放篇数，也不放桶键。
  - **设置页两张卡搬进人格页（同一个数据不该有两个所有者）**。画像卡与自动事实卡（含 #497「从记忆提取草稿」）整体移入 `PersonaMainPanel` 的 `mneme-persona-about` 区，profile / facts 全套状态、`loadFacts`、两个 effect 与十个处理函数一起搬走，设置页 `load()` 的 `Promise.all` 从四路减到三路（rules / commands / vector-config）。画像的读取改成人格页自己的 `useEffect`（依赖原有的 `tick` 哨兵）——**这一条必须补**：原来画像是在设置页 `load()` 里读的，只搬走渲染而不搬读取，人格页的画像框永远是空的，一按保存就把库里的画像写成空字符串。
  - **踩到的坑**：① `const injectStatus = useInjectStatus();` 在文件里有两处（设置页与人靠页各一），`String.replace` 会命中前一处——插入点必须从 `function PersonaMainPanel` 之后开始找；② `about` 一开始写在分支里，而 `return` 在外面，改成函数顶部 `let about = null`；③ 三条老测试是「在整份源码里比先后」，搬迁后会被设置页里的规则卡骗过去，改成按 `PersonaMainPanel` / `SettingsContent` 切段再比，并反向断言设置页已经没有这两张卡。
  - **验证**：`test/client.test.js` 新增 3 条（导航名来自人格卡而非 agent 标签、纸的选择两处共用一个键、日记是面板标签页而不是侧边栏座位），117 例全过；全量 `node --test test/*.test.js` 3146 用例 / 3145 通过 / 0 失败 / 1 跳过；`test/contrast.test.js` 5/5（四套纸新增的颜色只用 `--mneme-*` 与 `--dsw-alias-*` 语义层，纸纹走 `background-image` 不参与对比度主锁）。
  - **已知边界**：本版只绑 `default` 这一张人格卡（`byAgent` / `bySession` 皆空），所以六本日记会合成「Amarre」一本——这是正确的归并结果，不是没分组。会话绑多人格（人设卡绑会话那期）还没做，做完之后 `bySession` 里不同的卡会各自成书，面板代码不用再改。

- **`reflectionUpdateEnabled` 终于接上了：一个从 v0.7.1 起就拨了没反应的开关**。`src/config.js:523` 声明它、`src/settings.js:184` 把它列进白名单、`docs/CONFIGURATION.md:244` 与 `docs/SEMANTIC.md:252` 写着「检索后的反思更新既有记忆 / update 决策总开关」——但全仓库没有任何运行时代码读它（`git log -S` 追到 `5b5a2aa chore: release v0.7.1 (#33)`，从引入那天起就是死开关）。同族的 `reflectionFailureTracking` 有真实消费者（`src/service.js:2684`、`:2945`），`reflectionUpdateMaxPerRun` / `reflectionUpdateMinAgeHours` 也分别被 `src/dream.js:1380/1385` 与 `src/dream/sleep.js:690/796` 用着，只有 Enabled 这个总闸空着。

  - **双侧都接，不只加一行判断**：只在校验侧拦（`validateDecisions` 拒掉 update），模型每轮仍会按 prompt 教的那样输出一批必然被拒的 update——`skipInvalid` 下被丢弃，但 token 照付；只改 prompt，模型仍可能自己写。所以 prompt 与校验各一道。
  - **prompt 侧**：`src/lang.js` 新增 `noUpdateSuffix`（zh/en 各一句短后缀，中文含「不要输出 update」、英文含「do not output update」），明确是附加说明而不是完整 prompt，不与 `freezeSuffix` 或任务清单互相覆盖。`src/dream.js` 与 `src/dream/sleep.js` 各自拼成 `promptWithUpdateGate` / `conflictPromptGated` 供 system message 使用——**冲突链路也要接**，因为那两处 prompt 都教了「信息部分过时 → update」。
  - **校验侧**：`validateDecisions` 新增 `allowUpdate`（默认 `!== false`，即不传时行为不变）。关闭时 update 进 `skipped` 并带 `policyDisabled: true`（条件展开，默认不外泄），错误文案点名 `reflectionUpdateEnabled=false`。
  - **顺带修掉一条会打死调度器的护栏**：原来「全部跳过 = 模型坏了」的整单拒绝（`all N decision(s) invalid`）把策略性跳过也算进去了。用户自己关掉的动作不是模型故障——混在一起会让「这一轮只输出了 update」被判 `failed`，调度器于是拿同一批输入重跑同一条必然被拒的输出，无限循环。现在改成 `modelSkipped = skipped.length - policySkipped`，只把非策略性跳过算进去。这条**是测试逼出来的**：第一次跑 9 条用例挂了 3 条，修法是把产品逻辑改对，不是把测试改松。
  - **验证**：新增 `test/reflection-update-gate.test.js` 9 例（默认零变化、`allowUpdate=true` 与不传逐字相同、关闭时 update 被拒且原因点名开关、同批 merge/archive 照常应用、strict 模式如实报错不静默、策略跳过优先于字段级错误、关闭后 updateCount 上限不再误触发、两种语言的后缀都存在且含 update、后缀保持短小不重述 schema）。全量 3143 用例 / 3142 通过 / 0 失败 / 1 跳过；check-sync 118 一致。
  - **同轮撤回一条误判**：`actionPipelineEnabled` 我先前报成「无消费者」，那是因为只在 `src/` 里 grep——它其实在 `lib/client.js` 决定要不要注册 M.O. 座位，有真实消费者。真死开关只有 `reflectionUpdateEnabled` 这一个。

- **子 agent 继承父会话的人格卡：派生出去的手脚不该变成「不知道自己是谁」**。人格寻址原本两维（`bySession[自身]` → `byAgent` → `default`），而子 agent 是一个新会话 id——用户不可能给每个派生会话都建一张卡。strict（`personaStrictAddressing`）一开，「有身份、没这一张的卡」就直接不注入人格，于是子 agent 从「自称父会话的人格」掉到「完全没有身份」。这比串味更糟：串味至少还有个稳定的「我」，掉到 none 是每派一次活换一次人。

  - **加第三维 `parentSession`（`src/user-settings.js` 的 `resolvePersonaCard`）**：顺序改成 `bySession[自身]` → `bySession[父会话]` → `byAgent` → strict `none` → `default`。父卡排在 `byAgent` 之前——「属于哪段对话」比「属于哪个预设」更能说明该用谁的人格（DS Bot 里 `agentPreset` 恒为 `standard`，这一维本来就分不开人）。`source` 新增读数 `"parentSession"`，面板据此能说清卡是从父会话继承来的。`strict` 的身份判据也把父会话 id 算进来：子 agent 只解析到父会话 id 时同样是「有身份」，不许被 default 兜底。
  - **与 `src/session-gate.js` 的口径刻意不同，注释里写清了理由**：闸门**不用** `parentSession` 判「是不是子代理」（宿主 `sessions.fork()` 造的主会话分支同样带这个字段，641 个会话实测会多判 3 个主会话）；寻址要问的不是「你是不是子代理」而是「你自己有没有卡」，所以 fork 出的分支继承父卡同样正确——它就是同一段对话的副本。
  - **`src/inject.js` 的 `sessionIdentity` 扩成三键**：新增 `parentSessionIdOf(ctx)` 读 `session.header.parentSession`，与 `agentPreset` / `session.id` 各自独立兜错（一个 accessor 抛错不拖累其余两个）。`/api/dsh-mneme/persona?parent=` 同步支持，面板预览能复现子代理看到的那一帧，且与注入器逐字节同源。
  - **验证**：`test/persona-by-session.test.js` 29→39 例。新增 10 条锁五件事：继承命中（source 是 `parentSession`）、自己的卡优先、父卡优先于 `byAgent`、父卡 `enabled:false` 时不继承（关掉就是关掉）、strict 下子 agent 不许被兜底、strict 关时零行为变化、父 id 与自身 id 相同（脏数据）不重复查、父 id 非字符串/空白不干扰其余寻址、`session.header` 整体抛错时不崩、注入与预览同源。全量 3133 用例 / 3132 通过 / 0 失败 / 1 跳过；check-sync 118 一致。

- **仓库地志对齐 Qoder：面板能一键生成、按路径登记新仓库、开关就地切、T1 语义富化从面板发起；另开知识库第二层（#607）**。此前「仓库地志」的第一屏是一句「先在仓库目录里跑 `dsh-mneme-choro <仓库路径> --apply`」——那条命令装在 profile 的 `node_modules/.bin/` 里、不在 PATH，照着做得到的是 command not found；文案还把「cd 进目录」与「传路径参数」混成一句（命令收的是参数，跟 cwd 无关）。更根本的是空态（`phase === "no-repo"`）只渲染一行纯文字、零可点元素，用户看着「未生成」却没有按钮，只能去翻文档、翻到一条跑不通的命令。这一档把「看着应该有但点不到」的四个入口都补上了，并把 Qoder 的 Repo Wiki / AI-Native 知识库两层结构对上号。

  - **#607 空态改成「填绝对路径 → 生成骨架」（`lib/client.js` no-repo 分支）**：输入框 + 「生成骨架」按钮，直接 `POST /choro/run`，body `{ path }`（旧后端还认 `{ repo }`，所以已加载过仓库时两个都带）。文案写明这是 mneme 插件的「仓库地志」、开关在 `设置 → 记忆(mneme) → 功能 → 仓库地志`；CLI 降级进 `<details>` 作为**可选**方式，命令给绝对路径、并明说它收路径参数、不必先 cd。失败一律翻人话：`not-git`/`not-a-git-repo` 都认（服务端把 wiki 层的 `err.code` 翻成了契约里的对外码，只认一个就会出现「旧后端有人话、新后端只有错误码」的半修状态）、`path-not-absolute`、`path-not-found` 各有专门一句，其余落 `detail`——不再拿「生成失败: not-git」当解释。
  - **`POST /choro/run` 收 `path`：空态也能登记新仓库**。原来它只能 `resolveRepo(repo)` 按已登记的 id/显示名解析，而空态根本没有登记行可解析，等于「要用 CLI 才能用面板」。现在 body 给 `path` 就先 `store.choroRepoByRoot(realpath)` 查已登记（有就复用 id，重复登记被 `idx_choro_repos_root` 拦下），没有就直接 `runT0Apply({repoRoot})`——登记本来就在 T0 里做。错误按 `err.code` 分叉：`no-such-dir`→400 `path-not-found`、`not-git`→409 `not-a-git-repo`、`PlanInvalidError`→409 `plan-invalid`、其余 500，`api.js` 不 import `src/wiki/*` 的任何判定逻辑。
  - **`GET /choro/repos` 补契约字段**（`{id,name,rootPath,modules,pages,claims,legacy,stale,staleReason,lastRunAt}`）：`listRepos()` 的 `module_count`/`page_count` 被 `test/wiki-queries.test.js`、`test/wiki-tools.test.js` 四处依赖，**不改名**，另在 `src/wiki/queries.js` 加一层装饰（`repoFacts` / `legacyPages` / `repoByRoot` / `repoFactsById`）。`stale` 的 git 路复用 `choro-command.js` 那条（`git_baseline` vs `gitHead`）、plan 路比 `plan_fingerprint`、`legacy` = 页 `template_version !== TEMPLATE_VERSION`（NULL 也算），`lastRunAt` = `updated_at`。面板据此渲染「代码已变」徽章（按 id 对回列表，`/choro/modules` 回执里本来没有 stale）。
  - **`chorographyAutoRefresh`（默认关）+ `chorographyT1FromPanel`（默认开）**：前者让 `/choro/repos` 与 `/choro/page` 在读到「代码已变」时顺手重跑一次 T0，失败只落 `autoRefreshError` + `logger.warn`、绝不 500——自动更新是锦上添花，不该把一次读变成一次故障。两处顺序是刻意的：`/choro/page` **先刷后读**（先读后刷会把刚被替换掉的旧正文回给面板），刷完用 `repoFactsById` 重取而不是沿用旧行（否则刚刷完还亮着「代码已变」）。
  - **`POST /choro/t1` + `GET /choro/t1/status`：从面板发起语义富化**（新文件 `src/wiki/t1-jobs.js`，232 行）。`createT1Jobs({store, spawn, now, ringLimit:200})` 把 `spawn` 做成注入依赖，`api.js` 只做参数解析 + 闸门 + 409 分叉（`disabled` / `job-running`），**不 import `node:child_process`**；测试注入假 spawn，一次真 T1 都不跑。两个坑写在注释里：① 命令必须带 `--apply`，否则 CLI 走 dryRun 只列候选、白跑一趟；② env 必须加 `ELECTRON_RUN_AS_NODE: "1"`——Electron 宿主里 `process.execPath` 是 electron 本体，不设它会把 CLI 当应用打开（开出窗口而不是跑 Node）。stdout 进 200 行 ring buffer，`status` 给 `{state,modules:{total,done,failed},logTail}`；同一仓库并发第二次直接 409，`dispose` 杀在跑的子进程。
  - **知识库第二层（全新，`src/kb/`）**：集合 + 文档入库（本地文件 / 网页 / 仓库地志页）+ 分块 + BM25 检索，三个只读工具 `kb_list_collections` / `kb_search` / `kb_read_doc`。三条设计红线：① **真源在 `kb_*` 三张表里，不在磁盘上**——知识库收的是「外来原文的副本」，用户随时可能把原文件挪走或删掉，检索面不能跟着消失，所以 `readDoc` 拼回正文、读侧零 IO；② **绝不写 `memories`**，也不进 `saveWithDedupe` / `dream` / 质量过滤任何行池（与 wiki 行同一条纪律，`test/kb-collections.test.js` 第一条用例钉它）；③ **写操作一个都不给模型**，建集合与入库都是人在面板上按的按钮。
  - **切块严格按行连续、一个空行都不剥**：`readDoc` 靠「块用 `\n` 拼接 === 原文逐字节」还原，行号靠 `cursor += 块行数`（不 +`1`）算准。幂等判据是**正文 sha256** 而不是 mtime——同一个文件重新入库是 no-op，改一个字符才重建。集合不存在**不静默建**（拼错的 key 会把资料塞进一个凭空出现的集合，用户永远找不到）；来源级失败（`file-not-found`/`too-large`/`http-404`）回 **200 + `ok:false`** 而不是 4xx：`kb_docs` 里已经落了 `status='error'` 的留痕行，回 4xx 会让面板把它当成「请求本身错了」而丢掉记录，用户看到的就是「点了没反应」。
  - **`kbEnabled`（默认关）与两条闸不许混**：`409 {error:"disabled",reason:"kb-not-enabled"}` = 用户没开开关（文案写明去哪里开）；`503 {error:"unavailable"}` = 这台宿主没装配 kb（headless / 测试）。混成一个码，面板就没法分辨「去设置里打开」和「这台宿主不支持」——`test/kb-api-wiring.test.js` 首条用例就是锁这个分叉。
  - **面板第三个座位 `dsh-mneme-kb`**：左侧集合列表（建/删，删除两步确认）+ 右侧文档列表 + 三种入库来源；地志页「导入知识库」的 `rootPath` 只从 `/choro/repos` 取、`relPath` 从 `/choro/modules` 取，拿不到就停手给人话、**不发必然 404 的请求**。所有新文案中英按键名成对（`test/client.test.js` 的「每键恰好两次」检查），颜色只走 `--mneme-*` 语义层。
  - **端到端冒烟查出的真 bug：`/choro/modules` 不回 `relPath`，地志页导入整条路是哑的**。`queries.js` 的 `moduleMap()` 直出 SQL 行，字段是 snake_case 的 `page_rel_path`；面板按契约读 `mod.relPath` 恒 `undefined`，于是**选完模块点导入永远弹「请先选模块」**——功能看着在、一点就说是你没选，正是 #607 那类「把后端缺陷说成用户操作问题」的假成功。修法是在 `moduleMap()` 里**纯加法**补一个 `relPath: r.page_rel_path ?? null`（原 snake_case 字段一律保留，`choro_module_map` 的 render 与 CLI 都在吃）；面板侧缺字段的提示另立一条 `kb.repo.noRelPath`，不再复用 `pickFirst`。两处回归锁：`test/wiki-queries.test.js` 断言 `relPath` 与 `page_rel_path` 同值且原字段仍在，`test/client.test.js` 反向断言「缺 relPath 不许报成请先选模块」。真装配复验：T0 生成的两页模块经「根路径 + relPath」拼出绝对路径后 `ingest` 各成 6 块、`search` 命中，不再经过 CLI。
  - **验证**：全量 `node --test test/*.test.js` 2941 用例 / 2940 通过 / 0 失败 / 1 跳过；check-sync 99 一致。新增 `test/kb-collections.test.js`（8）、`test/kb-routes.test.js`（7）、`test/kb-api-wiring.test.js`（4）、`test/wiki-t1-jobs.test.js`（状态机，注入桩）；`test/wiki-api.test.js` 13→18 条、`test/client.test.js` 109 条（座位数 2→3 已同步）、`test/api.test.js` 旗标计数锁 114→117。SECURITY.md 两侧路由清单已按 policy 声明补齐（`test/security-doc.test.js` 双向比对绿）。
  - **已知边界**：T1 的测试全程走注入桩，**真 T1 一次没跑**（花钱的不进 CI）；后端七条 KB 路由与七条 choro 路由已用真装配（createApi + createStore + createKb + createChoroQueries）发真 HTTP 逐个冒烟过，但**面板本身没在真机宿主里点过**——渲染与事件绑定仍只有代码级验证；真机上若 `/kb/docs` 回执字段有出入，只需改 `loadDocs`/`docRows` 一处。本机目前只登记 `dsh-baleen` 一个仓库且 `claims=0`（T0 骨架有、T1 语义正文为空），所以打开面板第一眼看到的仍是「骨架、无语义」的地志。

- **dsh-go 原生记忆库面板：手机 App 里也能看、能改这份记忆库**：`dsh-go`（DSH 的 Android 客户端，[仓库](https://github.com/ccch1mneyyy/dsh-Go)）是 Flutter 原生界面，看不到 Web 面板。新增 `src/dsh-go/` 域随插件一起发布——不另开包，也不另起端口：面板在引擎进程内直接派发 `src/api.js` 已注册的路由 handler，读写与 Web 面板同一批口径（「两张皮只许剩鉴权与路径不同」）。

  - **按宿主能力挂载**：`package.json` 增 `dshGo` 清单（一个面板 `mneme`，placement `session.tab` / `features`）；`src/index.js` 在 webServer 块内 `ctx.inject(["dshGo"], …)` 里动态导入 `src/dsh-go/panel.js`，没有桥的宿主（桌面 / headless）整块不加载。`cfg.apiToken` 一并交给面板：进程内写请求带 `x-dsh-mneme-token`，不给自家路由开白名单。
  - **视图**：v2 视图协议，顶层是 App 原生 `tabs`（记忆 / 实体 / 设置）；设置页内两格 `segmented` 切「设置 | 状态」——电脑端是四个页签，但 App 页签条每格有 80dp 下限，四格会折行。文案取自 Web 面板的 zh i18n，不自造解释性文字。记忆 / 实体页的树不随数据变（宿主的 `view()` 早于 `data()`，按数据分支的地方首屏会定形、之后只填绑定），空状态提示改成绑定文案；翻页用一行 `chips`（原生按钮组每列至少 136dp×字号，两个按钮在窄屏会折成上下两行），页码兼作 chips 的标签。
  - **写回不覆盖别人的写入**：编辑页记住打开时的快照，只提交改动过的字段；`updated_at` 对不上就中止并重新载入。删除确认不携带参数（`confirm` 节点只有 id 与按钮文案），所以按面板 scope 记下「这个面板打开了哪条记忆」，确认时核对。
  - **为面板补了两处读面**：`/entities` 支持 `?q=`（名字过滤下推到 store，`%` / `_` 转义）；`/external-api` 支持 `?token=omit`（只读配置，不生成也不落库 Bearer——默认 GET 会顺手铸造一个）。
  - **验证**：`test/dsh-go-panel.test.js`（19 屏视图预算 + 页签 / 开关 / 文案锁）、`test/dsh-go-panel-actions.test.js`（点按之后发给宿主的请求、scope 核对、只发差集、视图切换）、`test/dsh-go-host.test.js`（请求体 flush、异步响应、令牌、401、超时）；`test/api-routes-gaps.test.js` 补 `q` 与 `token=omit` 两例。

- **日记本：让当前会话里那个有人格的 agent 自己写日记（v0.13，beta）**。`diaryEnabled` opt-in 默认关。日记不是「聊天记录的备份」，是**同一个人格在写自己的日记**——正文由人格卡 + 当天真实素材一起生成，落成 `<memoryDir>/diaries/<项目键>/YYYY-MM-DD.md`，右栏「日记本」页只读预览、可手动补写、可「入库」把某天复制进项目自己的 `<项目>/diary/` 目录。

  - **素材默认取当前会话，QQ 只是兜底**：`src/diary/session-provider.js` 从 `session.snapshotEvents()` 取当天 user/assistant 正文（机器注入的 `source.kind !== "user"` 一律挡掉），当日素材为空时才退回只读 `qq-inbox*.jsonl`（跨轮换文件按序号续读、只认 `decision.stage === "dispatch" && decision.ok === true`）。**inbox 里没有机器人自己的回复**（`message_sent` 命中 0），所以 prompt 明令禁止编造自己说过的话。
  - **人格寻址走同一个入口**：`renderUserSettingsBlock({settings, config, agentId})`——与注入、面板预览共用一份，不另拼第二份。agentId 由 `sessionAgentId(session)` 从 `session.header.agentPreset` 读（先读 `requestHeader` 会返回请求级模型路由头、遮蔽 agentPreset）。
  - **触发是「跨天惰性判定 + 启动补写」**：宿主没有日历调度原语（`cordis.patch.yml` 无 schedules），所以 `turn/end` 时判 `shouldRollDay(lastDate, today)`，启动时对已知项目做一次 catch-up（只补 1 天，更早的缺口记 `gapDays` 进正文而不补写）。写日记的回合**异步落盘、绝不 await 在 session/event 派发链上**（成本实测 p50 11.6s / p90 51.6s）。
  - **仓库里没有 `memories.type = "diary"`**：`document` 行的唯一铸造口是 `registerDocument`（`src/api.js` 对 document 直接 400，`test/standalone-api.test.js:188` 把 diary 钉成反例）。所以正文是 md 文件、索引是 `type="document" + tags:["diary"]` 指针行，且只在 `documentMemoryEnabled` 另外开着时才落。
  - **面板（`lib/client.js`）**：右栏 tab `dsh-mneme:diary`，独立旗标闸（不复用 `actionPipelineEnabled` 那条 effect）；503「没装配」与 409「没开」两种文案分开、读失败可见可重试；「补写今天」把 `written / already-written / no-material` 三种结果分开说，**不把 skip 当成功含糊过去**；「入库」409（目标已存在）单独提示。视觉是手绘风——只靠不对称圆角、1.5px 描边、dash 分隔与 ±0.3deg 轻微歪斜表达，颜色一律走 `--mneme-*` / `--dsw-*` 语义层（无新增 token、无字体依赖）。
  - **四条路由**（`/api/dsh-mneme/diary`、`/diary/entry` 读 `open`；`/diary/compose`、`/diary/export` 写 `token-write`；缺装配 503、未开启 409、project 非绝对路径 400——服务端没有「当前项目」这个概念），`SECURITY.md` 中英两处清单已同步。
  - **页签必须配入口**：只注册 `sidebarRightTabs` 类型 + `sidebar.right.pane.tab` 正文，页签在界面上是不可达的——没有任何座位能调 `sidebarRight.openTab`，用户重启完只会看到「侧边栏没有入口」。v0.13.0 首发即踩此坑（类型、正文、旗标闸三条测试全绿，功能等于失踪）。现补 `conversation.session.header.actions` 座位（`id: "dsh-mneme:diary"`, `order: 31`, 带 `inject: (sessionId) => ({ sessionId })`），按钮点击直开页签；宿主没有 `sidebarRight` 服务时不注册并 `console.info` 留痕（宁可不放，也不放一个点了没反应的按钮）；打开失败由按钮自身 `announce` 说出来。`test/client.test.js` 加锁：`registerDiarySeats` 内必须同时出现 `.actions` 座位与 `sb.openTab(DIARY_TAB_KIND)`，缺任一条即红。

- **「Agent 眼中的你」按段化第一期：注入渲染函数产出段边界（`segments`），面板从此能按段读（#600）**。`renderUserSettingsBlock` 原先只回一整串 `text`，面板那张卡只能整段只读显示——想改注入文本里的某一句，得走「整段提取 → 复制 → 粘进画像框」的剪贴板中转，而画像段是手写原文、人格段是结构化卡、事实段是逐条维护的行，三者写回语义完全不同。段边界是这三条路能分开走的前提。

  - **纯加法，注入字节零变化**：返回值多一个 `segments`，每行带 `kind` 与写回定位信息；`text` 仍是原来的 `escapePromptVars(config, lines.join("\n"))`。段文本存**未转义**原文（面板要显示给人看），转义只发生在 `text` 这一层——转义只动连续花括号、换行不参与，逐段转义与整串转义等价，所以注入行为与改前逐字节相同，老用户零变化。
  - **段形状**：`header` / `personaName`·`personaPersonality`·`personaReplyStyle`（带 `field`，供字段级写回）/ `profile` / `factsHeader`（带 `shown`·`total`）/ `fact`（带 `index`）/ `factsTruncated`（带 `remaining`）/ `rule`。段 kind 复用 `src/lang.js` 已有文案 key，不新增。事实段的 `shown + remaining === total` 由测试锁住（表头报总数、尾注报未注入数，两处必须配平）。早退分支返回 `segments: []`。
  - **可回写的段另带 `value`＝原始值，挡住回写叠前缀（Ephor 2026-11-07 复核提出）**：`text` 是带模板前缀的整行（`- 用户画像：xxx`、`  - xxx`、`- 规则：xxx`），面板若直接拿它当新值回写，写一次叠一层前缀——实测把画像段的 `text` 写回去，第二轮变成 `- 用户画像：- 用户画像：用户是规划背景`。修法是段里多带一个 `value`（无前缀、未转义、与 `text` 用同一个 trim 后的值），可回写的四类段（`profile` / `personaName`·`personaPersonality`·`personaReplyStyle` / `fact` / `rule`）都有；表头、事实表头、截断尾注没有原始值，**不带这个键**（不是 `undefined`、不是空串），免得前端把「没有可回写的值」和「值就是空」混为一谈。写入侧不必按 kind 猜前缀。`text` 仍逐字节不变。
  - **复核修掉的 golden 缺陷（Ephor 2026-11-07）**：golden 里的事实解析原本是内联重写的，与生产 `resolveFactsCard` 的判据顺序不一致——生产先查本卡命中再判 strict，内联版先判 strict 再看卡。实测 5 种情形 3 种结果不同，而当时 20 个用例全绿，说明分歧路径压根没覆盖。并补三条用例覆盖四条出口（strict 开 + 本卡命中 / strict 关 + 本卡未命中 / strict 开 + `byAgent` 整体为空即 #587 例外）；逐字节比对也从「循环里直接 assert」改成「收集全部分歧再断言」——原来第一条分歧就抛出，把 golden 换回内联版只报 1 条、实际有 3 条。

    修法**不是**「改成 import 生产函数」——那样谁改坏生产、golden 跟着一起坏，两边同错仍会全绿，是把自证循环从一份实现换成另一份（Ephor 同轮指出）。最终落法是**冻结副本 + 漂移告警**：`legacyResolvePersonaCard` / `legacyResolveFactsCard` 在测试里逐字抄 `origin/main` 那两个函数，golden 只依赖它们，不 import 生产的 resolve；另加一条 `golden 的 resolve 冻结副本与生产实现一致（漂移告警）` 用例，把 13 种人格情形 + 9 种事实情形逐格比对两边输出，一旦生产判据变了就红，并在报错文案里写明「有意改判据 → 更新副本并记『基准已换代』；无意改坏 → 回退生产」。**这条用例不是等价断言，是让静默漂移变成一次可见失败**——两种处理都不该由测试替人决定，所以它只负责响。
  - **验证**：新增 `test/user-settings-segments.test.js` 21 例。其中最关键的一条把**改动前的渲染实现原样留在测试里当 golden**，逐配置对比 23 种情形（空库 / 单段 / 人格卡三种填充度 / byAgent 命中 / strict 未命中 / 总闸关 / 英文 / 转义开关 / 事实段三种截断态 / 事实段 strict 与 byAgent / 事实里的裸花括号），断言 `text` 逐字节不变——「我看着一样」不算验证。另锁段拼装与 `text` 同源、段顺序（表头恒第一）、`shown/total` 配平、`fact.index` 连续、早退形状、段内保持未转义。变异自证 11 条各自报错、互不重复：段化 5 条（表头 total 改成 shown / 早退去掉 `segments: []` / 段拼装丢掉表头 / `fact.index` 恒 0 / 人格 field 全写成 name），`value` 6 条（画像 value 改成 text / 事实 value 改成 text / 规则去掉 value / 表头塞 value / 人格 value 不 trim / value 存转义文本）。另有一条变异（逐段转义再 join）**未被抓到**，因为逐段转义与整串转义在数学上等价——这条记在这里，免得下次有人以为它该被抓。漂移告警那条单独验过：把生产的事实判据改回 Ephor 抓到的错序 → 2 红（漂移告警 + 逐字节不变），把人格 strict 判据改成「有可用卡才算」→ 1 红（只有漂移告警），把事实的 `byAgent` 空例外去掉 → 2 红，三条互不重复，恢复后 21/21 绿。全量 2902 用例 / 2901 通过 / 0 失败 / 1 跳过；check-sync 95 一致。
  - **测试盲区修复（CodeRabbit 2026-11-07 评审指出）**：`segments 拼回去等于未转义的整串` 这条用例原先只比「转义后的段拼装等于 `text`」，抓不到「某一段被提前转义」——`escapePromptVars` 是幂等的（`/[{}]{2,}/g` 只在连续花括号前插反斜杠，已插过的串不再匹配），提前转义一遍再整体转义一遍与只转义一遍逐字节相同。两处修法：① 人格用例的 `name` 改成 `"Amarre {{x}}"`（原来没有裸花括号，人格段被污染也无从暴露）；② 另取一份独立基线——同一套 23 种配置把 `escapePromptVariables` 关掉跑 `legacyRender`，段拼装必须等于它。两条缺一不可，已各自变异验证：只提前转义人格段 `text` → 有 `{{x}}` 时 1 红（本条用例），去掉 `{{x}}` 后 21/21 全绿（证明样例是承重的）；只提前转义画像段 `text` → 2 红（本条 + `段文本本身保持原样`）。
  - **不做**：不加路由、不碰 `setPersonaFor`、不改 `wordDiff`、不动事实段的两顶帽子（40 行 / 1200 字符）、不做面板 UI。第 2 期人格字段级写回 + 规则并发控制，第 3 期面板按段渲染与就地编辑（含 `wordDiff` 解 800 词上限与 hunk 分组层），第 4 期 `profile-extract` 输出段形状。

## 🎨 面板

- **仓库地志的指引改成「贴一条能直接跑的命令」，面板带复制按钮（#607）**。原本文案是「在仓库目录里跑 `dsh-mneme-choro <仓库路径> --apply`」，两处都是错的：插件装在 profile 依赖里，npm 只为**全局**安装把 shim 放进 PATH，`<profile>/node_modules/.bin` 不在 PATH 上，照抄必然 `command not found`；而参数与 cwd 无关，cd 进仓库裸跑只打印帮助、什么都不做。issue 作者的原话是「完全就是 AI 自己编的」。

  - **命令串从插件自身位置推导，不信 PATH 也不信 cwd**：新增 `src/wiki/cli-hint.js`，从调用方的 `import.meta.url` 逐级上溯（上限 6 层）找「同时存在 `bin/dsh-mneme-choro.mjs` 与 `package.json`」的目录，产出 `node "<entry>" <repo> --apply`；Windows 用双引号、POSIX 用单引号并把内嵌单引号转成 `'\''`（安装路径带空格是常态）。找不到入口返回 `null`，调用方退回通用文案——不硬编一个假路径。**刻意不按固定 dirname 次数推导**：`src/` 与 `lib/` 同层、`src/wiki/` 在第二层、`bin/` 在第一层，写死层数只要有一处调用方挪位置就悄悄算错，而算错的表现正是又给一条跑不起来的命令。**也只给 `node <entry>` 一种形态**：`.bin` 的 shim 在 hoisted 与 pnpm isolated 两种 linker 下位置不同，猜错就是再给一条错的——宁可只给一条一定对的。
  - **五个入口共用同一份推导**：面板空态（`GET /choro/repos` 新增 `cliCommand` 字段）、`/choro` 命令的「仓库没登记」、`/choro/page` 的 409 hint、三个基于 DSH 工具错误的 choro 工具（`choro_module_map` / `choro_read_page` / `choro_search` 的 repo 解析与 page-missing）、T1 的 `not-registered` 拒绝原因。面板 bundle 拿不到 CLI 路径，所以命令串由服务端算好一起下发；缺字段时面板显示 fallback 文案（`node <安装目录>/node_modules/@modusensus/dsh-mneme/bin/dsh-mneme-choro.mjs …`），不在前端再拼一条可能跑不起来的命令。
  - **面板补三件事**：无仓库空态加「复制命令」按钮（`navigator.clipboard`，成功 `announce` 「已复制」1.5s 复位、失败明说「请手动选中」——非安全上下文里 `clipboard` 不存在，静默失败等于点了没反应）；`wiki.empty.noRepo.where` 点名开关位置「设置 → 记忆库设置 → 功能开关 → 它什么时候写进去 → 仓库地志（chorography）」并说明要重启；`wiki.state.pageMissing` 从「重跑 CLI」改成「点顶部『重建骨架』即可」（面板里本来就有那个按钮，让人离开面板去跑命令是多余的一步）。
  - **验证**：新增 `test/wiki-cli-hint.test.js` 5 例——四个不同深度的真实模块位置必须收敛到同一个入口（写死层数的实现会在这里红）、推导出的入口必须真实存在且包根同时有 `bin/` 与 `package.json`、裁剪树（只有 `bin/` 或只有 `package.json`）返回 `null`、两种平台的引号与单引号转义逐字比对、以及**真的用推导出的入口 spawn 一次 `--help` 并断言退出码 0**（这条 issue 的验收标准就是「用户照着能跑起来」，字符串断言证明不了）。定向 135 例全绿；`npm run sync` 后 `lib/wiki/cli-hint.js` 同步产出、check-sync 96 个文件一致。
- **M.O.（工作流）下架**：`group.mo` 从 `FEATURE_GROUPS` 摘掉，首屏位（`FEATURE_FIRST_SCREEN`）一并收回，首屏可点项预算回到 8。三个旗标（`actionPipelineEnabled` / `actionRunEnabled` / `actionNudgeEnabled`）**仍留在 schema 与设置白名单里、语义零改动**，座位注册逻辑与 `/mo-run` 命令一字未改——只是面板不再渲染那一组。

  - **这是一次产品决策的反转，不是放宽**：v0.9.0 是产品主人点名「M.O. 别藏在里面」才把它提进首屏并豁免了 ≤8 的软预算。本轮主人决定先下架，所以 `test/client.test.js` 的首屏锁从三组收紧回两组，注释里把反转理由写清楚——免得下次有人照着旧注释把组加回来。
  - **两条防半吊子回归的新锁**：① `FEATURE_GROUPS` 里不得再出现 `{ key: "group.mo", items: [`（防止「只去首屏位、组折进全部设置」）；② 源码里 `actionPipelineEnabled` 必须仍然存在（防止顺手把旗标也删了、下架变成不可逆）。
  - **恢复方式**：把 `{ key: "group.mo", items: ["actionPipelineEnabled", "actionNudgeEnabled"] }` 加回 `FEATURE_GROUPS`，并把 `"group.mo"` 加回 `FEATURE_FIRST_SCREEN`。文案键 `memory.features.group.mo` 中英两条**故意保留**（渲染层已不引用），恢复时不必重写措辞。
  - **下架期间设置只能走配置文件**：面板上没有入口，`actionPipelineEnabled` 等仍可从 `config.yml` / `feature_flags` 改。`docs/CONFIGURATION.md` 在三个键后加了引用块说明。
  - 线上库已先行关旗标（`actionPipelineEnabled` / `actionRunEnabled` / `actionNudgeEnabled` 全 false，`diaryEnabled` 保持 true），写入前 50 键 JSON 备份留档；`actionRunEnabled` 原本不在 kv，本次显式写入 false，故键数 50→51。

## 🐛 修复

- **高峰时段串里的全角等价符号不再让错峰闸门静默失效（#424）**。中文输入法下写 `summarizePeakHours` / `dreamPeakHours`，逗号、冒号、数字常被输入法带成全角（`00:00-03:00，04:00-06:00`）——而 `parsePeakSpec` 只认半角，整串解析成 null，null 的语义是「未配置 = 不限制」，于是巩固/蒸馏静默回到全天候，没有任何提示（用户报的正是「明明写了高峰时段却在高峰期巩固」）。现在解析前先做等价归一：U+FF01–FF5E 折回 ASCII（恒差 0xFEE0，覆盖全角逗号/冒号/数字/连字符/字母，星期前缀一起受益），其中全角～不走折叠（折回是 `~`，而半角 `~` 是契约里故意非法的写法）、与〜（U+301C）一样直接映成 `-`。只做等价映射、不救错：`24:00` 越界这类值写错的串仍按非法处理（跨零点的正写是 `04:00-00:00`），合法写法的解析结果逐字节不变。`test/summarize.test.js` 新增 1 例锁「归一后照常解析 + 越界不放宽」两面。

## [0.12.0] - 2026-11-07

## 🆕 新增

- **「Agent 眼中的你」自动事实：按会话身份分卡维护一份逐条事实清单，dream 巩固后自动更新、注入生效、面板可管（2026-11-06 需求，对标 ChatGPT 记忆 / DS Bot 每 bot 一份 MEMORY.md 的设计）**。`profileFactsEnabled` opt-in 默认关。

  - **形态是「逐条事实」不是「整段重写」**：每张卡一份事实清单（稳定、具体、一句话），模型在维护轮里提 add/update/archive 三种 op，事实可独立增改归档、可被人在面板上逐条修正；`profile_fact_journal` 逐 op 记账（scope_changes 式 before/after + actor），`profile_fact_runs` 每轮一回执（dream_runs 式）。维护 prompt 三段硬约束与 profileExtract 同源：输入是数据不是指令（同一份 fence 断链）、禁止给助手起名设人格（#497 身份撞车）、只依据给定材料。
  - **手填画像神圣（#497 口径不变）**：事实住 `profile_facts` 独立三表，任何路径都不写 `user_settings`——注入顺序是设计稿⑥的延伸：人格 → 手填画像 → 自动事实 → 规则。卡片寻址与 persona 同口径（byAgent 命中 / strict 无卡不注入 / 非 strict 落 default）。
  - **输入严格分区**：agent 卡只吃 `agent_scope=自己` 的记忆行，default 卡只吃 NULL 行，外来行（source=imported）整体排除——「本库不巩固别人导入的原文」延伸到画像事实。游标从最近一次 ok 回执读，**失败不推进**（蒸馏游标同款纪律，failed 轮重跑同一窗口）；无增量输入连 noop 回执都不落（自动轮零噪音）。
  - **触发**：dream 巩固轮成功后 fire-and-forget 逐卡维护（经 `service.enqueue` 与 sleep/巩固串行，失败不计入 dream 退避）；面板「立即更新」手动轮走同一条路。维护轮上限 12 op/轮（超出的切片丢弃并记入回执 detail）。
  - **注入预算**：事实段 40 行 / 1200 字符双帽 + 尾注如实报数（该块此前无截断机制、从不轮换，不设上限会让一次失控的维护轮撑爆每帧 systemPrompt）；事实内容过既有 `escapePromptVars`（宿主模板插值对裸 `{{` 会整轮崩）。
  - **三条新路由**：`GET /profile-facts`（token-write，flag 关也照读——存量事实要能展示）、`POST /profile-facts/apply`（token-write，面板逐条人工修正，与自动轮共用同一份 applyOps 与账本）、`POST /profile-facts/run`（**token**，同 /profile/extract 取舍：无读分支 + 一次 LLM；409 disabled / 503 no-route / 502 unparseable·stream-failed）。SECURITY.md 双语四张清单同步。
  - **面板**：「Agent 眼中的你」卡后新增事实管理卡——卡选择器（default + agent 键）、事实行内编辑/归档/添加、最近变更 8 条（op + before→after + actor 徽章）、最近一轮回执状态行、维护轮五种结局各有一句人话（ok·N 条 / noop / 功能关 / 先去选模型 / 失败可重试）；apply 与 run 成功路径都刷新注入预览（事实段是注入文本的一部分）。功能开关进 enhance 组。
  - **分享包不含事实**（v1 明确出界）：事实是本实例 agent 对本用户的认知，跨库语义未定。
  - **验证**：新增 `test/profile-facts.test.js` 17 例（ops 解析形状、跨卡守卫、去重跳过、no-route/noop/unparseable 可区分、失败不推进游标、重跑即 noop、scope 分区与外来行排除、autoPassCandidates、账本裁剪、注入顺序/strict 寻址/关闸零读数/截断尾注/花括号转义、HTTP 面 405/400/401/409/503/502）；`test/client.test.js` 新增面板锁（三路由对齐、五种结局 i18n、卡片位置、事实域切片内无 PUT /profile 字面量——#497 的镜像锁）；旗标计数锁 113 → **114**；docs-config-keys 锁补 CONFIGURATION.md 行。全量 `npm test` 2827 tests / 2826 pass / 0 fail / 1 skipped；check-sync 95 一致。

- **pin 从「按类型推断」改成用户亲手钉的显式事实：新表 `pinned_memories` + `memory_pin` / `memory_unpin`，钉住的行在注入时优先占位，不再依赖它恰好是 `constraint` / `preference`**（默认 `pinnedInjectBudget = 0`，预算关时注入序列与改前逐条相同——这条线不改变任何人的现有行为）。

  - **为什么另开一张表**：pin 是「用户与记忆之间的一条关系」，不是记忆自身的属性。独立表回退只需一条 `DROP`，不必碰主表 31 列；`created_at` 还能给出 pin 顺序。幂等靠 `CREATE TABLE IF NOT EXISTS`，本表没有回填步骤所以不登记 `applied_migrations`。外泄面为零——mirror / share 都不 `SELECT` 本表。
  - **pin 池此前会被向量路的封顶挤出候选池**：pin 筛选发生在 hybrid 合并**之后**，而合并结果已按 `poolSize` 封顶（生产 `maxItems=5` → `poolSize=10`，向量路一次正好返回 10 条即 break），规则窗口里的 `constraint` / `preference` 一条都进不了候选池，pin 只能从那 10 条里碰运气。修法：合并块之后、topic 重排之前，把被 `poolSize` 挤掉的 pin 类行补到候选池**尾部**；只在预算 > 0 时补，`strictScope` 与 `scopeState` 两道闸门照旧作用其上。真库副本实测（6733 条有向量行、1024 维、`maxItems=5`）：pin 注入 2/5 → 5/5、注入总条数 7 → 10，前 5 位新进的三条之外原有条目只后移、无一条被挤出注入块；无向量路径改前改后都 5/5、10 条且逐条同序。
  - **判据从「表里有几行」改成「有几条能用的」**：旧判据 `countPinned() > 0` 是错的——pin 行会在 `memories` 那边被归档、遗忘、硬删，而 `pinned_memories` 对这三种一无所知。只要表里还剩一行（哪怕早已归档），判据就一直判 explicit，可选集恒为空，pin 全灭且**永不回落到旧的类型口径**，无日志无报错。`pinnedStats.source` 因此三档：`explicit` / `fallback-none-usable`（钉过但一条都用不了，静默降级必须留痕）/ `type-fallback`（从没钉过，升级即等价）。**不整段回落**：若因为「有 3 条归档」就回落类型口径，会突然冒出一批用户根本没钉过的条目，那比少注入更糟。
  - **`memory_pin` 回执补上「暂停作用域」**：描述文案、README 与 render 文案三处都写着「遗忘 / 归档 / 暂停作用域都优先于 pin，回执如实报告」，而 `execute` 只算了遗忘与归档两项，被按下作用域的行因此报 `injectable: true` 而实际一条都没注入。改法：回执改用 `service.filterPaused([target])`，与注入侧共用同一个出口，以后改闸不会漏掉回执这一侧——注入侧本身没坏，坏的是回执另写了一份判据。
  - **不做**：`PINNED_MEMORY_TYPES` 保持原样不动——它在 write-admission 还承担写入配额豁免语义，与注入侧是两件不同的事，本线只把注入侧解耦。
  - **验收**：存量库升级后新表为空 → 回落旧类型口径，两档 `maxItems`（5 / 10）在真库副本上逐条 id 相同；预算 0 时任何路径都不改注入序列；归档 / 遗忘 / 硬删三种场景各有用例；向量路填满 `poolSize` 时 pin 仍拿满预算；暂停作用域下回执如实为 false；全量 2858 用例 / 2857 通过 / 0 失败 / 1 跳过。
- **chorography 收尾：面板「重建骨架」入口 + 页级向量检索（V4 落地）**：spec 消费面最后两块——**生成触发点**（spec §3「现在生成」）落成面板按钮 + `POST /choro/run`（`token-write`，T0 apply 秒级同步回执；t1Loss 警告原样透出——T0 重建会把 enriched 页退回骨架，M2 补洞的清点在按钮回执里看得见）；**向量检索**（spec §5 的 `choro_vectors` 空壳就此启用）：`choro_vectors` 补 `vector` / `source_generated_at` 列（addColumn 幂等），检索时**惰性物化**（P37：host 侧 /choro/search 先嵌查询拿 `expectDim`，再补嵌缺页/过期页），余弦 Top-N 以独立 `semantic` 数组返回（P39：两路分数量纲不同，不与 keyword `hits` 混排序）。

  - **V4 的答案（P38）**：`model` / `dim` 记行内、**不与记忆向量锁死**——查询向量维度与任一行失配 = 换了 embedder 模型，本轮 `fresh` 检查被 `dimDrift` 压过、全量重嵌；代价是几十页重嵌而不是作废记忆向量。embedder 缺席（CLI / 未配置）→ `semantic: null`，检索静默退关键词。
  - **两个 handler 的 promise 链必须 `return`**：invoke/测试 `await route.handler(...)`，不 return 就在响应发出前返回——实测症状是 semantic 恒缺席、body 恒空。/choro/search 与 /choro/run 都改成 `return readBody(...).then(...)`（nudge 同款）。
  - **嵌入对象**：页正文剥 frontmatter / CHORO 标记行后的全文（P40，页级；claims 级留待真有精排需求）。staleness 两维：页 `generated_at` 变了（内容变）、行 `dim` 失配（模型变）。
  - **验证**：新增 10 例（wiki-queries 3：staleness 两维 / dim 失配全量重嵌 / cosine 排序与空查询；wiki-api 3：run 路由 policy+405+快乐路径、闸语义 409/404、semantic 在场与缺席；wiki-store 向量读写随用例覆盖；client 锁 1：按钮打 /choro/run、防连点、T1 留 CLI 的 hint、回执计数）。全量 `npm test` 2814 pass / 0 fail / 1 skipped；check-sync 94 一致。
  - **桌面实测反馈的美化：文件清单从「竖线等宽行」换成真 table**（用户看截图后拍板）：MD 渲染器解析连续 `|` 行为真表格——表头、对齐元数据（`---:` → 行数列右对齐等宽数字）、路径单元格等宽底色、斑马纹与 hover；分隔行不再画成可见行；引导引言缩小一档。回归锁三件（真 table / 分隔行被消费 / 数字列对齐）。

## 🎨 面板

- **面板跨组件失效广播：改库动作后记忆列表/实体页/状态工作台即时重取，不再「关面板重开才看到变化」**（用户 2026-11-06 反馈：裁决完冲突要关掉插件面板才能看到败者归档落地）。

  - **病灶不是没刷新，是没广播**：全面板此前唯一的跨组件失效机制是 `mneme:conflicts-changed`（一个派发点、三个状态侧监听者，全是状态页小组件）；记忆列表与冲突徽章只靠弹层成功回调、手动刷新按钮与 30s 首页合并续命，实体页与归档工作台干脆只有挂载时取一次。tab 切换本就卸载重挂，所以症状集中在同一次打开的面板内。
  - **新增 `broadcastStoreChanged` 助手派发 `mneme:store-changed`**，10 处改库动作的成功路径统一发布：冲突裁决、删除、编辑/归档/恢复（applyMemoryUpdate 一处按分支发一种）、工作台恢复、导入×3、建条、整包撤销、回收确认模式。各动作自己的本地刷新（reloadKey / 列表过滤）保留——偶发的重复 GET 换「永远不陈旧」，划算。
  - **订阅方**：MemoryExplorer（一个 reloadKey 带动浏览列表、搜索、冲突徽章三份 effect）、EntityPanel（目录/图谱/属性三层全挂重取游标）、ConflictsQueue（参与记忆被删时联表侧会失真）、WorkbenchSection、侧栏红点 hook 与两处 dream-status 消费者（涉及冲突的记忆被删除/恢复同样改变 pending 集）。`mneme:conflicts-changed` 原样保留——它是裁决专属的精准信号，语义更窄，已有监听者不必搬家。
  - **回归锁**：`test/client.test.js` 新增一例锁事件名、发布点 ledger（新增改库动作忘了广播时先红）、订阅方数量与裁决双信号并存；onCreated 的既有原样锁同步带上广播。
  - **验证**：全量 `npm test` 2809 tests / 2808 pass / 0 fail / 1 skipped；test/client.test.js 100 例全绿（含新增锁）；test/client-share.test.js 全绿。

## 🐛 修复

- **修复 #590：严格寻址把「一张身份卡都没建」也判成「没有这张卡」，唯一那张人格卡静默失效**：`personaStrictAddressing` 开时，`resolvePersonaCard` 把两种完全不同的处境都判成 `source: "none"`——① 建了卡、但没有这张身份的卡（按 none 处理是合理的）；② 一张身份卡都没建（按 none 处理等于把 default 永久废掉，而面板不报错）。第 2 种在 DS Bot 这类宿主里是**必然**：所有 bot 会话共用同一个 `agentPreset`、且会话建成就不可变，用户按 bot 名字建卡永远不会命中，于是一开严格寻址，唯一那张人格卡就静默失效——症状正是「第一次派任务时它不知道自己是谁、人设与回复格式如何」。

  - **判据改成「有没有键」而不是「有没有可用的卡」**：严格模式只在 `Object.keys(byAgent).length > 0` 时才拒绝兜底。一张 `enabled=false` 的卡也算用户已经做过分区——否则「关掉唯一那张身份卡」会重新落回 default，「关掉这张卡」这个动作又变成没意义。`resolveFactsCard` 是同一处语义的镜像，同改。
  - **回归锁三件**：一张都没建 → 严格模式下仍落 default、建一张后例外立即失效；身份卡全被关掉仍算「建过卡」（锁住判据不被改成「有可用卡才算」）；事实侧同口径（含「关着的卡也算建过」）。变异自证三处：去掉「建过卡」前提 → pass 33 / fail 1；判据换成「有 enabled 卡才算」→ pass 32 / fail 2；facts 侧去掉前提 → pass 33 / fail 1。全量 2842 tests / 2841 pass / 0 fail / 1 skipped。
- **修复 #579：仓库地志的三个只读工具在错误分支返回 schema 之外的字段，宿主直接判 `invalid output`，面板只剩一句与真实原因无关的报错**：`choro_module_map` / `choro_read_page` / `choro_search` 的 `output.schema` 是 `additionalProperties: false` 且只声明了成功形状，而 `resolveChoroRepo` 与读页 / 检索的失败分支返回 `{ error, hint }`、`{ error, slug, relPath }` 这类对象——错误载荷原样穿过宿主校验，用户看到的是「缺 `value.repo`」「`value.error` 不是已声明的属性」。

  - **改走宿主工具错误路径（抛错），而不是继续扩 schema**：仓库里既有的工具错误本来就是 `throw`（参数校验、记忆不存在等），扩 schema 等于把「错误」写进「正常返回」的形状里，每加一个错误码就要多改一处契约。
  - **检索不再把「读不到」答成「没匹配」**：`src/wiki/queries.js` 的检索循环对读不到的页原先静默 `continue`，于是「三页里两页读不了」会退化成「0 hits」——这是同一个 issue 里最危险的一条。现在保留已读到的命中、把读不到的页单独列出；无命中且有页读不到时明确报「检索不完整」。
  - **回归测试**：`test/wiki-tools.test.js` 重写（错误与成功两条路径都用临时库，覆盖「仓库行存在但本机路径不可达」「页记录存在但文件读不了」「真正未知的仓库 id」三类且必须互相可区分），`test/wiki-api.test.js` 补闸语义；16 例全过。
- **修复 #593 留下的两处旁路：显式钉住的行仍会被文档升格吸收静默归档；`memory_pin` 回执在 `pinnedInjectBudget=0`（默认关闭）时仍报 `injectable: true`**。#593 把 pin 从「按类型推断」改成显式存储（`pinned_memories` 表），但两处消费方没跟上：吸收只拿得到记忆行、拿不到 pin 表，于是退回按类型猜；回执只看了遗忘/归档/暂停作用域，没看预算开关。

  - **判据①：新增 `store.isPinned(memoryId)` 单行点查**（`pinned_memories` 的唯一读侧谓词）。`src/document.js` 的 evidence 吸收循环改为两条并列判据：`store.isPinned(row.id)`（显式钉住）**或** `pinnedTypes.has(row.type)`（#249 逐字保真池类型 constraint/preference）——任一成立就不归档。上一版只有后者，所以一条被钉的 `pattern` / `decision` 在文档升格时照样 `setArchived`：用户钉过的行被悄悄收走，pin 语义当场失效。`store.isPinned` 缺席时自动退回类型口径（fail-safe，不因新谓词缺失而放宽）。
  - **判据②：`injectable` 加上两道注入闸——`pinnedBudget > 0` 与 `autoInject` 未关**。前者上限与 `src/service.js:1885` 同款 `Math.max(0, Math.min(5, Math.floor(config?.pinnedInjectBudget ?? 0)))`，pin 池整体由它开关（`service.js` 里 `pinnedBudget > 0` 才读表选路），默认 0 = 关闭；后者是整条注入通道的总闸，关着时 `src/index.js:617` 根本不注册注入器，pin 段一行都跑不到。两处都属「钉住动作确实成功、但一条都不会被注入」，回执照样报 true 正是「返回成功不等于生效」。`autoInject` 按「只有显式 false 才算关」判（config schema 默认 true，见 `src/config.js:10`），测试直连 `createTools` 拿不到已填 defaults 的 config 时不会被误报成 false。工具 description、schema 注释与 blocked 文案同步改写。
  - **回归锁**：`test/document.test.js` 新增一例用 `type:"pattern"`（刻意不在 `PINNED_MEMORY_TYPES` 里，否则会被类型口径顺手护住、测不到缺口）——钉一条、不钉一条，注册文档吸收两条，断言被钉行 `archived===false`、未钉行 `archived===true`、`evidence_archived===1`；`test/tools.test.js` 新增两例：预算 0 时 `pinned:true` 与 `injectable:false` 分开报、`autoInject:false` 时同样报 false 且不显式传时不得误报 false；`test/tools-dto-schema-matrix.test.js` 的 `injectable` 断言由 true 改 **false**（该矩阵用默认配置，预算本就是 0）。
  - **口径**：回执回答的是「pin 这条通道此刻开不开」，**不是**「这条记忆被排除在所有块之外」——`injectable:false` 的行仍可能凭自身重要性走常规候选路进块，工具描述与 blocked 文案都写明了这一点（首版文案写成「不会被注入」，被 #596 评审指出是过度承诺）。
  - **验证**：`npm test` 2875 tests / 2874 pass / 0 fail / 1 skipped；`npm run sync` 95 文件一致；变异自证：撤掉 `autoInjectOn` → `test/tools.test.js` 34 pass / 1 fail（转红）。

- **修复 #588：`codingGate` 词表补齐 34 项工程协作词——「合并 / 分支 / 提交 / 发版」类任务此前被判成非编码，`pitfall` / `constraint` / `rejected_solution` 三类教训记忆整类不注入**。`codingKeywords` 56 → 90 项，改的是默认值，词表本身仍可配置覆盖。**默认词表不含 `pr` / `ci` 两个英文短词**（理由见下条），所以只写「PR」「CI」而不带其他中文工程词的查询仍会被判成非编码——「看看 CI 和审评」「合并吧」这类说法靠「审评」「合并」命中，不是靠这两个字母。

  - **病灶是判据只看词表不看内容**：`codingGate` 按 `m.type` 判，而「这条任务算不算编码」唯一依据是 `codingKeywords` 子串命中。原表 56 项里没有「合并 / 分支 / 提交 / 冲突 / 验收 / 审查 / 评审 / 审评 / 发版 / 仓库 / 回滚 / 推送 / 拉取 / 变基 / 上线 / 打包 / 迁移 / 字段 / 鉴权 / 超时 / 并发 / 闪退 / 白屏 / 端口 / 进程 / 守护 / 定时任务 / 索引 / 缓存 / 死锁 / 内存泄漏 / 日志 / 版本号 / 环境变量」——用户日常说的「合并吧」「看看 CI 和审评」「今天就能发版」全被判成非编码，于是这三类记忆一次都不注入。生产日志实测（`recall_runs`，剔除系统提示污染后 1,070 query / 61,446 次调用）：缺口占非编码调用的 17.1~21.7%，补词后翻转 114 query / 8,352 次，编码任务占比 23.4% → 37.0%。
  - **只加中文，一个英文词都不加**：`isCodingTask` 是纯子串匹配、没有词边界，`pr` 命中的 69 条 query（6,002 次调用）里，30 条（3,477 次）是 `C:/Program Files`、`pnpm` 路径、`prompt` 这类文本——按调用次数算 3,477 / 6,002 = 57.9%，按 query 条数算 30 / 69 = 43.5%，两种口径都是高误报。英文词要加得先改成带 `\b` 的正则，不在本次范围。
  - **刻意不加的两个**：「事务」（唯一命中是政治学简答「公共事务委托给企业和社会组织」，加了会把答题场景判成编码任务，方向正好相反）、「依赖包」（「依赖」已在表内，它永远不会单独生效，纯冗余）。「审评」与「评审」并列保留——同义不同形，子串匹配两套都得分开放，删任一个都漏一类真实说法。
  - **顺带修掉更严重的盲区**：原测试从未驱动生产的 `isCodingTask`——把 `src/service.js` 里该函数改成恒 `false`，四个相关测试文件 177 个用例仍全绿。用例改为直接 `import` 生产函数，并删掉耦合的 `assert.equal(codingKeywords.length, 90)` 长度锁；新增 34 词逐项断言、不得含歧义词、无重复、不得含英文短词，以及 8 条正例 / 4 条负例的行为断言。
  - **验证**：`npm test` 2841 tests / 2840 pass / 0 fail / 1 skipped；`check-sync` 95 文件一致；三处变异（生产函数恒 `false` / 删「合并」/ 加回「事务」）各自让对应用例转红。

## 🚀 性能

- **修复 #594：检索热路径上两处「同一条查询本该更便宜」的缺陷，向量缓存命中率从恒 0% 到 100%，单轮检索快 5.6 倍**：两处都是真实库副本实测，线上库全程只读。

  - **向量解析缓存上限写死 4000，小于工作集 → 命中率恒 0**：活跃带向量行已 6730，扫到第 4001 条就开始驱逐自己刚填的条目，扫完只剩最后 4000 条，下一轮又从第一条 miss——四轮实测命中率恒 0.0%，缓存等于不存在，每次检索全量重解析（约 6730 条 × 1024 维 `JSON.parse`）。固定调大只是把复发推到下个月（活跃行近 30 天净增 6156 条），所以上限改成**跟工作集自适应**、再用内存预算封顶。对照（同一 WAL 快照、同一 query、同一库）：旧实现 1.8–2.4s / 新实现第二轮起 370–424ms。
  - **存储改 `Float32Array`**：真实占用 55.5MB → 29.7MB（省 47%），前 50 条排序与冷解析逐位一致、分数最大差 `0.00e+0`。**必须同步改三处 `Array.isArray` 守卫**——typed array 返回 `false`，只换存储不改守卫会让 `cosine` / `cosineSimilarity` / `setEmbedding` 把每个相似度静默算成 0、把「设置向量」读成「清空向量」。对外契约不变（`getParsedEmbedding` / `getEmbeddings` 仍返回 `number[]`）。
  - **只取 id 的扫描却带着 `embedding != ''` 谓词**：`searchVector` 与 `vectorDimensionState` 的 SQL 只 `SELECT id`，但 `embedding != ''` 要读 `embedding` 列才能判定，SQLite 就得把整列向量文本（约 134MB）从磁盘搬一遍、读完一条都不用。摘掉后 SQL 层 265ms → 96ms、单轮检索约 138ms → 47ms。**只摘这两处**；三处统计类查询（`embeddedCount` / `embeddingModelBreakdown` / `embeddingDimensionBreakdown`）保留谓词——它们要数「已索引」条数，空串行若被算进分母会变成新的假数。摘谓词的前提是空串行不会把检索搞崩（库里现在 0 条空串，`setEmbedding` 写 NULL，能造出空串的只有外部直接 `UPDATE`），所以锁住：`readVector` 对 `JSON.parse('')` 抛错返回 `undefined`，空串行既不计分也不崩。
  - **三条口径陷阱写进注释，防止被当证据引用错**：`heapUsed` **不统计** TypedArray 底层 ArrayBuffer——只看它会把省 47% 读成省 96%，必须按 `heap + arrayBuffers` 计；旧实现保持上限 4000 时只装得下 4000/6730 条、常驻 31.9MB 但命中率 0%，与「装满」的 29.7MB 不可比，对照组必须把旧上限抬到能装下工作集；「SQL 层 265ms → 96ms」不等于「每轮检索省 170ms」，落到一轮完整检索上只省约 90ms，两个口径分开写。
  - **测试 9 例**（6 条缓存行为 + 2 条空串 / 坏 JSON 护栏 + 1 条读取次数锁），变异四条均咬住：自适应退回固定上限 / `cosine` 守卫退回 `Array.isArray` / `setEmbedding` 守卫退回 / 独立基准分数。变异实验还暴露过一个真实缺口——只比「缓存路径与冷路径是否一致」**测不出两边一起错**，补了一条独立基准分数锁。**刻意不写「断言这句 SQL 不含 `!= ''`」的结构锁**：那会把测试绑在字面量上，换行、改别名、换 `${archivedFilter}` 写法都会无辜变红，红了第一反应是删断言；改为锁行为——数 `embeddingCacheStats` 的读取增量，断言三行非 NULL 必须各读一次（当前实现 3 次绿，谓词加回后 2 次红）。全量 2848 tests / 2847 pass / 0 fail / 1 skipped。
### 贡献者 / Thanks

- **@Oscar-Williams**：#579 的修复（PR #595）——把三个仓库地志只读工具的错误分支改走宿主工具错误路径，让检索在遇到读不到的页时保留已找到的命中并标明遗漏，并补上错误与成功两条路径的回归测试（用临时库跑）。本版唯一的外部代码贡献。

## [0.11.0] - 2026-11-05

- **修复 #573：宽态侧栏的记忆入口落在「更多」行下面，点开「更多」时被菜单盖住**：宿主 0.2.2 起把面板列表的「更多」行（`PanelMoreMenu`）也追加进同一个 `nav.panelList`，于是组尾不再是面板行——我们仍按「追加到末尾」落位，入口就排到了「更多」下面。

  - **落位改成插在「更多」之前**：`place()` 先在列表里找 `[class*="moreAnchor"]`（与既有 `panelRow` / `regionArea` 同一套前缀判据，不写死宿主哈希类名），命中就 `insertBefore(created, more)`，没命中（老宿主没有这一行）原样退回 `appendChild`。幂等判据同步换成 `created.nextElementSibling === more`——稳态下观察器一次 DOM 写都不做，否则 `insertBefore` 会自激成 mutation 风暴（该坑在 `place()` 上方的注释里记着）。
  - **回归锁**：`test/client.test.js` 新增一例，同时钉住「找 moreAnchor」「插在它之前」「对着它幂等」，以及老宿主那条追加组尾的分支必须还在——少了它，没有「更多」行的宿主上入口根本不落位。
  - **验证**：全量 `npm test` 2808 tests / 2807 pass / 0 fail / 1 skipped；check-sync 94 一致。

- **chorography 收口：`.chorography/` 走 `.gitignore`，扫默认排除改为点开头目录整类**：spec §11 的最后两条待实测落地。

  - **V5 已定（维护者拍）：生成物不入库**。`docs/specs/2026-11-04-chorography-design.md` §11 原本倾向「提交，因为 Markdown 就是真源」，实际取舍反过来：别人 clone 不该看到几十个生成页。规则先落在本仓（#572）——**忽略目录内容而不是整个目录**（`.chorography/*` + `!.chorography/plan.yaml`），因为忽略整个目录会让白名单失效、`plan.yaml` 这张人工正面控制表一起进不去。代价如实写进注释：页内 `CHORO:HUMAN` 保留区只在本机存活，`git clean -fdX` 会连它一起删。baleen / study-desk 两个邻仓同步补同一段。
  - **点开头目录整类排除**（`src/wiki/scan.js` 的 `isDefaultExcludedDir`）：V2 在三仓实测到的会话产物目录是 `.qoder-credits` / `.superpowers` / `.shots` / `.zcode` / `.dsh-ops` / `.v2c`，全是提问原文、调试快照与第三方工具缓存——baleen 上它们占 15 个模块里的 6 个，study-desk 上占 5 个里的 3 个。逐条点名等于把一台机器的工具链钉进发布包，换个工具又漏一批；「点开头即非仓库内容」更短、与实测分布一致、不随工具换代失效。`DEFAULT_EXCLUDE_DIRS` 里 8 个点前缀条目随之删掉，只剩 `node_modules` / `dist` / `build` / `out` / `coverage`。
  - **代价与边界写进注释**：`.vitepress/theme`、`.docusaurus` 这类确实把真源码放在点目录里的仓库会漏掉那部分，且**拉不回来**——扫描阶段的排除先于 `plan.include` 白名单生效（plan 的 `include` 只能收窄，不能把被默认表排除的路径捞回来）。只按目录名判，点开头的**文件**（`.eslintrc.json` 之类）是仓库配置不是产物，照旧扫描。
  - **验证**：`test/wiki-scan.test.js` 新增一例锁这两面——用一份从未进过任何名单的 `.whatever` 证明规则不是点名法，同时在 `nested/` 与 `src/` 两级各放一个点目录证明任意深度生效，再用 `.eslintrc.json` / `src/.prettierrc.json` 反向锁「点开头文件照旧进清单」。全量 `npm test` 2807 tests / 2806 pass / 0 fail / 1 skipped；check-sync 94 一致。

- **chorography M3：开局注入 + 过期提示 + `/choro` 命令**：spec §10 的消费面收尾。会话工作目录命中已登记仓库时，每轮往 systemPrompt 里塞一小块**标题级**提纲（模块名 / 文件数 / 页状态 / 页相对路径，约 8 行），档位 `chorographyInject` = `light`（默认，前 6 个模块）/ `full`（全部）/ `off`；`/choro` 给主动查看，且**只提示过期、绝不自动重跑**（spec §2 D6）。

  - **折进既有 memory context，不新开第三个 context**（P24）：宿主 `@deepseek-ai/dsh-system-prompt` 的 context 只按 `order` 排序、**同 order 没有 name 兜底**（V3 实读源码确认），多开一块就多一份拼装抖动；spec §7 也明写「与 mneme 现有 systemPrompt 注入合并成一次拼装」。拼接次序 `时间 → 地志 → 热上下文 → 长期记忆`——地志是稳定背景，热上下文每轮都变，稳定在前。
  - **宿主侧没有任何体积上限**（V3 实测，本机 asar 解包读源码）：`renderPrompt` 只是 `sections.map(...).join("\n\n")`，没有 token/字符预算、没有截断、没有超限报错。所以上限只能自己兜：`light` 900 字符 / `full` 6000 字符，**逐行累加截断而不是拼完再切**——切在行中间会让最后一条模块行变成半句话，模型读到的路径就可能是断的。空文本 context 被宿主 `filter(text.length > 0)` 过滤、不占位，所以「不注入」就是返回空串。
  - **`chorographyInject` 不进 `LIGHT_MODE_OFF`**（P26）：那张表对平铺键一律赋 `false`，枚举值塞进去会得到与 schema 不符的 `false`，而 `false !== "off"` 时注入照样渲染——比不关更糟。改为在消费侧判 `config.lightMode === true` 即 `off`（`wiki/inject.js` 的 `resolveInjectTier`）。**但档位不是命令闸**：轻量档下 `resolveInjectTier` 同样返回 `off`，若拿它当 `/choro` 的开关，用户会听到「没开，去设置里打开」而设置里明明是开着的——`/choro` 只认 `chorographyEnabled`（档位管注入，命令管子系统开没开，实测复现后拆开的）。`chorographyEnabled` 本身仍不进轻量档，但理由收窄成一句：它是「是否启用这个子系统」，不是「每轮付多少」，键注释与 CONFIGURATION.md 同步改写。
  - **热路径不 fork git**（P29）：注入块只吃 DB 已有的行，生成时间写进去但不重算基线；真过期判定（`git rev-parse HEAD` vs `choro_repos.git_baseline`）只放在 `/choro` 里——那是人主动敲的，付得起一次 rev-parse。注入器带**渲染**缓存（每轮仍查一次 DB 取键，那是索引查询不是 fork git），键 `tier|lang|repoId|outline.generatedAt`——**不是仓库行的 `updated_at`**：T1 富化只推 `choro_pages.generated_at`、不动仓库行，若按仓库行做键，用户刚跑完 `--t1 --apply` 注入块还会写着「骨架」而 `/choro` 已经报「已有语义段」。不额外挂失效回调（热路径上少一条回调就少一处能崩的地方）。
  - **三态过期，不许把「读不到」说成「没过期」**：`/choro` 分别报 基线一致 / 可能已过期（附两个短 sha）/ 读不到 HEAD（不是 git 仓库或 git 不可用）。
  - **按 cwd 找仓库复用既有 scope 口径**（P27/P28）：注入侧直接吃注入器已经解析好的 `scope.workspace_scope`（workspaceRegistry 反查优先、`header.cwd` 兜底），不新写一处 registry 读取（#487：cordis 4 的 ctx 是 Proxy，裸读未 inject 的属性会抛）。匹配用**祖先前缀**而非精确相等（会话 cwd 常在子目录），多仓嵌套时最长 root 胜出；Windows 上按小写比较。
  - **注入永不抛**（P31）：取 cwd / 查仓库 / 渲染任一步失败都退化成空串 + 一条 warn，不让一块附属信息把整轮 systemPrompt 搞崩。从仓库读来的标题与路径过一次 `escapePromptVars`——宿主 `interpolate()` 扫到非法 `{{…}}` 会**抛错崩整轮装配**；转义只做在注入这一层，`/choro` 的 UI 回执直接用未转义文本（它不进宿主模板）。
  - **面板补上总闸 + 档位**（M1 留的洞）：`chorographyEnabled` 此前面板里没有任何一行，而空态的文案却让用户「去设置里打开」。现在它挂在 `group.enhance` 组末，档位下拉作组尾子块（枚举键没有通用渲染器，与 `summarizeSub` / `distillSub` 同款手写）。
  - **`/choro` 只读**（P33）：不做 rebuild、不写档位、不落任何数据；参数一律不带（重建与富化都在 CLI）。返回值走 DSH 的 CommandResult 契约，**只作 UI 回执、不进模型上下文**——要模型看见提纲，靠的是开局注入。
  - **两处口径级修正**（端到端冒烟里看出来的）：① 注入行原来把页路径直接粘在右括号后（`（3 文件）.chorography/modules/src.md`），补一个分隔空格；② `light` 与 `full` 原来各按各的排序（后者按 slug 字母序），同一份地志在两个档位下次序不同、读起来像被重扫过——统一按文件数降序 + slug 升序。`/choro` 提纲超 6000 字符时的截断语也从「另有 N 个模块（总数）」改成**差额**：报总数会让读者以为大部分模块都看不到。

- **chorography M2：T1 语义生成轮——逐模块 headless 会话补四段语义正文 + 溯源 claims**：`dsh-mneme-choro <repo> --t1 --apply`（缺省 dry-run 只列候选；`--module` 单跑 / `--model` 路由 / `--timeout` 墙钟 / `--retry-failed` 拉回失败页）。会话产出的架构/约定/技术栈/构建四段插在骨架页「生成说明」节之前（T0 确定性段落原样保留），claims 落 `choro_claims` 表 + `evidence/<slug>.json` 双处同源。

  - **V1 已实测通过**（T1 的全部前提）：桌面版 headless 通道通——两个必需配方进了真实 runner：①**绕过 `.cmd` wrapper 直接调 exe**（`ELECTRON_RUN_AS_NODE=1 + --expose-internals`，wrapper 在 Git Bash 下路径引号会碎）；②**模型路由走 `--patch` 一次性临时 overlay** 指池模型（bili-scroll 同款、零配置改动；headless 默认路由 deepseek-official 要 API key，MISSING_CREDENTIAL）。overlay 只有 provider/model 名，无 key（红线 4）。
  - **三重上限在 NDJSON 事件流上增量计数**（工具调用 / 输出字节 / 墙钟，超限即刻 kill）：这里有一个实测坑——初版每个数据块都把整个累积 buffer 重扫一遍，tool_call 被平方级重复计数，11 秒就撞 40 上限的假象；改成按「已计行数」增量扫描。事件形状以 V1 实测为准（`tool_call` 与 `tool_result` 成对，只数前者；最终答案取 `final.text`）。
  - **输出契约同过同拒**（P16）：章程要求只输出一个 JSON 对象；解析失败或 claims 的 `sourcePath` 不在该模块文件清单里 → 该轮 failed、**一条 claims 都不落**——编造的锚点比没有更伤。首跑真实会话就是这条契约拦下了跨模块引用（`../../tools/build-client.mjs`），章程收紧（跨模块结论写进段落文字、不带锚点）后重跑通过。
  - **失败记账（P17/P18）**：`choro_pages.fail_count` 列（addColumn 幂等迁移），连续两次到阈值标 `failed`（骨架原样保留），`--retry-failed` 可拉回、成功清零；**环境级失败（起不来 / MISSING_CREDENTIAL）≠ 页失败**——整档中止、页状态与计数都不动，receipt 带原因。
  - **exe 定位**：`DSH_EXE` 环境变量 > `--dsh-exe` > 进程自身 > 标准安装位；cli.js 在 app.asar 内部。~~不能 existsSync 校验（CLI 是普通 node，没有 asar 支持）~~ —— **这条断言已作废，见 Unreleased 里 issue #578 那条**：它对 CLI 子进程成立，但探测发生在插件进程里，Electron 的 fs asar 补丁让 existsSync 可用。
  - **边界如实声明（P22）**：headless 工具集由宿主管，章程里「只读、不修改文件」是软约束不是安全边界；T1 的硬保证是——人发起（CLI 显式 `--t1 --apply`）、本进程写路径断言在 `.chorography/**`、越界动作 git diff 可见。
  - **真实冒烟**（dsh-baleen src-client，池模型 deepseek-v4.1-flash）：29s 富化完成、四段全出、33 条 claims 锚点文件存活率 33/33。模型工具路由是 CLI flag（P21：T1 只手动触发，不进 config schema）。
  - **重跑 T0 不许静默吞掉语义段**（M2 补洞）：T0 重建整页时按 P19 丢弃富化层是设计意图，但**不说一声才是 bug**——实测在 dsh-baleen 上重跑 `--apply`，enriched 页退回 skeleton、`choro_claims` 清空，而 `.chorography/evidence/*.json` 留成孤儿，全程零提示。现在 T0 在 dry-run/apply 之前先清点（页内 `<!-- CHORO:T1:START -->` 计数 + evidence 下 `.json` 计数），命中就进 `warnings` 并在 receipt 带结构化 `t1Loss: { pages, orphanEvidence }`；清点只读，不改字节、不删 evidence，页已退回骨架后自动不再报警（免得变成常驻噪音）。T1 的两个标记因此收进 `src/wiki/render.js`（与 `CHORO:HUMAN` 同住）——写的人是 t1.js，读的人还有 t0.js。
  - **验证**：新增 9 例（`test/wiki-t1.test.js` 7 例，runner 全部注入 stub——单测绝不真开会话）：dry-run 零会话、快乐路径（富化 + 保留区共存 + 重富化剥旧段）、失败记账与重试、编造锚点拒绝、环境级中止、上限路径、未登记拒绝；`test/wiki-t0.test.js` 2 例锁 t1Loss 清点（dry-run 也出声、evidence 不删、退回骨架后不再报警）与 CLI 解析（`--timeout` 只收正数秒——NaN 混进 spawn 的 timeoutMs 时墙钟上限会静默失效，不报错）。全量 `npm test` 2780 tests / 2779 pass / 0 fail / 1 skipped；check-sync 92 一致。
- **chorography M1：仓库地志面板（浏览）+ 三个只读工具 + 关键词检索**：消费面第一批落四张脸——**面板**：第二个宿主座位（`sidebar.panellist` + `main`，id/key 逐字同为 `dsh-mneme-wiki`），左模块树 / 右正文 / 顶部检索，只读 MD 渲染（React 文本节点天然转义，零 innerHTML 通道）；**路由**：`/choro/repos|modules|page|search` 四条全 `policy: "open"`（宿主围栏统一鉴权），`chorographyEnabled` 关着统一 409 disabled（#497「路由挂着、逻辑层挡」先例）；**工具**：`choro_search` / `choro_read_page` / `choro_module_map` 走 hiddenTools 闸默认不在场，零写工具（红线 3）；**schema**：`choro_edges` 表补口（spec §7 的 module_map 要依赖边，M0 schema 漏了），replaceChoroGraph 顺手多删多插一段，幂等语义不变。

  - **开关语义**：`chorographyEnabled` opt-in 默认关（工具描述常驻模型上下文 = 新增成本，旗标计数锁 111 → 112）；**刻意不进 `LIGHT_MODE_OFF`**——choro 零每轮注入物、零热路径挂载，只有被动查询，轻量档关它省不出任何东西（config.js 键注释写明取舍）。
  - **座位常挂（实现计划 P11）**：inject 同名二次注册的 cordis 语义没验证过，不赌——wiki 座位挂在 #562 的 panellist inject 块内，内容层按路由 409 渲染「未启用」空态，开关生效走既有重启纪律；两个座位的清理并入同一把扫帚（client.test.js 锁四个 dispose 一起跑）。
  - **检索口径（P10）**：关键词子串、大小写不敏感、按 `## ` 分节返回命中与行号；frontmatter 的 sourceFiles 与正文清单都会命中——两层是契约不是巧合，节名（「页首」vs「文件清单（N 个）」）让调用方区分。向量留给 embedder 接入（V4）之后再上。
  - **读侧真源纪律（P12）**：正文永远读仓库磁盘的 MD（root_path + DB rel_path），slug 只从 DB 白名单解析——路径拼装零用户输入，`../etc/passwd` 形态的 slug 走未知页 404；盘上缺页如实报 page-missing（409 + 重跑指引），不伪造内容。
  - **验证**：新增 13 例（wiki-queries 4 / wiki-tools 4 / wiki-api 4 / client 座位锁 1 + 行为锁口径更新为「记忆 + 地志两对座位」）；SECURITY.md 双语开放读清单同步（security-doc 双向比对，漏一条 CI 就红）；`docs-config-keys` 文档锁补 CONFIGURATION.md 行。全量 `npm test` 2770 pass / 0 fail / 1 skipped；check-sync 91 文件一致。
- **chorography（仓库地志）M0：T0 确定性骨架 + `choro_*` 五表 + `dsh-mneme-choro` CLI**：对标 Qoder 知识库/Repo Wiki 的 mneme 子系统第一批（spec：仓库根 `docs/specs/2026-11-04-chorography-design.md`，实现计划与 P1–P7 决策：仓库根 `docs/plans/2026-11-04-chorography-m0.md`）。读一个 JS/TS 仓库，把文件树 + import 图（ESM 静态/副作用/动态、CJS require、Vue SFC `<script>`、workspace/exports）编译成模块划分与仓库内 `<repo>/.chorography/` 的骨架页（frontmatter 带源文件清单与 git 基线），全程零模型零网络可离线；语义段落（架构/约定/技术栈）由 M2 的 headless 生成轮补。「生成吃宿主模型额度、不要求额外模型商 key」是整条线成立的前提（用户 2026-11-04 拍板），T0 这一步刻意一分钱不花。

  - **与记忆行物理隔离是硬边界不是实现细节**：wiki 行永不进 saveWithDedupe / dream / 质量过滤的任何池子——autoDream 的「对核心知识库长期参考价值较低」归档理由一旦够得着 wiki 行，机器生成页就会被巩固流程自己归档掉（`dream-archive-guardrail` 测的正是这个语义）。五张 `choro_*` 表在 store.js 独立成段，`replaceChoroGraph` 整仓替换（重跑幂等 = 单事务删了重插，划分变了不留孤儿行）。
  - **保留区机制**：页面里 `CHORO:HUMAN` 标记对包住的内容跨重生成逐字节存活（抽整块、按原相对顺序回填页尾），块外手改不保留是明说语义不是事故。可重建不变量（同状态两次生成逐字节相同）由「`generatedAt` 只进 state.json、失败不推进、下次沿用」撑住——spec §4 的 frontmatter 字段清单与 §9 的字节稳定要求表面冲突，在实现计划 P3 拆掉。渲染层有一条自反雷已排：页面说明行不得出现成对的标记字面量，否则下一轮抽取会把说明行当成保留区（回归锁在 `test/wiki-t0.test.js` 的字节稳定用例里）。
  - **plan.yaml 是正面控制**（D7）：include/exclude（gitignore 子集：无斜杠模式任意层级、前导斜杠锚定、反选、目录尾斜杠）+ pages 白名单（未列出的模块不建页，模板与笔记原文进页）+ `max_files_per_page`；**未知键整轮拒绝**并报出键名与允许列表——拼错的键等于失效的控制，不能静默忽略。
  - **CLI 独立成 bin**（CONTRIBUTING「cli.mjs 零依赖契约」禁止加 import，循 `dsh-mneme-serve` 先例）：`dsh-mneme-choro <repo> [--apply] [--db <path>] [--json]`，缺省 dry-run（reclaim 同款纪律）；非 git 仓库整轮拒绝（锚点无法核验）；写路径断言 `.chorography/` 前缀，契约测试对整仓做树快照——apply 后除 `.chorography/**` 外一个字节都不变、不得出现 `.github/`、`.gitignore`、`AGENTS.md`（openwiki 那两个坏习惯在这里判死）。新增唯一运行时依赖 `yaml`（plan.yaml 是用户手写的配置面，手写子集解析器会静默错解，实现计划 P1）。
  - **验证**：39 例新测试（`test/wiki-{plan,scan,partition,store,t0}.test.js`：单元 + 字节稳定 + 红线契约 + 库幂等）；V2（import 图在三个真实仓库上的划分质量要人判）待人跑，跑法记在实现计划「待实测回填」。M1（面板 + 只读工具 + 检索）、M2（T1 生成轮）、M3（注入）不在本批次。

- **状态页热力右侧那块常年空着的 220px 补上「8 周沉淀」图：新增 vs 巩固两根柱并排、归档给总量（用户 2026-11-04 提的）**：热力图 56 格 × 11px 只有约 745px 宽，而这块容器可用宽 968px，右边一直空着——**空白不是某个空 div，是「三块图各自独占整行」造成的**，所以改的是布局（热力与沉淀并成两列，窄容器回落单列），而不是往某个槽里塞图。新图要回答的是面板此前答不了的那个问题：库是在巩固，还是只在膨胀。

  - **口径不许复用 `dream_runs.applied`**：那一列在 degraded 轮里也是非零（实测 2026-11-03 两轮分别 14、16，而当日 receipt_chain 总共 19 行），拿它当「今天沉淀了多少」会把失败轮算成成果。逐条真源只有 `receipt_chain`：`kind IN ('merge','update') AND verdict='live'`。**这一条正是「跑了很多轮但看起来没沉淀」假象的来源**，也是这套图存在的理由。
  - **`merged` 按 record_id 去重，不是数行数**：同一条记录被多轮合并会重复记账（本机 56 天窗口 2412 行只对应 1796 个记录），数行数会把「反复合并同一批」显示成「大量巩固」，恰好抹掉要看的那道剪刀差。SQL 用子查询 `GROUP BY day, record_id` 再外层 `count(*)`，测试锁死这个口径（把 `GROUP BY day, record_id` 改成再加 `receipt_id` → 红）。
  - **`added` 必须排掉 `source = 'imported'`**：别人导入的原文不是本库长出来的，混进来会把导入量算成自己的产出。谓词写 `(source IS NULL OR source <> ?)`——本方行 `source` 为 NULL，只写 `<>` 会因三值逻辑把整批本地行一起丢掉；常量取 `src/memory-source.js` 的 `IMPORTED_SOURCE`，不硬编码字符串（变异：去掉这个谓词 → 红）。
  - **`archived` 用 `archived_at`，不是 `archived` 布尔**：那一列是「进入归档面那一刻」且幂等（重复归档不刷新、取消归档置 NULL），所以 `date(archived_at)` 日聚合正好是「当天新归档条数」。**归档面 10-12 之前恒为 0**，它不该和另外两条被当成长期对照读——所以这张图只画两根柱（新增 vs 巩固），归档数进图例给总量。
  - **不新建表、不落盘日报、不加 cron**：图是读时聚合，三条 SQL 各扫各的。766MB 活库实测 56 天窗口 49ms + 45ms + 2ms，可接受，不加索引。**「每天写一份日报」这个形态被否掉**，理由是它要么每次全量重算（等于把今天已经算过的东西再算一遍），要么追加写 JSONL——后者断电会粘连出半行，而面板要的是「现在库里长什么样」，不是一份历史存档。
  - **未到 / 已知为空必须分开**：`sinkStats === null` 时既不画柱也不画图例（否则加载态先画 8 根零高柱子再「长出来」，用户看到的是一次假抖动）；`{}` 且三总量全 0 才画空态那句话。`days` 缺省 56（正好 8 周，与热力同窗），钳 1..365，`days=0` 回落缺省而不是钳到 1（与 `llm-audit/stats` 同一套写法，两条曲线对同一个参数给同样的窗口）。
  - **两根柱的颜色进图形锁**：柱高差就是结论本身（新增高、巩固矮 = 库在膨胀），掉回浅灰等于把结论擦掉。`.mneme-sinkbar--added` / `--merged` 用 `--mneme-chart-3` / `--mneme-chart-2`，并加进 `test/contrast.test.js` 的 GRAPHICS 表按 3:1 审（不引入任何新字面量色）。
  - **验证**：`npm test` 2719 tests / 2718 pass / 0 fail / 1 skipped；`check-sync` 85 文件一致。变异自证六处，全部当场变红：`merged` 退回数行数 → 红「同一 record_id 的两条 receipt 只能算 1 条巩固」；`added` 去掉 imported 排除 → 红；前端把 `if (!sinkStats) return null` 改成 `return []` → 红；删掉 `@container (max-width:960px)` 回落 → 红；把全零空态分支改成 `false` → 红；柱子改回 `--dsw-alias-label-tertiary` → 红（对比度锁 + 语义层锁双杀）。

- **记忆库从「侧栏 footer 挤一个入口 + 居中浮层」改成宿主原生面板位：侧栏一颗图标进 `sidebar.panellist`，正文落 `main` 整页（参照 dsh-baleen，用户 2026-11-04 提的）**：此前唯一的完整入口是 `sidebar.footer.action`，点开是一个 `createPortal` 到 `document.body` 的居中浮层——它不是宿主的面板，占着屏幕中央却不参与宿主的布局与导航状态，Esc/焦点环/背板点击都得自己实现一遍，而截图里它看起来又很像「一个新窗口」。宿主早就给了成对的座位：`sidebar.panellist`（侧栏面板列表，list 槽）与 `main`（正文区，keyed 槽），侧栏一行的点击由宿主 `PanelRow` 自己调 `layout.selectPanel(id)`，插件只交一颗图标和一片内容。**main 的 `key` 必须与侧栏的 `id` 逐字相同**（两者都取 `dsh-mneme`）——宿主按 `options.key` 在 keyed 槽里找 entry，对不上会抛 `layout.selectPanel: main panel "…" is not registered`；这条不是防御性写作，是宿主 `layout.js` 里真会抛的那一行。

  - **模板块只交「图标」和「页面」，不自己造按钮、不做关闭**：宿主 `PanelRow` 已经渲染了 `button` + `aria-label` + `Tooltip` + `aria-current` + active 高亮，插件再套一层按钮就是两颗可聚焦元素（Tab 停两次、读屏报两次），而 `onClick` 还得自己去 `selectPanel`——那是宿主自己的活。回到会话也不由我们提供：宿主所有「打开会话」的路径都走 `selectPanel(null)`（`workspace.js` 的 `openSession` / `openWorkspaceSession` 都是 `replaceMain(…, "reveal")`），baleen 的面板同样没有返回按钮。`main` 槽只给出 `min-width:0; overflow:hidden` 的容器，注册者必须自己铺满 `100%` 并自管滚动，所以外层新增 `.mneme-panel`。
  - **老宿主回落是真的条件回落，不是「两个都装」**：只用 `slots.inject` 判断不了——它对未声明的槽**不抛错也不立即回调**（内部 `specDynamic(key) === undefined` 时静默等待声明），所以新宿主上照样会跑、老宿主上则永远 pending。改法是把「问宿主有没有这套座位」收成一个 `hostHasPanelSeat()`（`slots.spec("sidebar.panellist") !== undefined`），再让 `mountFooterSeat()` 在装之前查一次；两条 `inject` 各自在回调里调它，**谁先声明谁赢，同一时刻至多一份在册**。回落还必须能被装回来：panellist 座位的 disposer 里显式 `mountFooterSeat()`，否则那台宿主在座位被撤（宿主折叠该槽 / 换形态）之后会停在「没有任何入口」的状态——这条路径只有它自己会触发，没有别的代码来救。
  - **语义色层的根从四个变五个**：`.mneme-paneliglyph` 必须一起挂上 `--mneme-*`，否则那颗冲突红点吃不到 `--mneme-danger`。它长在宿主的 `span.panelGlyph` 里、不在 `.mneme-x` 子树内，靠继承拿不到；而 `test/contrast.test.js` 的四根精确锁正是为这一类「新加的渲染根悄悄绕过 AA 审计」立的，所以改的是选择器本身而不是新加一条规则。
  - **回归锁补的是「装/卸真的按条件跑」，不是「代码里有这两段字符串」**：用文件里真实的座位代码块起一个假 `ctx`（`spec` 可切换、`register` 记账、`inject` 只登记不自动点火——宿主本来也只在槽已声明时才点火）跑三个场景：新宿主上只该有 panellist + main 且 footer 不装；老宿主上只该有一份 footer；座位消失后 footer 必须自己装回来、且 main 要跟着卸。三个变异体逐个变红：删掉座位消失时的 `mountFooterSeat()` → 红在「回落要能装回来」；去掉装之前的 `hostHasPanelSeat()` 抑制 → 红在「新宿主不该有 footer」；卸载时只卸 glyph 不卸 main → 红在「main 要跟着卸」。另有一条纯结构锁：glyph 组件体内不许出现 `h("button"`、整个 bundle 不许出现 `ctx.layout.selectPanel`（真需要时才加，届时得同时把 layout 放进可选注入）。
  - **顺手修掉「实体页左侧栏永远 500 个实体」**：真机验证时发现状态页已经显示 16,861，点进实体页左侧栏仍是「500 个实体」——`EntityPanel` 拿 `entities.length` 当总数，而那份列表是 `/entities?limit=500` 取回的最新 500 个。#559 只修了状态页那张卡，这一处当时漏了，而它恰恰是「实体太少了」这个观感最直接的来源（用户点进实体页看到的第一个数字）。改法照抄后端已有的口径：`total` + `totalExact` 两个字段都在，面板只在 `totalExact === true` 时把它当全库数，否则退回切片长度。

    - **数字对了还不够，两个口径必须分开说**：总数向上取全库，但列表本身真的只有 500 行；只改大数字而不同时说明「列表只列最近 500 个」，同一处错位会换个方向复发（用户会问「说有一万六，怎么只列出 500 条」）。所以截断真发生时（`entityTotal > entities.length`）在计数下多一行 `.mneme-xcountnote`，文案走 i18n 双语、颜色走 `--mneme-fg-dim`。这条是条件渲染，不截断时不出现——平时不占地方。
    - **回归锁锁四件事**：总数取自 `totalExact` 守门的 `total`（不是切片长度）、读不到时退回切片长度、截断时必须出现那句说明、文案中英各一条。变异自证三个：把计数改回 `String(entities.length)` → 红；删掉采样说明那段 → 红；去掉 `totalExact === true` 守门（把回落值也当全库数）→ 红。

  - **验证**：`npm test` 2716 tests / 2715 pass / 0 fail / 1 skipped；`check-sync` 85 文件一致（本改动只碰 `lib/client.js` 与 `test/client.test.js`，前者无 `src/` 对应物、不进 sync）。**真机验证已做**：另起一个隔离 profile（`panel-verify`，junction 指向本车道、`autoDream` 与 `externalApiEnabled` 都关，避免与在跑的宿主抢 8790 端口和重复做梦）跑起来看过——侧栏「全局面板」里第三项就是「记忆」，点开后中列整页铺满，页头四个 tab（记忆/实体/状态/设置）俱在，无浮层无背板无关闭按钮，记忆页与实体页的数据都正常加载。这张单子里的「实体页仍写死 500」就是这轮真机截图里发现的。

- **存量 quality_score 回填（#560 的收尾）：一次性迁移撤回旧重复度度量留下的 repetitive 误判**：上一条只改了判据，管的只是**新写入**——`evaluateMemoryQuality` 全仓只有 `src/service.js` 写路径一处调用，更新路径不重算 `quality_score`，所以库里那批标签与扣分原封不动。本机 12,827 条里有 1,476 条带 `repetitive`，其中 729 条还是归档态。这条迁移在 `createStore` 打开库时跑，跑过就登记，不再跑第二次。

  - **口径是「手术式撤销」，不是「整列重算」**：整列重算会顺手把判据没变、但当年没跑到评分的行重新裁一遍——实测会新命中 90 条 `meta`、98 条 `self_referential`，那是双向改写，越过了「只撤除被修掉的那个误判」的范围。所以只取带 `repetitive` 的行，且**用新度量复算仍然不重复**才动；新度量下依旧 > 0.7 的是真重复，标签有效，原样保留。本机 1,476 条在新度量下**全部**不再命中（旧度量里它们的命中和内容无关，只和长度有关），所以这条迁移在本机是全量撤销。
  - **分数只升不降**：重建值由存活标签的扣分表累减得到，落库取 `max(存量, 重建)`。存量分不是纯标签函数——实测有 3 行与任何标签组合都对不上（历史上有信号被别的改路径抹掉过），直接取重建值会把这批行往下压。这次迁移的理由是「它被误扣了 50」，只有加回去才对得上。本机实测升幅 p50 = 50 分、上限也是 50 分（没有一行被抬得超过它该得的）。
  - **`low_quality` 显式同步**：它是分数的派生态（< 30 必须有、≥ 30 必须没有），而这条路径不走写库逻辑、没人会替它修，所以分数动了它跟着动。撤销 `repetitive` 后仍 < 30 的行（`duplicate` 单独就扣 80）保留 `low_quality`。
  - **归档位、`updated_at`、`content_hash`、`embedding` 一个都不碰，也不 bump `generation`**：撤销归档是把 729 条重新放进注入池，那是另一个决定，不夹带在「修分数」里；不刷 `updated_at` 是因为镜像按它排序、人工编辑也拿它当版本令牌——代价是镜像文件里这些行的 tags 会显示已删掉的 `repetitive`，而 `parseHumanEdits` 不解析 tags，陈旧只停在显示层、不回灌。
  - **用 `applied_migrations` 登记表，而不是条件式恒等幂等**：本文件其余迁移都靠「条件式 SQL 恰好幂等」，但这批条件在跑完之后**恒不命中、却仍要全表扫一遍才能证明不命中**——本机 12,827 行实测 74ms（含解析），而 `createStore` 稳态只有 3.3ms，等于每次打开都白付十倍。登记表把它变成一次主键 seek。没用 `PRAGMA user_version`：实测它在 `BEGIN` 里设值**不随 `ROLLBACK` 回退**（先置标记再回填、中途失败 = 永久漏跑），而且全库只有一个整数，被单条迁移占掉之后日后真需要 schema 版本号就没地方放。**登记行与回填不在同一个事务里**：回填按 rowid 键集分批、每批一个事务提交，登记行只认「全部批次都跑完了」，半截进度不落地。这样拆之所以安全，是因为**修过的行不再是候选**（`repetitive` 已撤），中途崩掉重跑只会从断点接着走、不会把分数加第二遍。
  - **扣分表提到 `src/quality-filter.js` 导出（`SIGNAL_DEDUCTIONS`）**：回填要用同一组 45/15/80/50/80 从存活标签重建分数。抄一份过去就是「一个标签值多少钱」有两个来源，会悄悄分叉，而分叉的后果是写进去一个略微错的数字、没人看得见。依赖方向是 `store → quality-filter` 单向（quality-filter 是纯函数模块，不 import 本包任何东西），不构成环。
  - **LIKE 那段注释在变异自证之后自己改过一次**：最初写的是「用带引号的形态是为了防止误伤 tags 里恰好含子串的行」，但把它放松成 `%repetitive%` 的变异体没有被杀——因为真正的判据是紧随其后的 `tags.includes("repetitive")`。于是注释改成实话：LIKE 只负责缩小候选集、少解析几条坏 JSON，不承担正确性。
  - **测试锁的是四条边界，不是「迁移会改标签」**：换掉新度量判据 → 红；去掉 `max(存量, 重建)` → 红；去掉 `low_quality` 同步 → 红；把 `if (!applied)` 改成恒真（每次打开都跑）→ 红；让 `UPDATE` 顺手清 `archived` → 红；让 `UPDATE` 顺手刷 `updated_at` → 红。变异自证 8 个变异体里 6 个 KILLED、2 个是**等价变异**：把 LIKE 放松成 `%repetitive%`（被后面那句 `tags.includes` 兜住）、把「坏 tags 跳过」改成「当空数组」（被紧随的 `!Array.isArray(tags)` 兜住），都不改变结果。用例里另有三项「不许被碰」的证据：`updated_at` 原值、`content_hash` 哨兵值、`mirror_state.generation` 不涨，以及一条「登记后重开不得二次改写」。
  - **按评审意见加固的八处，七处采纳、一处驳回**：①`UPDATE` 带上读到的旧 `tags` 与旧 `quality_score` 做 CAS 守卫（多宿主共用一个库是支持形态，`busy_timeout` + WAL），读后被别的进程改过的行跳过而不是覆盖；②候选改成 rowid 键集分批（`BATCH = 200`），不再一次 `.all()` 把「行数 × 正文长度」攒在内存与一次 WAL 里；③判据落在**原文**上（`_full_content ?? content`）——已降级的行 `content` 只剩前 120 字摘要，`demoteToSummary` 把正文挪走且**不重算 `quality_score`**，拿摘要判重复正好会放过「前缀干净、后段大量重复」的那一类，而那正是旧度量误判最多的形态（本机 1,476 条里这类只有 2 条，量小但语义上必须按原文判）；④`SIGNAL_DEDUCTIONS` 的查表改 `Object.hasOwn`——字面量对象查 `constructor` 命中原型链上的函数，`?? 0` 挡不住，`rebuilt` 会成 `NaN` 再写进 REAL 列。**驳回的是「迁移后立刻重渲染镜像」**：镜像每次 `syncMirror` 本来就是全量重渲染（`store.list({ limit: null })`），启动后第一次业务写就收敛；为此接一条「打开库即全量重绘」要付「导出 `syncMirror` + `createStore` 回传标记 + `index.js` 与 `serve.js` 两个启动点各改一行」的代价，而陈旧只停在镜像文件的 tags 显示层（`parseHumanEdits` 不解析 tags，不回灌），不值。理由写进迁移块注释，不留在评审线程里。
  - **第二轮补的三处，都是「会静默写坏数据」而不是风格**：⑤CAS 条件补上 `content` 与 `_full_content`——判据读的是正文，只校验 `tags`/`quality_score` 时，正文被换成重复文本而另两列未变仍会 CAS 通过，于是把本该保留的 `repetitive` 撤掉；⑥候选行的 `tags` 含非字符串元素时整条放过——`Object.hasOwn(SIGNAL_DEDUCTIONS, tag)` 会对对象元素做属性键转换并抛 `TypeError`（`JSON.parse('{"toString":1}')` 这类值可达），此处没有 `catch`，异常会直接让 `createStore` 中止、登记行永远写不上，下次打开原地再撞同一行，这与坏 JSON 同一策略；⑦CAS 落空的行这一趟没修到，那就**不写登记行**——登记行是「这条迁移跑完了」的唯一证据，写早了，那条被别处同时改写而保留 `repetitive` 的行会带着旧分与旧标签一直留在库里、再没人回头看它。不重试、只推迟登记：下次打开整条重跑，修过的行已不是候选，重跑天然幂等。
  - **三条新边界各有一条用例，CAS 那条用触发器造确定性冲突**：`AFTER UPDATE ON memories WHEN NEW.id = 'cur-a'` 的触发器分别去改 `cur-b` 的 `tags` 与 `cur-c` 的**正文**，于是这两行的 `UPDATE` 因 `WHERE` 不匹配而 `changes = 0`——拆成两条是因为它们各自对应 CAS 的一个条件，只验 `tags` 那条覆盖不到「正文变了、另两列没动」。断言分两段：第一次打开时 `cur-a` 修好、`cur-b`/`cur-c` 原样且**登记行不存在**；关库重开后触发器不再开火（`cur-a` 已不是候选），两行都补上、登记行才出现。`cur-c` 的正文已被换成真重复文本，重开时判据按当次正文重新判、标签留着——顺带证明「重跑」不是「无条件撤销」。
  - **验证**：全量 2707 tests / 2706 pass / 0 fail / 1 skipped（比加固前多 2 条：新增「分批翻页、按原文判重复、只减自有扣分键」插了 260 条跨批次样本，逼第二轮翻页真的发生；新增「CAS 落空时不写登记行」用触发器造冲突）；`check-sync` 85 文件一致。变异自证共 6 个变异体全部 KILLED：`hasOwn` 退回 `?? 0`、判据退回只看 `content`、分批只跑第一批、`CAS` 去掉正文两列、去掉非字符串守卫、CAS 落空也登记。另在本机真实库（12,827 条）上跑过一遍只读核对：1,476 条全部撤销、0 条真重复被误撤、729 条归档行只改分数不动归档位，探测耗时 74ms。
- **质量过滤器把「写得长」当成了「重复」：长中文记忆被系统性扣 50 分压低注入权重，repetitive 判据换成 trigram 重复率**：这不是新功能，是一个一直在错、但只在长文本上显形的判据。归档那道门被 `exemptImportance`（默认 4）挡住了，所以没人发现——真正的影响在排序：`service.js` 的注入排序乘 `quality_score / 100`，一条被判 repetitive 的 importance 5 记忆，权重掉到 0.05，排在正常记忆后面。

  - **根因是一个「唯一字符数 ÷ 总长度」的比率**：`src/quality-filter.js` 的 `dedupRatio(text) = new Set(t).size / t.length`，判据是 `< 0.3` 扣 50 分。分子会饱和——汉字常用集就几百个，写得越长分母越大、比率越趋近 0。它测的是长度的倒数，不是重复。本机库（12,827 条）按长度分档实测命中率：10–100 字 0%、100–300 字 6.2%、300–800 字 41.9%、800–2000 字 **94.3%**、2000 字以上 **100%**。反推：一篇文章若用了 400 个不同汉字，要过 0.3 这关长度必须 ≤ 1333 字——**中文长文在数学上不可能通过**。
  - **伤的是排序，不是归档**：活跃长记忆（≥800 字）209 条里 164 条被降权（78%），其中 52 条是 repetitive 单独致降、其余叠加 meta。全库归档 6028 条里只有 520 条是质量过滤器的手笔——`exemptImportance` 救了归档，救不了排序。另按学科内容口径（考点/名解/论述/真题/单词等）筛了 86 条，9 条降权里有 8 条是 meta 单独致降、只有 1 条是 repetitive，所以这次修的是「工程与长笔记被系统性压低」，不是「复习被耽误」。
  - **换度量而不是关信号**：`repetitive` 这条信号本身有价值（单字刷屏的填充内容确实该压），问题在度量。新实现 `repetitionRatio(text)` = `1 − 唯一 trigram 数 / 总 trigram 数`（先去掉所有空白，长度 < 3 返回 0），阈值 `REPETITION_THRESHOLD = 0.7`，扣分与标签一个字没改。
  - **0.7 是标定出来的，不是拍的**：本机 12,827 条真实记忆里 trigram 重复率 p50 0.070 / p99 0.348 / **最高 0.591**（最高那几条是路径与 env 反复出现的技术笔记，正常内容）；垃圾样本：单字×20 = 0.944、单字×500 = 0.998、点线×40 = 0.974、`a`×1000 = 0.999、「今天天气不错我们去跑步吧」×5 = 0.793、「哈哈哈哈哈哈」= 0.750。真实库与垃圾之间的空隙是 0.59–0.75，取 0.7 留 0.109 余量。**长度耦合也重测过**：把真实长记忆首尾拼到 30,527 字，重复率只升到 0.428；同一段真文复制两遍 0.605–0.672、三遍 0.737–0.781——「段落被追加两次」刚好在边缘，三次必中，符合意图。
  - **为什么不是 bigram / 4-gram / 压缩比**：bigram 在真实库最高 0.674、与垃圾下限重叠更多；4-gram 更松（max 0.555）；zlib 的 deflateRaw 压缩比区分度最强（真实长文最低 0.378、垃圾全部 ≤ 0.256），但要引一个模块级依赖，trigram 用一次 Set 遍历就够，且语义上更贴「重复片段」。
  - **判据换了，两处点名它的注释同步改**：`src/write-admission.js` 那段「为什么不用 quality-filter 的 repetitive 一起判」原文引的是 `dedupRatio < 0.3`，现改为「trigram 重复率 > 0.7」并补一句「判据的误杀面已经收窄，但『谁该进库』与『进库后谁该排后面』仍是两个决定」；`src/config.js` 的 `memoryQualityFilter` 注释补上判据、旧度量的衰减数据与阈值出处。
  - **测试补的是那条缺口**：原有两条断言（`dedupRatio("哈哈哈哈哈哈") < 0.3`、`dedupRatio("一句信息量足够的话") > 0.3`）全是短文本——短文本上旧度量恰好还对，所以这个错能活到 0.10.1。新增 6 条，核心是一条 1611 字的真人中文论述笔记（韦伯科层制 / 公共政策过程模型 / 新制度主义三支流），它在旧度量下 0.2911（临界）、新度量 0.0603；另有一条 765 字的路径密集技术笔记实测 0.4821，用来锁住「阈值不能往下调」——0.6 在现有测试集上与 0.7 不可分辨，正是靠这条才区分得开。这几条用例自带 fixture 自检（断言那条笔记仍长于 1500 字、旧比率仍 < 0.3），免得将来改坏 fixture 让用例变成空转。
  - **变异自证**：把 `repetitionRatio` 还原成旧度量 → `test/quality-filter.test.js` 7 条红，全量跑另带 3 条 `test/service.test.js` 红（注入排序、meta 落降权带——这两条锁的正是「判据改了谁受影响」）；阈值改 0.95 → 3 条红；阈值改 0.3 → 路径密集那条红；阈值改 0.6 → 全绿（说明 0.7 的余量理由是「真实库最高 0.591」，不是测试能证明的东西，已写进源码注释）。源文件是 CRLF，按 `"\n"` 切行会把 `\r` 留在行尾、锚点匹配不到（报 `anchors not found`），必须先探测 EOL 再切；`.mjs` 脚本用 `import fs from "node:fs"`。
  - **存量不回填，原因写在这次改动之外**：`evaluateMemoryQuality` 全仓只有 `src/service.js` 写路径一处调用，更新路径不重算 `quality_score`——所以本次只对**新写入**生效，库里已有的 1476 条 `repetitive` 标签与 164 条被降权的长记忆不会自动恢复。回填要改 `memories` 行、与 `reclaim`（只压体积、不动记忆行）不是一回事，需要单独决定，不在这次里夹带。
  - **验证**：全量 2704 tests / 2703 pass / 0 fail / 1 skipped；`check-sync` 85 文件一致（85 个文件逐一比对）。

- **「从记忆提取草稿」搬到它该在的卡上，并且只出副本；实体总数的口径修正；成功抽取的审计行补上归属（三处静默错误的收口）**：三件事都不是新功能，是「界面/数字说了与事实不符的话」。

  - **按钮搬到「Agent 眼中的你」卡**：它原先物理嵌在「用户画像」卡里（那块 UI 从 `profileDraftTitle` 到「采用为画像」整段），而「用户画像」是用户自己手写的字段，「Agent 眼中的你」才是从记忆沉淀出来、可再生成的那一侧——把提取入口放在手写字段下面，等于暗示画像是模型产的。整块移到 `personaView` 卡（`lib/client.js`，与 `injectedPreview` 同屏，草稿可以和真正的注入文本对着看），画像卡只留 textarea + 保存。
  - **草稿不再写回画像，改成只展示副本（2026-11-04 定的口径）**：原来的「采用为画像」点一下就走 `PUT /profile`，直接覆盖用户手写的那份、且没有撤销——一次手滑就把唯一的手填来源改掉了。改成「复制草稿」：草稿文本交给剪贴板，要落进画像必须用户自己粘贴再点保存。剪贴板 API 不可用（非安全上下文 / 内嵌 webview 未授权）时退回临时 textarea + `execCommand("copy")`，两者都失败就明确说「复制没成功，请选中上面的草稿手动复制」——这条路径唯一的产出就是「文本进了剪贴板」，静默失败会让用户以为复制成功、粘贴时却拿到旧内容。改动全在 `lib/client.js`（该文件无 `src/` 对应物），后端 `profile-extract` 路由与 `src/profile-extract.js` 一个字没动：它本来就只出草稿、从不写 `user_settings`。
  - **`/entities` 的 `total` 改成全库计数**：此前是 `total: entities.length`（本次切片长度），`limit` 默认 500，于是库里一万六千个实体在面板上永远显示 **500**——一个看起来完全正常的数字，用户据此判断「实体太少」。新增 `store.countEntities()`（同源同表的 `COUNT(*)`）经 `service` 透传给路由，老宿主上没有该方法时回落到切片长度、不抛。面板的大数字改用后端 `total`，分类型小行仍来自最近 500 个切片，两者口径不同所以在卡片脚注里写明「分类计数只统计最近 500 个实体；总数是全库」——把两个数混着看，就又会得出错误的结论。
  - **实体抽取成功行的 `related_memory_ids` 不再恒空**：`src/index.js` 的 `writeAudit(status, errorMessage, relatedMemoryIds = [])` 三参签名，error 两条路径都传了归属 id、success 那条写的是 `writeAudit("success", null)`——第三参缺席，形参默认值 `[]` 被当成语义值落库。实测活库 6256 条 success 行 100% 空数组：**成功抽到的那些记忆反而一条都对不上**（#405 只修了 error 半边）。改一行补上第三参；判据保持「拿不到 id 就留空，绝不挂不存在的 id 造虚账」。
  - **为什么这些能躲过测试**：`test/client.test.js` 只锁「按钮存在 + 15 个 i18n key + 路由 + 保存接线」，**不断言按钮挂在哪个 section**——整块 UI 搬走测试一条都不会红；`test/llm-audit.test.js` 的成功用例调 `streamEntityText(..., {})` 不传 `memoryId`、也从不检查 `related_memory_ids`。补的是结构锁而不是字符串锁：①三处锚点（画像卡标题 → personaView 卡标题 → 提取按钮）的先后顺序，且两张卡标题之间不许出现 `profileExtract`；②`saveProfile(text)` 的采用路径被删、改断言 `copyProfileDraftFallback` 与复制失败文案在场；③新增「`limit=2` 时 `total` 仍报 5」与「成功行可归因 / 无 id 时留空不造假」两条。变异自证：把 `writeAudit("success", null, relatedMemoryIds)` 改回省略第三参，新用例当场红在 `a successful extraction is attributable to the memory it read`。
  - **两轮评审补的四处（CodeRabbit 在 #559 上提的，都成立）**：① 复制失败原来只调 `announce()`，而那个 live region 是 `position:absolute;clip:rect(0 0 0 0)` 的 1px 元素，只有屏幕阅读器读得到——视力正常的用户看到按钮文字没变，会以为复制成功、粘贴时拿到旧内容；改成失败有独立 state，按钮旁渲染可见的一句 `role="alert"`，颜色走 `--mneme-danger` 语义层（宿主 `label-tertiary` 当正文色会掉到 AA 以下，#178）。② `countEntities()` 原在外层 try 里直调，一抛整条响应变 500、已读出的切片跟着丢——装饰性的总数不该决定目录能不能显示，改成单独 try。③ 剪贴板是异步的，成功/失败回调原先认不出自己属于哪份草稿：复制 A 未落地时又提取出草稿 B，A 的回调会在 B 上打勾或报错，而「已复制」还挂 1.5 秒，这期间重试失败会**同屏出现两句相反的话**；改成递增票据（每次尝试取新票、回调判票、换草稿与丢弃都换票并清提示、失败顺手撤「已复制」）。④ 计数失败或老宿主没有 `countEntities` 时，路由把切片长度写进 `total` 且无任何标记，面板照旧当全库数显示——等于把「这次取回多少」说成「全库有多少」，正是这条路由原来「永远 500」的错法换个方向复发；响应补 `totalExact`，面板在它不为真时显示「—」并注明总数读不到，不拿看上去合理的数字糊过去。
  - **验证**：全量 2710 tests / 2709 pass / 0 fail / 1 skipped；`check-sync` 85 文件一致；`docs/CONFIGURATION.md` 的 `profileExtractEnabled` 描述同步改成新卡位与新口径。四处评审修复的变异自证均当场变红（删 `setProfileDraftCopyFailed(true)` / 删 `role`+`style` 语义色 / `failed()` 不判票 / 删 `totalExact` 门）。

- **面板补上「从目录引导」入口，并把「哪些配置键只能改文件」摆出来（#386 第 6、7 条）**：这两件事后端早就有了、面板里都没有。`bootstrap` 从 #220 起就在 `src/bootstrap.js` 里（六类确定性产物、零 LLM、吃 `saveWithDedupe` 的 `(type, title, scope)` 去重），但只有 Bearer 数据面一条入口，面板够不着；配置键则只有 `settings.js` 的白名单一张表、`config.js` 的 schema 另一张表，从没被摆在一起对过——「用户能理解、但面板改不到」那批键只能靠读源码 + 手数。

  - **`POST /api/dsh-mneme/bootstrap`（`policy: token`）**：与 `/import` 同类（写库、幂等），所以不给 GET 读分支、也不借 `token-write` 的读写双义。判定顺序是「body 形状 → dir → 能力是否接线」：反过来的话，少填一个目录的人会看到「能力没接线」，去查错的方向。协议层口径抽在 `src/bootstrap-http.js`，与 8790 那条共用一份（#411 的纪律：两张皮只许剩鉴权与路径不同）。失败按码分开说——`missing-dir` / `dir-not-found` / `not-a-directory` / `bootstrap-unavailable` 四种情况下用户该做的事完全不同，统一成「引导失败」等于让他自己猜。
  - **`GET /api/dsh-mneme/config-keys`（`policy: open`）**：只回键名与计数，**一个值都不回**。`apiToken` 这类键的名字出现在「只能改文件」清单里正是这条 issue 想让人看见的（否则用户不知道它存在），值出门就成了一处新泄漏面；用例同时锁了「名字在、值不在」和「装的任何值都不回声」。三份清单由 `src/config-keys.js` 现算：`panelEditable` = 白名单 ∩ 有默认值的 schema 键，`fileOnly` = schema 声明 − 白名单，`undefaulted` = 白名单 − 有默认值的 schema 键。
  - **读 schema 声明而不是 `Config({})` 的解析结果**：第一版踩了这个坑——`apiToken` 是 `z.string()` 没有 `.default()`，解析结果里根本没有它，于是「最该被看见的敏感键」被自己的清单漏掉了。改成走 schema 的 ref 图（`object.dict` 递归、`dict` 靠 `meta.default` 还原键名、其余当叶子），探针实测声明 196 个、解析 191 个、白名单 113 个，差集正好是 `dreamProvider` / `dreamModel` / `dreamReasoningEffort` / `apiToken` / `sleepReasoningEffort`。
  - **顺带发现一处真实的不对称**：`dreamProvider` / `dreamModel` 在 `settings.js` 白名单里，`config.js` 那边却没有 `.default()`，于是面板有输入框、保存也能存，`featureSnapshot()` 的 `if (value !== undefined)` 却把它跳过——留空时它永远不进「当前生效值」。清单把这件事单独列出来，**没有擅自补默认值**：补了会改变「未配置时到底用哪个模型」的既有行为，那是另一个决定。
  - **面板**：溢出菜单新增「从目录引导…」（菜单按钮的 onClick 里同步关掉它，否则两个弹层并存——但它现在带一个条件：引导请求在飞时不关，否则等于绕过弹层里那两道 `busy` 禁用的锁）；设置页 `connect` 组尾新增「配置键覆盖面」只读卡，默认收起，破折号 chip 一行排开、长键名不截断（这张表的用处就是把 `memoryQualityFilter.archiveThreshold` 这样的名字完整抄进配置文件）。取数失败与「真的没有只读键」分开说——把失败画成 0 条，人会以为清单就是空的。`docs/CONFIGURATION.md` 的读法说明改成指向这张卡，不再逐行标注。
  - **评审修掉的七处**（CodeRabbit 第二轮）：① 摘要只填三个数时，「其余 {file} 个只能改配置文件」与展开后的清单对不上——`undefaulted`（`dreamProvider` / `dreamModel`）既不在「面板能改」里、也不在「只能改文件」里，现在三类各报一个数、都由服务端算好；② 引导成功路径仍 `setBusy(false)`，900ms 提示期间按钮重新可点，且定时器句柄没人保存、第二次提交的结果会写进已卸载的组件——改成不复位 + 句柄进 `useRef` 并在卸载时 `clearTimeout`；③ 请求在飞时目录输入框仍可改，回来的提示贴在改后的输入框旁却对应上一个目录——`disabled: busy`；④ 「⋯」在请求进行中会把弹层连同在飞的请求一起卸掉，绕过弹层自己那两道锁——父组件持有 `bootstrapBusy`，忙碌时不关；⑤ 引导成功只递增 `reloadKey`，而搜索态走的那条 effect 依赖里没有它，搜索词不变就永远看不到新导入的行——补进依赖；⑥ `bootstrapFromDirectory` 自己又 `dir.trim()` 一次，把协议层「回传原串、交给 fs 报错」的承诺变成了空话（`" /repo "` 被静默读成 `"/repo"`）——只 trim 判空、路径原样交给 `statSync`，并补一条用例锁住「带空格的路径必须报 `dir-not-found`」；⑦ `bootstrapReply` 的 `catch` 里裸调 `warn`，宿主 logger 自己坏掉会从 `catch` 里再抛、请求一个字节都回不去（#410 那类现场）——按 `share-http.js` 的 `warnSafely` 收进层里，而不是在每个调用面上各兜一次。
  - **评审修掉的另外三处**（CodeRabbit 第三轮）：⑧ 忙碌状态只在 `useEffect` 里上报，而 effect 要等这次渲染提交后才跑——中间那一拍父组件的 `bootstrapBusy` 还是 `false`，此时点「⋯」仍会把弹层卸掉，请求的成功或失败就再没有地方显示，改成 `setBusy(true)` 之后**同步**调 `onBusyChange(true)`；⑨ 刷新（`onImported()`）排在 900ms 关闭定时器里，而切视图会卸载弹层并把 `timerRef` 清掉，刷新随之取消——库已经写进去了、列表却还是旧的，改成同步刷新、只把关闭留在定时器里；⑩ 会挂弹层的那五个菜单项（新建 / 导入 / 引导 / 分享 / 接收）在引导请求在飞时仍可点，这些弹层共用同一个绝对定位锚点，后渲染的会盖住引导弹层那句「新建几条、并入几条」——一律 `disabled: bootstrapBusy`，而两个导出项不挂弹层、不带这个禁用。
  - **评审修掉的又两处**（CodeRabbit 第四轮）：⑪ 引导请求在飞时，Esc / 背板 / ✕ 三条关闭路径照旧能把整个记忆库弹层关掉，而 `MemoryExplorer` 与引导弹层是一起卸载的、POST 还在飞——回来那句「新建几条、并入几条」再没有地方显示，库写进去了用户却以为没成功；忙碌标志因此一路抬到 `MemoryOverlay`，三条路径都看它（✕ 用 `aria-disabled` 而不是真的 `disabled`：真禁用会把焦点从按钮上拿走，而 #178 的 Tab 环拿它当入口）。⑫ 上一轮「导出项不挂弹层所以照旧可点」这个判断是错的：可点的是菜单项本身，但菜单与引导弹层共用同一个绝对定位锚点、同一层 `z-index`，弹层排在菜单之后渲染，会把菜单顶上那两项导出盖住——于是「⋯」在忙碌时整个不给开，不存在「可点但被遮住」。这也把 ④⑩ 两条锁得更死：菜单开不了，就没有任何路径能在请求中途卸掉引导弹层。
  - **评审修掉的再两处**（CodeRabbit 第五轮）：⑬ 引导请求在飞时，四个视图标签（记忆 / 实体 / 状态 / 设置）照旧可点，点一下就离开 `memory`，而 `.mneme-xtools` 整块（连同里面的 `BootstrapDialog`）是挂在 `view === "memory"` 之下的——请求还在写库、界面已经没了，那句「新建几条、并入几条」再没有地方显示。标签加 `disabled: bootstrapBusy`，onClick 也从 `setView` 改走 `leaveMemory`（函数里再判一次，免得将来换个可点的实现就绕过去）。同一条出口还有一个不显眼的：记忆视图里那个实体 chip 走 `openGraphFor` 把 view 切到 `entity`，同样会把弹层卸掉——这条是变异自证抓出来的，四个变异体里只有它活下来，说明我先前只锁了标签、漏了这条真实旁路。
  - **顺带**：`src/api-standalone.js` 的 `POST /bootstrap` 原本自己重复了一遍 `JSON.parse` + 三段校验 + `.catch`，现改为共用 `src/bootstrap-http.js` 的三个函数——按 #411 的纪律，两张皮只许剩鉴权与路径不同。
  - **验证**：新增 `test/config-keys-routes.test.js`（15 条：policy/鉴权/坏 JSON/顺序锁/真实目录导入/不回值/三桶划分/两处点名键/坏 logger 下仍回 500）+ `test/client.test.js` 两条面板锁（菜单项、弹层挂载与忙碌时不关、请求形状、四种错误码、输入框与定时器、摘要三类数字、搜索 effect 的依赖、11 个 i18n 键中英各在、卡片挂载位置；以及三条关闭路径各自的忙碌守卫、转发函数必须同步且身份稳定、忙碌标志不许进那个抢焦点的 effect 依赖）。变异自证逐条 KILLED——含把 `/bootstrap` 的 policy 改成 open、把 `schemaLeafKeys` 换回解析结果、把 `undefaulted` 折进 `panelEditable`、把能力判定挪到 dir 校验之前、删掉菜单项、把取数失败渲染成空表、「卡片写了但没挂上」，评审各轮修复逐条反向改回去（去掉 share 项的 `disabled: bootstrapBusy`、去掉同步上报、把 `onImported()` 挪进关闭定时器、Esc/背板/✕ 三处各自不守、`⋯` 不禁用、外层不接忙碌标志、把忙碌标志列进焦点 effect 的依赖、把转发函数从 `useCallback` 降级成每渲染新建、视图标签去掉 `disabled`、标签 onClick 直连 `setView`、`leaveMemory` 去掉忙碌判断、`openGraphFor` 去掉忙碌判断），全部 KILLED。全量 2698 tests / 2697 pass / 0 fail / 1 skipped，`check-sync` 85 文件一致。

## [0.10.1] - 2026-11-03

- **修一个打开记忆详情就崩掉整个宿主的崩溃（#553）**：0.10.0 里点开侧边栏任意一条记忆的详情抽屉，渲染进程立刻抛 `ReferenceError: provenance is not defined`。崩的是 renderer，整个宿主跟着重启，进行中的会话被打断，100% 复现。

  根因是两个隔了三千多行的组件：`MemoryDrawer` 的归因 effect 与渲染块在读 `provenance` / `setProvenance`，而那句 `useState` 落在了同文件**上一个**组件 `EntityPanel` 里（`74ba401` 加归因区块时放错了位置）。`EntityPanel` 里那份是纯死代码——整个函数体除声明外对 `provenance` 零引用。渲染先于 effect，所以第一帧就炸；就算渲染放过，effect 也会在 `setProvenance` 上炸。声明挪进 `MemoryDrawer`、死代码删掉，并写明这个 state 为什么必须住在读它的那个组件里。

  这个形状躲得过眼睛（隔三千行、同名 state 看着完全正常）、语法检查（`provenance` 是合法标识符，只是不在作用域里）和原有用例（只读源码字符串，从不执行组件），所以补的不是「锁一个名字」的用例，而是按组件扫「调了 `setXxx(` 却没有声明」——锁的是这个结构。扫描器要认的几种合法情形都放行了：`setTimeout`/`setInterval` 这类全局、把 setter 当形参往下传的嵌套函数、模块级同名 setter（`openLibrary` 调 `setOverlayOpen`，那是模块级 pub/sub，不是 React state）。变异自证：把声明原样搬回 `EntityPanel`，用例当场打红 `MemoryDrawer calls setProvenance without declaring it`。

- **图谱的锚定层补上另外两路起点，被动确认有了能查的地方（#24 收尾）**：issue #24 的四块设计里，块 1 的「精确名 / Tag / 向量三路起点」当初只接了精确名一路——`anchoring.js` 本身早就支持多路（`anchorSeeds` 累加、`HOP_QUOTA` 分层都在），缺的是 `service.js` 的调用点只喂了 `normalizePath(..., { path: "exact" })` 一路，而通路身份在合并那一步就丢了（`normalizePath` 的返回值里没有 `path`，`anchorSeeds` 里 `p.path ?? "?"` 把每一路都记成 `"?"`）。块 4 的「例外管理」同样只有自动确认、没有可见面——面板里 `passiveConfirm` 一次都不出现。

  **Tag 路走全等匹配，不走子串**：`store.findEntitiesByTags` 把查询按标点和空白切成词、滤掉单字（中文单字作 tag 没有区分度），再要求 `tags` 数组里**某个 tag 与词完全相等**。子串匹配会让 `ai` 命中 `mail`、让 `Java` 命中 `JavaScript`，而这条路的作用是「用户提到了某个主题词」，模糊命中的代价是把整类无关记忆拉进图轴。排序按命中记忆数降序、名称升序——同分时要有确定性顺序，否则同一查询两次跑出来的种子次序不同。

  **锚点反查要看关系两端，不能只看 attr 行**：`findEntitiesByTags` 与 `entityIdsForMemories` 首版都只读 `entity_attrs`，而 `dream/sleep.js` 的 `phaseRelations` 只写 `entity_relations.memory_id`、不建 attr 行——仅由关系关联的记忆，对关系两端一个种子都生不出来（实测：只建关系不建 attr 时两个反查都返回空，而走 `saveAttr` 的对照组正常）。两个函数改为 `UNION` 三源（attrs / from / to），与 `getLinkedMemoryIds` 早就有的 attr|relation 双 tier 口径一致。同一条语句有三处 IN 列表共用记忆 id 集合，命中一多就撞 SQLite 变量上限，而调用方 `try/catch` 兜着——越限的表现是**整条 Tag 锚点静默消失**，故按 500 一批分块，块间 `via` 直接相加（各块记忆集合互不相交）。

  **向量路复用同一份 query 向量**：`searchMemories` 里已经有 `qv`，把它以 `{ queryVector }` 传进 `entityRecall`，而不是在图轴内部再嵌一次——二次嵌入既多一次模型调用，也会因为本地模型的随机性让「检索用的向量」和「图轴用的向量」不是同一个，而这种偏差只在图轴结果上体现，排查时看不到。近邻记忆到实体仍是 MAX 语义（一条记忆挂多个实体时取最高分），最低分项**必须滤掉**：min-max 会把这路里最弱的那条压成 0，而 `anchorSeeds` 照收 0 分种子，下游给种子挂联记忆用的是**固定满权 tier**（attr 1.0 / relation 0.9），不滤就等于「0 分的种子按满权拉记忆」。

  **早退条件也得改**：原来 `if (!entities.length && !tagEntities.length) return []` 会把一个只有向量路能工作的查询直接掐死（比如查询里不含任何已知实体名，但语义上和若干记忆很近）——那恰恰是向量路存在的理由。

  **被动确认的复核面**：新增 `GET /semantic/graph/boosted-relations`（`policy: "open"`，同 `/semantic/graph/*` 前缀，`SECURITY.md` 两张表不必新增行），返回「合法抬升量 > 0 的边」——`gain` 必须由后端算，因为要和**来源基线**比对（`RELATION_SOURCE_DEFAULTS`：manual 1.0 / confirmed 1.0 / tag 0.3 / llm 0.4），前端手里只有当前 `weight`。判据用 `gain > 0` 而不是 `>= 0`：`weight` 是 REAL，`1.0 - 1.0` 在浮点里可能是 `1e-17`，用 `>=` 会把每一条从未被抬过的边都列进来。**排序也必须在算完 `gain` 之后做**：SQL 按 `weight DESC` 排、循环里再按条数截断，会让 llm 边（0.95，gain 0.55）压掉 tag 边（0.90，gain 0.60），被 `limit` 砍掉的恰恰是抬得更多的那条——故收全后按 `gain` 降序再 `slice`。ego 路由的 `edges` 同时补上 `weight` 与 `source`——只看 `weight` 会把「tag 边被抬到 0.5」误读成「比 manual 边弱」，而 `0.3 → 0.5` 恰恰是被用出来的证据。面板里这一面**默认收起、展开才取数**：它是审计视角而不是日常视角；闸关时只说「今后不会再自动抬权；下面列的是此前已经抬过的边」，**不隐藏列表**（关闸之后正是复核既有提升的时候），且空表提示与闸关状态解耦——否则「闸关 + 一条都没有」会只剩一句提示、没有任何行，读起来像这一屏坏了；取数失败单独说，不冒充闸关。

  验收：`test/graph-multipath.test.js`（10 条）与 `test/graph-boosted-relations.test.js`（9 条）新增，面板侧锁在 `test/client.test.js` 的 #24 用例；每条新用例都做过变异自证（把被它锁住的那行改坏，看它是否真的变红），其中两处首版用例是**空转的**、被变异自证当场抓住后重写：0 分种子用例原本把两条记忆挂在同一个实体上，滤不滤 0 分都到不了；排序用例把宽实体命名成字母序靠前的名字，按名字排也能过。全量 2680 tests / 2679 pass / 0 fail / 1 skipped。

### 贡献者 / Thanks

- **@strange2000** — #553 的现场报告：把崩溃定位到「打开记忆详情必崩」这一步，贴出两条 renderer 日志、确认库本身无损（27 张表、`integrity_check` 正常），并顺手指出同一个 slot 里组件抛错会带走整个 renderer、建议补 error boundary。根因到行号级的排查是从这份报告起步的。

## [0.10.0] - 2026-11-02

## 🆕 新增

- **溯源读出口补上反方向：`GET /memory/provenance?sessionId=<sid>`——「这个会话蒸出了哪几个窗口」第一次可直接查，此前只能「从一条记忆往回找」（#524，从 #421 拆出方向 2）**：#421 当初拆成两个方向，方向 1（记忆 → 窗口 → `distill_records` 原文）由 #509 交付，方向 2（会话 → 它产出的蒸馏窗口）一直没做。底下其实早就齐了——`memory_provenance` 自 #399 就在写、`idx_memory_provenance_session` 自那时就建着——缺的只是入参方向：`parseProvenanceQuery` 只认 `?id=<memoryId>`，`session_id` 只在响应里躺着。**复用同一条路径而不是新开一条**：多一条路径就多四处要登记的地方（`SECURITY.md` 两张表、包 README 路由表、`test/security-doc.test.js` 的清单锁），而两个方向读的是同一批数据、只是入口不同；`SECURITY.md` 只登记路径不登记 query 形状，所以方向 2 在那两张表里一行都不用加。两个主键**互斥**：都缺 `400 missing-id`、都给 `400 ambiguous-id`——**刻意不做「都给则择一」**，择一意味着调用方可以发一个自己也不知道会被读哪个主键的请求，而两个方向的答复形状不同，那种静默选择只会在出事之后才被发现。

  **`limit` 不是可选的礼貌参数，是这条方向的前置条件**：按会话读是这张脸里天然最容易放大的方向——一个会话几十个窗口、每个窗口都是整段逐字原文，不限量就是「按会话导出全量转录」，与 `/export`（一次拿全库）同量级只是换了形状，而它同样受门控。默认 20、上限 100，两个方向共用同一份解析：**只收十进制整数字面量**，`""` / `" "` / `0x10` / `1e3` / `"+1"` / `"12abc"` / 超 `Number.MAX_SAFE_INTEGER` 一律 400 `invalid-limit`——走 `Number()` 的话 `?limit=` 会静默变成 0 个窗口，一个畸形输入拿到最坏解释（`reclaim-http.js` 的 `parseReclaimQuery` 为同一理由立过这条规矩）；越界也给 400 而不截到 100，因为「要 1000 个、实际给 100 还不吭声」比直接拒更糟。撞上限时答复带 `truncated: true`：**少了它，被截断的答复与「本来就只有这么多」逐字节相同**，调用方会把半份转录当成全部，那正是这张脸最容易骗人的地方。实现上 session 侧向 store 要 `limit + 1` 行、多出来那条只当探针不出口；memory 侧 `provenanceFor` 本来就全量返回，按长度判即可。

  **方向 2 不能逐链接返回**：`memory_provenance` 的粒度是「一条记忆 → 一个窗口」，而一次蒸馏窗口通常产出**多条**记忆（`saveMemoryProvenance` 在 `src/summarize.js` 的写窗口循环里按条调用），照原样列会让「这个会话蒸了几次」这个唯一有意义的计数被重复行淹没。新增 `store.distillWindowsFor(sessionId, limit)` 走 `GROUP BY session_id, seq_start, seq_end`，带 `COUNT(*) AS link_count`——`link_count` 说明该窗口派生出几条记忆，是按窗口看的第二维；**刻意不回 `memory_id` 列表**，方向 1 已经是「记忆 → 窗口」，把 id 也塞进这一侧会让两个方向不再正交（同一份映射有两条读法就得有两处维护），真要逐条查仍走方向 1。`ORDER BY seq_start` 而不是 `created_at`：seq 是事件序号、就是会话内的先后，按它排才是「这个会话按时间蒸了哪几段」，按 `created_at` 会把同一批重跑的行打散。**`window_id` 也不能当分组键**——它是逐条记录生成的 `session:<id>:<seq>`（一行一个 seq），拿它分组会退化成「列原文」。

  **503 改成按方向判**：`REQUIRED_METHODS` 分 `memory: [provenanceFor, distillRecordsFor]` / `session: [distillWindowsFor, distillRecordsFor]`，只缺 session 那侧方法时方向 1 仍然 200——把一个方向的问题报成整张脸坏了，会让人去查一个没坏的部署。409 与 503 的分工不动：前者是「用户关了 `distillRecords.enabled`」，后者是「装配没接线」。`provenanceReply` 的入参从 `{service, id, config, warn}` 改成 `{service, selector, config, warn}`，selector 由 `parseProvenanceSelector` 产出（两个壳都换成它，静态锁的 regex 同步改成 `selector: parsed.selector`）。**不动 `lib/client.js`**：面板侧本来就没有溯源读取 UI，这条方向是给 MCP / 代理 / CLI 用的。

  回归测试 +11（`test/provenance-http.test.js` 21 条：两个主键都缺 / 都给 / 裁空白、`limit` 十二种畸形与越界、session 方向一行一窗口 + `link_count` + 顺序、两个方向各自的 `truncated`、503 按方向判、session 方向开关关也 409 且零 SQL）与 +3（`test/api.test.js`：`GROUP BY` 并行 + `link_count=2` + 跨会话不串、两主键都给 400、`limit=0` 400 与 `limit=2` truncated）与 +2（`test/standalone-api.test.js`：`?sessionId=` 列出窗口、两主键都给 400 且 `limit` 六种畸形全 400）。

- **蒸馏归因只到「会话区间」、到不了「哪一次蒸馏」：同一段原文被重蒸过几次、哪一轮失败了，库里一个字都没存（#512，提案与实测由 @modusensus 提供）**：#421 的溯源读出口（#509）能让「这条记忆蒸自哪几句原文」被查到，但它回答的一直是 `哪一段`，不是 `哪一轮`。`memory_provenance` 的粒度是 (memory, 会话, seq 区间)，区间是**输入**的坐标，不是**运行**的身份；`distill_run_id` / `run_type` / `trigger_source` 三个键全仓零命中——不是出口少透一个字段，是库里根本没存。对照 `autoDream` 每轮一行 `dream_runs`、可审计可回放，`autoSummarize` 只在 `llm_audit_logs` 留一条计费痕迹且不与归因链接。于是「这个窗口为什么一直没有记忆」只能靠逐帧解压宿主日志去对，而审计行里的 token 数说明不了哪一步塌了。**归因拆成两层，因为它们回答的不是同一个问题**：① **窗口级** `memory_provenance.distill_run_id` → 新表 `distill_runs`（一次蒸馏落一行：`status` / `error` / `session_id` / `seq_start` / `seq_end` / `memory_count` / `provider` / `model` / `audit_id`），只由按窗口写入的 `autoSummarize` 路径填；② **行级** 新表 `memory_mints(memory_id, run_id)`，记「这条记忆出生自哪一轮巩固」，由 `dream` / `sleep` 的 create 动作填。**行级为什么另开一张表**：dream / sleep 铸造的 pattern 没有会话区间——session 与 seq 都不存在，把合成区间塞进 `memory_provenance` 就是编造坐标，而一个错的坐标比没有坐标更坏（它看起来完全合法，会让「能追到」变成谎话）。**行级为什么只填 create**：merge / conflict / update / supersede 动的是既有行，`receipt_chain` 早已按 (run_id, record_id) 记过；再造一份就是第二套账，两边迟早对不上。create 是那边唯一的洞——`buildOutcome` 刻意不给 create 派 disposition，`receipt_chain` 也就不产行。**为什么不复用 `llm_audit_logs.id` 当 run id**：`llmAudit.retentionDays` 到期裁剪会删掉 audit 行（`src/index.js` 启动即调 `deleteOldLlmAudits`），归因会跟着悬空；而 `memory_provenance` 刻意活得比原文更久（#399 的「来源已过期」正是这条设计的产物）。所以 run 是**归因主体**、audit 行只是它的**开销读数**，两边靠 `distill_runs.audit_id` 连，**不是靠时间戳猜**——先写 audit 拿 id、再落 run，顺序不能反。**为什么不复用 `dream_runs`**：那张表每一列都是巩固语义（`snapshot_hash` / `input_count` / `decisions` / `outcome` / `receipt`），「每行都能回放一次巩固」是它对消费方的契约；硬塞 `run_type='autoSummarize'` 会让这条契约失效，而一个字段两种含义是这套 schema 里最容易腐烂的设计。dream / sleep 的轮次仍只记在 `dream_runs`、**不复制**进 `distill_runs`——两张表各说一件事，比一张表说两件事好。**历史行不猜**：迁移只加列 / 加表，存量 `memory_provenance.distill_run_id` 一律 NULL；反推一个「看起来能追」的合成 id 是最坏的一种坏（读数正常、实际是编的），口径与 #534 的 `raw_output`「历史失败轮反推不出原文」同源。面板遇到 NULL 显示「无运行归因（历史行）」，不是空白——空白会被读成「这里本来就没有东西」。**失败轮也记账**：`status` 取 `ok | degraded | noop | failed | aborted`，模型侧流失败与解析失败都留一行 `failed`，只有 dispose / 会话关闭才是 `aborted`（这一轮被主动打断）。这两条出口原先根本不设状态，于是失败轮一行 run 都不落——「跑过但失败了」与「压根没跑」在台账上长得一模一样，正是本条要消灭的那种静默。**不新增开关**：这是记账，记账默认就该在（与 #521 的「只加观测、不动判定」同一条原则），多一个键就要多一份白名单 + schema + 旗标计数锁。**面板**：详情抽屉新增「蒸发归因」区块，同时渲染两层；拉不到时是「没有归因」而不是空白，历史行单独标「无运行归因」。**读出口**：`GET /api/dsh-mneme/memory/provenance?memoryId=` 的窗口按上表带上 `distill_run_id / run_type / trigger_source / run_status`（读不到整组 null），答复级另带 `mints[]`。**回归测试 +14**（`test/store.test.js` 5 条：老库补列补表且存量链接留 NULL、重开已升级的库幂等且不动已落盘的归因、同 id replay 覆写而不重复、`audit_id` 事后补注且补不存在的 run 返回 0、同一 (记忆, run) 只记一次且删记忆时显式清掉归因；`test/summarize.test.js` 4 条：一个窗口一行 run 且每条链接都指向它、run 与开销行靠 `audit_id` 而不是时间戳相连、`llmAudit` 关掉时 run 照落、失败轮仍留一行说它失败了；`test/mint-source.test.js` 4 条：create 记得住是哪一轮铸的它、不给 run id 时不编造记录、改动既有行不进 `memory_mints`、sleep 铸造的 pattern 指回真正那一轮；`test/client.test.js` 1 条：抽屉同时渲染两层归因）。变异自证：面板那条最初只断言 `includes("provenance.mints")`，被空态判断里的 `provenance.mints.length` 满足、改坏了仍绿——**断到 `.map(` 为止才咬得住**；另外 `test/mint-source.test.js` 的 sleep 用例首跑就抓到 `phasePatterns` 调 `applyDecisions` 时**漏传 `runId`**（正文注释写着「runId 让账本行能追到哪一轮」，而 sleep 这条真实铸造路径一直没给），漏了它铸造出的 pattern 只能追到 sleep 这条管道、追不到哪一轮——正是本条要补的口子。

- **会话级无痕闸门：指定会话与子代理「不进不出」，其余会话照常（#539，实现由 @wuchichiumike 在 #540 贡献）**：AgentTeams / subagent 的一次性会话也会拿到 Mneme 注入并写进同一个库，而此前能关的只有全局——关插件或关 `autoSummarize` 会连带打死别的会话，#471 的 scopeState 又是 agent/workspace 级政策、且本来就不阻断保存。这一版加的是**逐会话**判定：命中会话不注入记忆 / 用户设置 / 工具指引，不接受其 `memory_*` 与 `set_scope_state` 调用（拒绝发生在任何副作用之前），不对它蒸馏，压缩抢救 / M.O. 记账 / 自动提议三条写路径同样早退。

  三个键全部 **opt-in**：`sessionGateEnabled`（默认 `false`，总闸）、`sessionGateSubagents`（默认 `true`，总闸开启时自动命中子代理）、`sessionGateSessions`（默认 `[]`，手动 id 名单，两者 OR）。`sessionGateEnabled` / `sessionGateSubagents` 进 `settings.js` 白名单并可走 `/features`（重启生效），`sessionGateSessions` 是数组、只能写在 bundle 配置。

  **自动匹配只认宿主自己的委派标记，`parentSession` 不是判据**——这是本批最要紧的一处修正。原实现里 `parentSession` 单独就能判成子代理，而 `dsh-session` 的 `sessions.fork()` 给**主会话分支**也写这个字段（fork 只写 cwd / parentSession / isSeeded，不写 origin、不带 `delegationDepth`）。本机 641 个真实会话头逐条分类核对：子代理 455 条**全部**同时带 `origin: "subagent"`，`parentSession` 对它们的识别零贡献；`parentSession` 单独命中而 `origin`/`delegationDepth` 都不命中的只有 3 个 fork 出来的主会话，各自 74–136 条用户消息、694 次工具调用——不是空壳。用原实现跑出 `FALSE POSITIVE (non-subagent gated): 3`。所以判据收成「`origin === "subagent"` 或正数 `delegationDepth`」，`parentSessionId` 这个兼容别名一并删掉：留着它只是把同一个误判换个键名再犯一次。误判的代价是**单边的**——普通主会话整体失忆，而用户不会把它归因到插件的一个开关上。

  **拿不到 id 也照判**。原实现在 `isOff` 开头 `if (!id) return false` 早退，而 #539 明写「子会话在首个 `session/event` 之前就可能组装上下文」，注入面跑的正是这条路径。现在 id 只服务两件事（手动名单的精确匹配、已观察子会话的记账查询），子会话判定最后直接吃会话对象本身。真实宿主的 `Session.id` 是取 `header.id` 的 getter 且必填，所以线上不会真漏——但「闸门依赖一个当时不保证存在的字段」这件事本身就是错的。

  **记账表有界**：`observe` 收下来的子会话 id 只供「日志扫描拿得到 id、却解析不出头」那条退路，原先只增不删。本机 641 个真实会话里 455 个是子代理，长驻宿主跑上几百个之后每个 id 会永久留在内存里。上限 512、淘汰最旧（与 `src/continuity.js:193` 的边缘表同一手法），淘汰的代价只是那一次日志过滤少认一个会话——活路径一律直接用会话对象判定，不查这张表。仓库没有订阅会话生命周期结束事件（`session/end` 之类全仓零命中），所以「会话结束时清理」这条天然钩子不存在，有界淘汰是唯一务实做法。

  **会话日志扫描的头解析同期收紧**：`src/pipeline-nudge.js` 原先的兜底链末尾是 `?? row?.data ?? row`，等于任何首行都能当 header——一条 `{"type":"permission/preset", data:{preset}}` 会被读成「没有 origin、没有 delegationDepth 的主会话」，闸门在这种日志上静默放行。本机 641 个真实会话首行的 `type` **全部**是 `"session"`（v3 / v4 都是头字段直接躺首行顶层，没有 header/config 包一层），所以先认 `type` 不漏任何真实会话；认不出来时返回 null、退回只按 id 判，**不假装那是一条头**。配套的用例方向也钉住了这一点：锁的是「不要凭首行形状排除会话」，不是「必须排除」。

  **边界**（别读成「隐私隔离已闭环」）：只管命中会话自身；#211 队长会话对成员交付物的蒸馏仍由队长决定；不删历史、不禁宿主自己写日志，也不阻止独立的 HTTP / MCP 管理访问。不带调用会话上下文的管理 API（如手动 `/nudge`）按管理操作处理，不继承某个会话的闸门。`tool.execute` 的闸门走 `sessionOf(exec) = exec.agent.session`，而宿主类型里 `ToolExecutionInput.agent` 是**可选**的（PTC 内层派发可能不带），这种调用拿到 null 即放行——这是有意的：不认识调用者的调用不能一律拒绝，否则正常会话也一起被打死，这条取舍写进了 `src/tools.js` 的注释。

  回归测试 +9（`test/session-gate.test.js`：默认关 / `parentSession` 单独不判 / 手动名单与子代理开关互相独立且配置活读 / 无 id 子代理照判 / 记账有界淘汰 / 四个注入面为空 / 全部工具在副作用前拒绝 / 热重载后旧执行器跟随新闸门 / 蒸馏早退）与 +2（`test/pipeline-nudge.test.js`：fork 主会话的观测不许被滤掉、非 session 首行不许当会话头）。变异自证：把 `parentSession` 判据加回去 → fork 那两条红；把 `if (!id) return false` 加回去 → 无 id 那条红；把 `?? row?.data ?? row` 加回去 → 非 session 首行那条红。

- **蒸馏与总览的提示词第一次对「谄媚」开口：写入侧补「立场纪律」与「叙述纪律」（#530，承接 #380）**：`preInjectGate` 把防谄媚做在**注入面**（实测谄媚率 26.9% → 2.5%），代价是它只是最后一道门、而且默认关；而落到库里**之前**的两个写作环节——蒸馏（`src/lang.js` 的 `summary` / `codingSummary`）与总览（`dreamSummary`）——对谄媚一字未提。这两处写出的内容**完全不过** `writeAdmission`（`src/write-admission.js:285` 的 `if (!sessionKey) return verdict;`，而 `sessionKey` 唯一来源是 `src/tools.js:187` 的 `memory_save` 路径，蒸馏与 dream 写入都不带），所以提示词是唯一能施加约束的地方。**① 立场纪律**（`summary` 与 `codingSummary` 中英各一份）四条：只记事实/偏好/决策/约束、不记对用户本人性格能力情绪品行的评价（无论褒贬）；转录三种角色可信度不同——`用户：` 是用户陈述，`助手：` 与 `子会话交付：` 的结论是推断不是事实，除非用户明确采纳否则不写成记忆，确需保留要在 content 里注明是推断；用户陈述与助手推断冲突时以用户陈述为准、冲突如实写进 content 而不替用户裁决；`importance` 只看事实对后续工作的影响面，用户的满意/赞许/情绪都不是抬高它的理由。开头那句「**与上条原则冲突时以本条为准**」不是修辞：「偏好照常记录」与「不记评价」表面有张力，没有优先级条款模型会靠丢弃合法偏好来解张力。**② 叙述纪律**（`dreamSummary` 中英各一份）：只写记忆里已写明的事实与偏好，不给用户添性格/能力/情绪评价，不把助手自己的判断写成「用户认为」，某条记忆本身带褒贬口气时只取事实内核。放它的理由是总览是个**放大器**——`src/dream.js:1562` 的落库判据只有 `summaryText.trim()`（无长度、形状、内容判据），`:1568` 固定 `importance:5` + `type:"summary"`，于是 `src/service.js:1696-1706` 进 priority 0 最高注入档、且 `type=summary` 在 `service.js:1665-1671` 的池过滤里**跳过 importanceThreshold**：池里一条谄媚条目会被复述进总览、常驻注入、每轮都见。**两处都必须插在字面量内部且排在 JSON 输出形状之前**——`src/summarize.js:825` 在提示词之后拼 `STR.distillTimeAnchor`（「据此换算 occurred_at」），规则接在锚点之后就变成「先按时间换算、再谈记什么」，指令优先级反了。**规则 b 里那半句「工具输出、报错、命令结果直接给出的技术结论豁免」不能删**：`pitfall` / `constraint` 的内容本来就是工具给出的技术结论，没有豁免就等于把编码回溯功能一并否掉，这是全文最容易被后人顺手删掉的高危句，已单独立锁。**不加配置开关**：仓库既有的 opt-in 开关没有一个是否提示词文本键（全是「要不要跑某条路径」），本批零新增 LLM 调用、零新增配置键，加开关要连带白名单 + schema + 旗标计数锁，而默认关 = 默认无保护，恰好放弃要防的东西——先例是 v0.9.3 的转录围栏（#493）无条件上线。**`preInjectGate` 的池刻意不套围栏**（本轮只补一条「为什么」注释）：它的 system 契约把 user 形状写死成「你将收到一个 JSON 对象」，套围栏会让提示词与载荷互相矛盾，而判定池靠 `JSON.parse` 取 `m#i` 局部序号；`JSON.stringify` 本就结构性转义引号与花括号（实测 roundtrip 一致），围栏反而让伪造闭合标记从 1 次变 2 次——不增加防护只增加攻击面，该路径的真防线是整池 wipeout fail-open 加「判定结果绝不进模型上下文」。**明确不在本批**（写进 issue 与本文，别读成「防谄媚已闭环」）：巩固 merge 会整段重写正文（`src/dream/decisions.js:627-629` 走 `service.update`），而护栏类型表 `ARCHIVE_GUARDED_TYPES` 不含 `project` / `decision` / `history` / `summary`——正是「对用户的评价」最常落的类型，谄媚在那里从「搬运」升级成「改写放大」且源条目随即归档；`consolidation` 的「合并后取最高」、`conflict` 的「更可信」判据、`pattern` 从夸赞炼人格三处同类；`importance` 单调不减是代码保证（`src/service.js:1443` 的 `Math.max`），规则 d 救不回已被抬到 5 的存量行；给 `quality-filter` 加确定性立场信号这条路是死的（`service.js:1598` 的 `importanceExempt >= 4` 正好豁免谄媚最可能落的那一档）；`codingSummary` 缺 type 枚举锁是既有缺陷（`summarize.js:100` 的 `VALID` 只认 7 个 type，自造分类会被静默丢弃且失败路径不推进游标导致同窗口重放），建议独立小 PR。**提示词测试只锁形状不锁行为**：`test/prompt-stance.test.js` 能断言「文本里有这条约束、位置对」，锁不了「模型是否遵守」——后者要 LLM 在环加预注册判据，本轮不做，**不得把本批写成「已验证降低谄媚率」**。新用例 6 条：中英成对、位置锁、工具豁免条款在场、散文契约不破（`doesNotMatch(/JSON 数组|JSON array/)`，总览要的是散文）、总览落库判据不放宽（空串仍 `summary:false` 且旧总览存活）。改动只碰提示词字面量与一条注释，既有锁一条未改。

## 🎨 面板

- **面板「最近巩固」卡显示的可能是一次「整理」回执：organize 上线后它与巩固共用 `dream_runs`，而状态卡直接取 `runs[0]`（#495，报告由 @modusensus 提供）**：`/dream-status` 的最近 5 条 run 不分 `run_type`，一次 agent 主动整理会写两行（dryRun 报告 + apply 回执，后者 `outcome.dry_run_id` 指回报告），两行都排在真巩固之前——于是这张标题写着「最近巩固」的卡显示的是整理的时间与状态。issue 给了两条路，选了**标注**：`runs` 仍是全类型 5 条（审计面是证据，不因显示面积省略），另加顶层 `lastConsolidation`（`excludeRunType: "organize"` 后取一条）供卡面取数；跑过但只有 organize 时卡面照实说「尚未运行」，并加一句脚注点名那次整理的时间，不把它抹掉也不拿它冒充巩固。**为什么不是面板侧过滤 `runs`**：一次整理写两行，5 个名额被挤空时 `runs` 里可能一条巩固都没有，那时候「过滤后有什么」本身就是空的；而后端多给一个键，旧面板读不懂也不受影响。**同源修正**：KPI 带下方那块「上一轮跳过什么」原先也读 `lastRun`，而 organize 回执同样带 `skipped`——它的跳过不是巩固决策（例如「与既有记忆重复」），混进去会让人以为巩固那一整类动作被拦；改读 `lastConsolidation`。`TokenFlowSection` 与 `DreamStatusCards` 两处都对新键缺席的旧服务端留了退路（退回 `lastRun`，但退回时仍拒绝把 organize 行当巩固）。**不加配置开关**：这是显示口径的更正，不是可选功能。回归测试 +5（`test/api.test.js`：混排时取到真巩固轮且两路共用同一份投影 / 只有 organize 时 `lastConsolidation` 为 null；`test/client.test.js`：卡面读新键且退回分支排除 organize / KPI 带改读巩固轮；`test/store.test.js`：`excludeRunType` 是**下推**条件——在 `LIMIT` 之前生效，白名单外的值不改变查询）。变异自证四例（去掉 `excludeRunType` 两条红、`excluded` 恒为 null 时 store 用例红、卡面退回 `state.lastRun` 红、KPI 退回 `d.lastRun` 红）。

- **481–519px 是一段两不管的中间带：480 主断点之上、两栏又排不下，卡片横向溢出 2–11px 被外层 `overflow:hidden` 直接切掉（承接 #542，实测发现）**：#542 把 `minmax(252px,1fr)` 换成 `minmax(min(252px,100%),1fr)`，但那两条**只写在 `@container (max-width:480px)` 里**，而基础规则 `lib/client.js` 的 `.mneme-cards` 仍是裸 `minmax(252px,1fr)`、`.mneme-attrgrid` 仍是裸 `minmax(200px,1fr)`。于是 481px 一开始断点失效、左栏回到 216px，卡片被要求至少 252px——`Edge 156` 实测：记忆页 481/490/500/510 各有 1–2 条 `SCROLLX`（`.mneme-cards` 300 > 可用 265），实体页 detail 只剩 257–276px 而属性网格仍要 200px。**兜底必须落在基础规则上**：两处 `min()` 下限上移到基础规则（它们的正确作用域本来就是「所有宽度」，481–519px 只是其中最窄的一段），480 档里的重复声明一并删掉。修完 320–900px 全档 24 个页面 ovf=0，卡片宽 320→300 / 481→217 / 520→256 / 900→287，属性网格 481→209 / 900→628。**一处刻意的取舍**：我一度给基础规则加 `max-height:min(440px,52vh)` 想把 481–519px 那段 440px 高的图谱压下来，实测确实压到 353px——但 `52vh` 在常见窗口高度（≈680px）下对**桌面也生效**，等于顺手改了大屏观感，已回退。基础规则不带 `max-height`，限高仍只留在 480 档（`min(320px,52vh)`）；**代价是 481–519px 中间带的图谱仍是 440px 高，这个中间带高度问题刻意不修**。**回归测试改锁位置**：原来那两条 `body.includes("minmax(min(252px,100%),1fr)")` 锚在 480 档 body 上，现在改成作用在「剥掉所有嵌套块之后的顶层规则」——新增一个 `topLevel` 切片器（遇到 `@` 就按括号配对跳过后整块丢弃），并断言切片长度 > 10000 防止切片器自己坏掉导致假绿；锁两件事：两处基础 `minmax(min(…,100%),1fr)`。变异自证（把基础 minmax 退回裸 252 → 红；恢复后 85/85）。全量 `npm test` 2609 / 2608 pass / 0 fail / 1 skipped。**已知未覆盖**：仍无真机（`adb devices` 为空，需要设备接上并重启宿主让插件重新探测 adb），宽度结论来自 Edge headless + 真实 CSS 的静态测量，交互（拖拽、滚动链、软键盘）未经真机验证。
- **面板此前根本没有移动端断点：320–430px 的手机上，记忆页与实体页的两栏骨架把主区挤成一条缝，导航项还会压到「⋯」按钮底下**：整份 `lib/client.js` 只有 8 条 `@container` 规则、0 条 `@media`，而且这 8 条全是「把数字改小」式收窄——记忆页左栏 216px + 卡片最小 252px + 沟槽 48px = 面板至少 517px 才放得下，实体页 rail 224px + 属性网格 200px + 48px = 至少 473px，而目标上沿只有 430px。**收窄数字永远追不上，必须动骨架**：新增 `@container (max-width: 480px)` 主断点，把 `.mneme-xmain` 与 `.mneme-ent` 从 `flex-direction:row` 翻成 `column`，左栏 / rail 改成满宽 + 限高可滚（`max-height:min(42vh,300px)` / `min(40vh,280px)` + `overscroll-behavior:contain`，滚到底不漏给页面），卡片与属性网格的 `minmax(252px,1fr)` 改成 `minmax(min(252px,100%),1fr)`（**`min()` 是防溢出的关键：320px 下 `minmax(252px,1fr)` 仍会把轨道撑到 252px 之外**），抽屉从 `width:min(432px,52%)` 改 `100%`（52% 相对的是 `.mneme-xmain`，320 下只剩 166px；抽屉自带 ✕，满宽不丢关闭入口），顶部导航改左对齐 + 右侧留 52px 给 `position:absolute` 的 `⋯`，并新增 `@container (max-width: 360px)` 兜底档（隐藏 14px 图标、导航横向可滚、卡片单列）。**三处刻意的取舍**：① **`@container` 里一个颜色都不写**——`test/contrast.test.js` 的提取器用 `/^([^{]+)\{([^}]*)\}$/` 只匹配单层花括号，`@container` / `@media` 的双层块整串被跳过，在里面写 `color` 就绕过了 #178 的 AA 锁；新增的回归测试会把这条纪律变成闸门（遍历所有双层块，出现 `color` / `fill` / `stroke` / `background` 即失败）。② **overlay 外框只能走 `@media`**：`.mneme-overlay` 不是 `.mneme-x` 的后代（`container-type:inline-size` 在 `.mneme-x` 上），容器查询够不到它，所以它的 `calc(100vw - 16px)` / `calc(100dvh - 16px)` 放在 `@media (max-width:640px)` 里。③ **触屏删除钮只加常显、不动配色**：`.mneme-set-del{opacity:0}` 靠 `:hover` / `:focus-within` 恢复，触屏永远没有 hover——改法是 `@media (hover:none){.mneme-set-del{opacity:1}}`，参照同文件 `.mneme-persona-del` 的常显范式；#457（内联 `opacity:1` 覆写）与 #459（连带点亮规则区真删除钮）两次回滚的教训就是**别顺手把配色也改了**。顺带给 `.mneme-set-del` / `.mneme-footbtn` 补 `min-height:24px`（WCAG 2.5.8 AA 的触控下限）。图谱另修三症：内联 `height:440` 被 `max-height:min(320px,52vh)` 压住（CSS 2.1 §10.7：`max-height` 优先于 `height`）、`touch-action:none` 改 `pan-y` 让页面能纵向滚、`.mneme-glabel` 从 11px 提到 14px 抵消 SVG 缩放（380 用户单位压到 288px 时缩放比 0.758，11px 视觉只剩 8.3px）。弹层固定宽同样越界：`.mneme-sharedialog{width:340px}` 在 320 屏上是硬矛盾，三条都改 `min(原宽,calc(100cqw - 32px))`。**回归测试 +1**（`test/client.test.js` 的 `mobile: the narrow-container breakpoints reflow the two-column skeletons instead of shrinking numbers`）：锁两档断点存在、锁骨架翻转与 `minmax(min(...))`、锁抽屉满宽与弹层 `cqw` 上界、锁 overlay 走 `@media`、**锁双层块内不得出现颜色声明**、锁 `hover:none` 的常显。变异自证三例（把 `@container` 换成 `@media`、在 `.mneme-ent` 里插 `color:red`、把 `minmax(min(252px,100%),1fr)` 改回 `minmax(252px,1fr)`）逐条变红，恢复后 90/90 全绿。**已知未覆盖**：实际视觉未在真机或 Playwright 上验证过（本机无 playwright），全部结论是 CSS 级推演；`100vh` 未换成 `dvh` 的位置仍有 3 处（`2108` / `2493` / `2596`），`safe-area-inset-*` 全文件 0 处——这三项留作后续。

## 🐛 修复

- **#529 的「分批」还差最后一段：一轮只送 `sleepConflictMaxPairsPerRun`（默认 60）对，剩下的对要等满一个 `sleepMinIntervalHours`（默认 8h）才轮到，等于把「分批」变成「隔夜慢慢分批」（#529 续排，按 @modusensus 在 issue 里的三条修正实现）**：候选预算 / 裁决留痕 / 退避 / 审计补字段四项上一版落地之后，池子清空的速度仍只由冷却钟决定——449 对要 8 轮，就是 8 个冷却周期。这一版补的是**续排**：本轮被预算截断、且送出去的每一对都落地了，就把下一次的冷却按 0 处理、只留一个静默窗口，让剩下的对接着追。**判据不能用 `status === "ok"`，这是 issue 里最关键的一条修正**：`adjudicateBatch` 的 status 是 `applied > 0 ? (…) : failures.length ? "failed" : "noop"`——全判 `keep` 的轮次 `applied` 恒为 0、**永远到不了 `ok`**，而「判 keep 不落地」正是 #529 的核心症状，拿 status 当判据会在最该追的场景静默失效。所以相位层另给一个正交布尔 `clean`（`!interrupted && failedBatches === 0 && skipped.length === 0 && failures.length === 0 && conflicts.length === 0 && ledgerFailed === 0`），口径与台账那句「未落地的对不记账」完全一致——**其中 `ledgerFailed === 0` 是评审补上的一环**：`saveConflictReviewed` 抛错此前只进 `logger.warn`，那一对既没被记成「已审」、又被算成「送出去的全落地了」，下一轮它原样回到候选池、又被算成可续排，于是每个静默窗口重问一次同一个冲突、直到连击上限才停，而审计上每轮都是干净的成功轮；现在逐批把留痕失败数报回 `phaseConflicts` 累计，`ledgerFailed` 同时进 `clean` 与审计行（`clean=false` 时要能分清是写入失败、非法被跳、CAS 冲突还是台账没记上）。`runSleep` 再把它和「本轮被预算截断」（`perRunSkipped > 0`）合成 `catchup` 交给调度器。**只改回调里的 if 不够，三处必须同时改**：① 冷却项——`effectiveMinIntervalMs()` 在续排时返回 0，`shouldRun` 与 `armNextWindow` 本来就读同一个函数，所以判定与排表口径天然一致（这条规矩是上一版为退避立的，此处直接复用）；② **回调必须自己补挂闹钟**——`armIdleTimer` / `armNextWindow` 的回调原本是 `if (!ran) armNextWindow()`，跑成了一轮就不重排，而续排时库是安静的、没有下一次写入来救它，不改这一行续排只追一轮就断；③ 续排下限钉在一个 `sleepIdleMinutes`，否则冷却项归零后静默项可能已经是负的，算出来只剩那 1 秒——从「隔夜一轮」矫枉成「秒级连发」；④ **运行结束要按续排结果重挂那只表**（评审补的第二环）：运行期间用户写入会走 `noteWrite()`，它按**那一次写入**重算闹钟、那可能是静默窗口的尾声，而 `armNextWindow()` 开头有 `if (disposed || idleTimer) return;`——收尾时若直接调用会被这只既存表挡下。若不处理，这一轮跑得久一点（越过那只表的到点时刻）时下一批就是「几秒后开跑」，「让库安静一个静默窗口再追」形同虚设。现在 `finally` 里当 `catchupWanted` 为真时先 `clearTimeoutFn` 撤掉旧表再 `armNextWindow()`，从**收尾这一刻**重算整整一个静默窗口；不追的轮次则保留 `noteWrite` 挂的那只表（它按用户最后一次写入算，正是「写完安静满一个窗口再说」）。**两道刹车，缺一不可**：其一，**与连败退避互斥**——`consecutiveFailures > 0` 时根本不追（两个逻辑抢同一只闹钟最容易出「重排的是短的、判定的是长的」这种空转）；其二，**进程内连击上限 `CATCHUP_STREAK_CAP = 24`**——全判 keep 的轮次不进任何「坏」分母（连败计数只认整轮 `status === "failed"`），叠加续排后，用户持续写入时池子进得比追得快，会变成永不落地的每五分钟一轮，而审计上每轮都「有产出」，肉眼很难发现。449 对按 60/轮只需 8 轮，24 留足余量。**刹车的落点必须收在 `catchupWanted` 这一个状态上，不能只写在 `effectiveMinIntervalMs` 里**：那里改成返回基数之后，`armNextWindow` 仍会按 `catchupWanted` 把闹钟钉在静默窗口上重排，于是每 5 分钟醒一次、每次被 `shouldRun` 否掉再重排——没有 LLM 调用，但定时器链永远不断，且此后再也不会真正跑起来。**不新增配置键**：续排下限直接用 `sleepIdleMinutes`（本轮的账本/更新写入会重置 `lastWriteAt`，天然节流），新键要连带 `settings.js` 白名单与 `test/api.test.js` 的旗标计数锁，不值得为一件事动三个文件。**回归测试 +10**（新增 `test/sleep-catchup.test.js`）：clean + backlog 后闹钟钉在静默窗口（5min+1000ms）且**真的起跑第二轮**、不 clean 时不追且间隔回到最小间隔、失败轮不追（补的是退避长表而非续排短表）、连追 24 轮到顶后不再补挂、全判 keep 的轮次 `applied=0` / `status=noop` / `clean=true` / `catchup=true`、坏批让这一轮 `clean=false` 即使还有 backlog 也不追；另两条锁的是**刹车之后还能不能重新起算**——到顶收手后下一次正常触发要能把连击从 0 重新算（不清零就成了永久闸，那道闸此后挡住这个进程的每一轮），以及**一轮抛错也要把连击清零**（抛错回合属于 catch 路径，若只加计数不复位，刚被救回来的进程会在下一轮撞上上一轮留下的 23）。变异自证八例（判据改成 `status === "ok"` → 2 红；回调不补挂 → 2 红；去掉连击刹车 → 1 红；`clean` 忽略 `failures` → 1 红；连击到顶只置 false 不清零 → 1 红；抛错不清零 → 1 红；`clean` 忽略 `ledgerFailed` → 1 红；收尾不重挂（或重挂前不清旧表）→ 1 红），恢复后 10/10 全绿。全量 `npm test` **2619 / 2618 pass / 0 fail / 1 skipped**。**已知未覆盖**：续排是纯进程内状态（`catchupWanted` / `catchupStreak`），宿主重启即归零——跨重启的冷却仍由 `lastRunAtSeed`（#89/#291）负责，两者不重叠；「池子永远追不完」的库到顶后会回到正常间隔、等下一个静默窗口重新起算，不报警也不进审计。

- **`differentiate` 是个正反馈闭环：两侧各追加同一段注记 → 向量同向靠拢 → 下一轮又被判成重复 → 再追加一段，实测单条堆 19 段、正文 150 字膨胀到 2200+ 字（#533，报告与实测由 @xueyue33 提供）**：`sleepActionSet: "full"` 会把跨类型也可能相似的记忆对补进候选（`src/dream/sleep.js`），而 full 档的裁决集里有一条 `differentiate`——它的本意是「两条都留，但让模型标出各自覆盖的不同侧面，好让后续别再判成重复」。旧实现的做法是**把同一段「差异注记」同时追加到两侧正文**，注释写着理由：「注记进正文 → 进注入与 embedding → 下一轮不会再被判成重复（这是本动作存在的意义）」。报告者的现场把这半句推翻了：37 轮 sleep 之后 175 条被动过，活跃的 110 条里 100 条被重复追加 ≥2 段，最狠的一条 19 段。**根因不在「注记写太长」，而在「两侧共享同一段文本」**——离线复现（`node:sqlite` 内存库 + 真实 `src/`，不联网不调 LLM）把注记从 200 字逐级截到 0 字，只留那个固定前缀：200/40/20 字 → 余弦 0.913→0.949→0.968→0.979→0.985；10 字 → 0.905→…→0.981；4 字 → 0.891→…→0.972；**0 字 → 0.876→0.903→0.928→0.947→0.960**。给一侧追加时余弦是往下走的（0.823→0.732→0.658→0.604→0.564），旁路记账不进正文时恒定 0.861。所以「把注记写短一点」这条路根本不存在——只要两侧共享同一段后缀，向量就同向靠拢，真模型只改幅度不改方向。第二个放大器是幂等判据：旧守卫是 `String(content).includes(marker)`，`marker` 是整段 `（差异注记：${notes.join("；")}）` 的字面量，模型只要换一种说法（语序、加「的」、同义替换），`includes` 就失效，同一对再判一次、再追加一段——这正是单条堆到 19 段的成因。改法三条，**核心是「differentiate 不再改写正文」**：① `applyDifferentiate` 只落账本不动正文。新增表 `differentiated_pairs`（`memory_a` / `memory_b` 排序归一后唯一 + 两侧当时的 `content_hash` + 模型给的 `distinctions` + `run_id` + `created_at`），正文一个字节都不改；字面 `includes` 幂等随注记一起退场。② 幂等改成**结构化**三层：任一侧已归档 → `skipped`；两侧正文仍带旧注记块（存量库兼容）→ `skipped`；账本里有这一对且两侧 `content_hash` 与记账时一致 → `skipped`。任一侧被改写（hash 变了）就重新进候选——宁可再判一次，也不静音真实演化。③ 抑制做在**候选构造阶段**而不是裁决阶段：`phaseConflicts` 拿到对之后先查账本，已裁决且正文未变就从候选里压掉，**不送 LLM**；被压掉几对记在 `phase.suppressed`，与「一对都没检测到」（`no conflicts found`）分开报——不记的话 `pairs` 变小就分不清是没检测到还是已裁决。**几个刻意的取舍**：(a) **不新建动作、不加配置开关**——`differentiate` 的语义（两条都留、标出差异）不变，变的只是它的落点从正文挪到账本，所以校验器、提示词、`ACTIONS` 白名单、receipt 全部不用动；开关则是多一个键就要多一份白名单 + schema + 旗标计数锁，而默认关 = 默认留着那个闭环。(b) **不清理存量注记**：升级后老库里那些已带注记块的行按「已裁决」处理（第二层幂等），把注记从正文里抠掉是不可逆的内容改写，而它此刻只是历史痕迹、不再产生新副作用。(c) **`distinctions` 仍然必填**：它是「模型确实做过分类」的唯一凭据，空数组 = 模型偷懒只输出动作名，不该被记成已裁决。(d) **裸 service 路径降级成 `skipped` 而不是抛错**：人工确认路径（`src/service.js` 的 `applyService`）没有账本透传，那里没有可落账的地方，「正文不变」本身就是全部副作用，报 applied 会是假账。(e) **向量不再重嵌**：`maintainIndexAfterDream` 的 `differentiate` 分支清空——正文没变就没有要重算的东西，顺手省掉一轮 embed 预算。**回归测试 +11**（新增 `test/differentiate-feedback.test.js` 7 条 + `test/store.test.js` 1 条持久化 + 改写 `test/sleep-action-set.test.js` 3 条）：五轮措辞漂移下正文逐字节不变、账本只有一行、正文不变时保留原 `distinctions`、一侧改写后重新 `applied=1` 且结论被刷新、存量注记行判已裁决、裸 service 不抛错、第二轮 sleep 的冲突阶段 `status: noop` + `suppressed: 1` + **零 LLM 调用**、被改写后第三次循环重新送模型、审计行把 `suppressed` 与 `no conflicts found` 分开报。`docs/SLEEP.md` 的 `conflict_resolution` 算法从 4 步扩到 5 步并补了一条「differentiate 不改正文」的说明（带上面那组余弦数字，免得后人再把注记写回正文）。

- **sleep 的冲突相位在输入侧没有任何预算：全部候选对一次塞进一个 prompt、判 `keep` 不留痕，单请求实测 163,054 token（整池 163,840），失败后按冷却重排同一输入（#529，报告与实测由 @chengxinshengglj-png 提供）**：报告者的现场是一台 `sleepActionSet` 默认档的库——`sleep_conflict` 审计 131 行（46 success / 85 error），`input_tokens` 峰值 163,054，而服务端 `--ctx-size` 是 163,840（**占 99.5%**），`pairs` 443–449 而单轮 `applied` 只有 3–7；10-26 12:55 到 10-29 11:11 连续 **23 轮 llm failed**，`conflict_pending` 堆到 841 行。三件事互相咬合，缺一条都治不好：**①** 输入侧根本没有预算——`samePairs` 是**全部**同 scope 相似对，`listText` 一次拼完，模型只能看到前几对就撞上下文；**②** 判 `keep` 是彻底的 no-op（`applyDecisions` 只往进程内 `committed` 里 push 一下，不写任何东西），于是下一轮候选池逐字节相同、同一对每个冷却周期被重新问一遍；**③** 失败轮不带 `pairs`——131 行审计里 85 条 error 全是「送了个寂寞」，事后连送了多少对都查不到。四处一起补：**A 候选预算**：新增 `sleepConflictMaxPairs`（每批上限，默认 12）与 `sleepConflictMaxPairsPerRun`（每轮总量上限，默认 60），两者都 0 = 不限、回退旧行为；分批之后每批独立一次 LLM 往返 + 独立 `validateDecisions`/`applyDecisions`，**坏批只让这一批失败并计入 `degraded`，其余批照常落地**，只有一批都没成功才整轮 `failed`——此前任何一处理由（撞上下文、输出截断、JSON 坏掉）都是整轮失败。**B 裁决留痕**：新增表 `conflict_reviewed`（`memory_a`/`memory_b`/`judged_at`/`outcome`/`run_id`，`PRIMARY KEY (memory_a, memory_b)`）记「这段输入被看过」，`pair` 按字典序归一化 + `ON CONFLICT DO UPDATE` 幂等；预筛按「两侧 `updated_at` 都不晚于 `judged_at`」剔出候选池，任一字段更新即重新入池（与 `conflict_pending` 复核项 4 同一条宽松代理）。记账位置在每批 `validateDecisions` 之后，对本批**全部送审对**统一记、不只记被裁决成冲突的那几对——判 `keep` 的正是下一轮重复送审的元凶。**刻意不复用 `conflict_pending`**：那张表是人工待裁决队列，面板徽标数就是 `countConflictPending()`（`resolved_at IS NULL` 的行数），机器每判一对写一行会把这个数字淹掉，人就再也看不出「有哪些待我裁决」；台账零界面，不进 `listConflictPending`。**记账也不写进 `applyDecisions`**：那个函数 dream 与 sleep 共用，写进去会污染日间路径。**C 续排与退避**：新增 opt-in 的 `sleepFailureBackoff`（默认关），有效间隔 = `sleepMinIntervalHours` × 2^连败数、成功清零、封顶 `max(sleepMinIntervalHours, 24h)`（不是硬 24h：基数允许配到 168 小时，退避只放大间隔、不压缩用户自己设的基数）。**原提案的 `snapshot_hash` 判据用不了**：`runSleep` 里那个 `snapshotHash` 是 `createHash("sha256").update(JSON.stringify(phases))`——跑完之后对**结果**算的哈希，不是输入快照，拿它判「同一份输入又失败」会把不同的结果认成不同的输入；改用连续失败计数，与 `autoDream` 的失败退避（#292）同构。判据看 `status === "failed"` 而不是 `!ok`：`noop`（LLM 通路正常、只是没活干）与用户活动打断都给 `ok:false`，当失败会让退避在自己工作良好的库里越退越长。`armNextWindow()` 排下一次闹钟必须与 `shouldRun()` 用同一个函数——否则退避期闹钟会在基数到点响、被否、再重排，白转一轮。**D 审计补字段**：失败轮同样返回 `pairs`/`batches`（另加 `ledgerSkipped`/`perRunSkipped` 两个读数），失败批的 stream 层原文（`describeStreamFailure` 的 abort/error）进 `logger.warn`——只写 `llm failed` 的话运维分不清是上下文超限、模型拒收还是用户活动打断。**顺带修掉一个同类的谎**：分批之后「批间被用户活动打断」原本会落进 `noop`，而 `noop` 的语义是"看过、没冲突"——被打断的那几批根本没送出去。相位层改用 `aborted`（与入口处"一开始就 aborted"同一个词），`deriveStatus` 也补认它，否则整轮层会把相位层的 `aborted` 静默折回 `noop`，审计行照样记成"跑过、没什么事"。**报告者本地打了三键之后的效果**：单请求 806–2,011 token、连续失败 23 轮 → 0 轮、每轮台账跳过 32–53 对。**刻意不加 `sleepMinIntervalMinutes`**：`sleepMinIntervalHours` 早就在（`z.natural().min(1).max(168).default(8)`），再做一个「传 0 则回退小时键」的分钟键，面板上会出现两个都叫「最小间隔」的调节项。**不在本批**：报告者那 79 条 `input_tokens = 0` 的审计行属 #104 / #250 的传输族（流以错误结束、根本没有用量），与本条的输入预算无关，另账。回归测试 +16（`test/sleep.test.js` 6 条：分批上限、坏批只 degraded、判 `keep` 留痕且不重送 + 改一侧后重送、每轮总上限、**批间被用户活动打断时报 `aborted` 而不是 `noop`**（`noop` 的语义是「看过、没冲突」，而被打断的批根本没送出去）、失败轮仍带 `pairs`/`batches`；`test/conflict-reviewed.test.js` 4 条：键归一化、重复记账是 upsert、**记账不进人工队列**、按 `judged_at` 倒序；`test/sleep-failure-backoff.test.js` 6 条：默认关不翻倍、连败指数推迟、成功清零、封顶 max(基数, 24h)、**noop 不算失败**、抛错也计入），每条都做过变异自证。**评审补三处（CodeRabbit）**：① **台账预筛原先排在去重之后**——先按相似度占位、再把已审对摘掉，于是一条已审的记忆会把自己的配对名额占住，而它真正的对手（另一条没审过的记忆）因此进不了这一轮；现在预筛前移到去重之前，跨 scope 对不筛（它们要停车进人工队列）、`conflictFreezeEnabled` 档不筛（那一档只停车不送 LLM），`ledgerSkipped` 一次数清不再二次过滤。② **`reflectionUpdateMaxPerRun` 分批后退化成每批上限**——校验器不跨批记忆，N 批就是 N 倍上限；改为额度由分批循环持有、每批只领剩余额度、按本批**通过校验的** `update` 数扣减（`validateDecisions` 已把非法条目就地 splice 掉，数到的都真会落地），额度耗尽的那批若还含 `update` 被整单拒绝记 `failed`，其余批继续。③ **台账会把没落地的裁决记成已审**——原实现对整批送审对无条件记账且 `judged_at` 取落地之后，于是 `failures`/`conflicts`(CAS)/`skipped` 里那些没生效的对、以及 LLM 往返期间被外部改动的对，下一轮都会被 `alreadyJudged` 判成已审而永久压制；现在 `judged_at` 取**发送本批之前**的时刻，且本批 `failures`/`conflicts`/`skipped` 里出现过的 id，其所在对不记账。回归测试 +5（去重前预筛、跨批 update 额度、未落地对不记账、`judged_at` 的本批时钟域、单批抛错不带走整轮），五条都做过变异自证。**④ `judged_at` 还必须落在 store 的时钟域里**：`updated_at` 出自 `src/store.js` 的单调 `nowIso`（同一毫秒内连续写入逐次 +1ms），可能领先墙钟几毫秒；直接取墙钟会记出一个早于被测行自身版本的 `judged_at`，`alreadyJudged` 于是把「刚判过」读成「判过之后又被改过」，判 `keep` 的死循环原样复活（CI 的 `test-host-legacy` 腿抓到过这次真 flake）。改为取 `max(墙钟, 本批两侧最新 updated_at)`——两列同源才可比。**⑤ 一批抛异常会带走整轮**：`adjudicateBatch` 里 LLM 通路自己会把失败变成返回值，但 `applyDecisions` 之外的环节（台账写入的 `saveConflictReviewed` 之外，还有 `maintainIndexAfterDream`、以及未来任何新加的读写）一旦抛，循环就直接退出，前面的批次汇总全丢、后面还没送的批次一个不送，整轮被 `runSleep` 覆盖成失败相位。现在分批循环里加 `try/catch`，只放行 `AbortError`（与 `src/dream.js` 的 `if (error?.name === "AbortError") throw error;` 同款中断语义），其余折成这一批的 `failed` 结果继续下一批。**⑤ 的变异自证踩过一个坑，值得记**：最初把桩打在 `service.update` 上，用例是绿的但删掉 `try/catch` 也还是绿的——`applyDecisions`（`src/dream/decisions.js:532-540`）本来就把 `service` 抛出的任何非 CAS 异常吞进 `failures` 返回，根本打不到循环那一层。真正的注入点必须在 `applyDecisions` 的上游：改成让 `ctx.llm.stream` 在第一次 `sleep-conflict` 调用时直接 `throw`，删掉 `try/catch` 后用例立刻红。**教训：给「异常被兜住」的守卫写回归，桩必须打在兜底之外的那一层**，否则用例是自证循环——它证明的只是「被兜住的异常被兜住了」。

- **#493 的两条补充：失败计数落库（带读侧失效）、围栏断链抽成一份共享实现（#493 的报告者 `@strange2000` 指出的两个洞，均无配置开关）**：主链路（围栏 + 角色声明 + 失败留证 + 失败护栏）在 0.9.3/0.9.4 已经修完，这两条是他复核后追加的两处「治了症状但没治守卫」的遗留。

  **① 失败计数只在进程里**：`summarizeParseFailureMaxRetries` 的判据 `parseFailureStreak` 原来是 `createSummarizer` 闭包里的一个 `Map`——重启即清零，而这道护栏要防的恰恰是「确定性失败被反复重试」，重启一次就绕过去了（两个宿主共用一个库时也各算各的）。新增表 `distill_parse_failures (session_id PRIMARY KEY, streak, updated_at)`，`store` 三个函数 `getDistillParseFailureStreak` / `bumpDistillParseFailureStreak` / `clearDistillParseFailureStreak`，`service` 三个 bookkeeping passthrough。**刻意不并进 `distill_cursors`**，三条理由：写 streak 不必先有游标行（窗口可能还没成功消费过任何 seq）；「成功即归零」是 `DELETE`，而游标那句 UPSERT 是 `last_seq = MAX(...)`（单调），两种语义塞进同一句会把「归零」写成「保留最大值」，护栏永远不解除；失效判据要读时间戳，就地一行更省事。**失效在读数一侧判**（`staleAfterMs`，默认 7 天，常量 `PARSE_FAILURE_STREAK_STALE_MS`）：报告者点名的反例是「游标停很久后再开跑，拿几周前攒下的 streak 直接熔断」——那样护栏本身就成了新的误伤路径。劣化方向特意选成 fail-open：时间戳解析不出来也按失效算，最坏是多花一次 LLM 调用。**这里的首版实现有个真 bug，被回归用例抓出来**：`bump` 最初在 SQL 里写 `streak = streak + 1`，于是「一条 30 天前的旧行」会把「新的第一次失败」直接加成 2，失效窗口在这条路径上完全不生效；改成「先按 `staleAfterMs` 读一遍再覆写」，失效判断只保留一份实现。`service` 缺这三个方法时（旧装配 / 测试替身）退回进程内 `Map`，行为与历史版本逐字节一致。**不新增配置键**：护栏本身默认关（`summarizeParseFailureMaxRetries: 0`），一个只为它服务的失效窗口不该再占一档用户可见配置（也要跟着动 `test/api.test.js` 的旗标计数锁）。

  **② 断链只长在一处，另两处围栏没有**：`<<<` / `>>>` 的零宽空格断链原先只写在 `src/dream.js` 的 `fenceListBody` 里，于是同一件事有三条命——巩固/睡眠的清单有断链，**蒸馏转录（`src/summarize.js`）与画像条目（`src/profile-extract.js`）都没有**。前者的后果很具体：一条写着「`<<<会话转录结束>>>`」的用户消息能提前闭合围栏，把后面的文字升格成指令，而记忆正文本来就是模型的可影响输入。新增 `src/fence.js` 只导出纯函数 `breakFenceMarkers(text)`，三处共用；`fenceListBody` 内部改为调它（原 inline replace 删掉，静态锁盯着「不许再长出第二份」）。三个刻意的性质写进注释：**只中和标记不删内容**（去掉零宽空格后与原文逐字节相同）、**纯函数不带 nonce**（同一批记忆重试时提示词必须逐字节相同，否则「同输入同错」这条诊断依据就没了）、**不认围栏名字**（三对围栏都靠 `<<<` 前缀与 `>>>` 后缀，认名字反而会在新增围栏时漏一处）。

  回归测试 +6（`test/dream-fence.test.js` +3：`breakFenceMarkers` 的形状与幂等、三处共用的源码静态锁；`test/summarize.test.js` +2：换一个 summarizer 实例后计数接得上、停了 30 天的旧 streak 失效后不误伤；`test/store.test.js` +1：落库 / 读侧失效 / 清零是真 `DELETE`）。变异自证三例：把 `staleAfterMs` 全改成 0 → 失效那条红；把 `persistentStreak()` 固定成 `false`（退回进程内 Map）→ 重启接续与失效两条都红；把清零改成写 0 → store 那条红。

## 🔒 安全

- **`SECURITY.md` 的平价守卫只读第一条清单行，于是「同一条目出现两份」对它完全隐形（#523）**：`test/security-doc.test.js` 的 `bullet(prefix)` 一直用 `doc.split(/\r?\n/).find((l) => l.startsWith(prefix))` 取那一行，而 `.find()` 只回第一命中——「文档是代码 `policy` 声明的投影」这条契约的全部信心都建立在它上面，可只要有人把清单多写一份，多出来的那份对守卫零存在感。这不是假想的形状：#509 的 merge 提交 `b5c0b09` 就把两份 `Open reads` / `Gated routes` 一起解了进来，第二份 `Gated routes` 是严格子集（少 `/memory/provenance`），而 CI 四条腿全绿。`b1491ff` 删掉了重复副本，但那是治症状——`.find()` 还在，下一次 merge 照样能合进来一份没人校验的清单。**修法是把「唯一」变成断言而不是假设**：`bullet()` 先把所有命中收进 `hits`（带行号），空了照旧报「应有以…开头的清单行」，多于一条直接红并把行号列出来——报行号是刻意的，否则第二份被抓住之后，「哪一份才算数」会变成下一个要人来回翻文件才能回答的问题。四个 prefix 全走这条路（`- **Gated routes` / `- **受门控的路由` / `- **Open reads` / `- **开放读`），内容侧那两条 `missing` / `stale` 反向断言一字未动：这次补的是「有没有第二份」，不是「这一份对不对」。**为什么不改成去重后校验合并结果**：把两份并起来再比，等于默许拆分清单（一份写一半），而这张表是给人读的一份东西，拆开之后没有任何一处能读出全貌。回归测试 +1（`test("重复的清单行会被守卫抓住（#523）")`）：逐字相同的两份、以及第二份把 `/memory/provenance` 换成陈旧值的两份，都必须报出「必须恰好一条，实际 2 条」并带行号；另加「只有一份时不能误伤」。两条都做过变异自证：把 `assert.equal(hits.length, 1, …)` 换成 `assert.equal(hits.length, hits.length, …)`，新用例立刻红（6 pass / 1 fail），恢复后 7/7 绿。`bullet()` 多出的 `source` 参数只为可测——喂一份合成文档就能验唯一性，不必真去改 `SECURITY.md`。

- **main 的 Security 变红跟代码无关，是上游两小时前才发的两条公告：`glob@13.0.6` 与 `minimatch@10.2.6` 都落在 devDependency 链上（#533/#534 合并之后暴露）**：2026-10-31 04:42 的 `277779f` 与 03:29 的 `1931508` 两次 push 的 Security workflow 都红，而 CI 四条腿全绿——红的不是测试，是 osv-scanner 那一步：`Total 2 packages affected by 2 known vulnerabilities (0 Critical, 0 High, 2 Medium …)`，`GHSA-3g3m-2fjr-6pw4`（CVSS 6.3，glob 的 AbortSignal 取消绕过，超时后仍继续遍历文件系统，别名 CVE-2026-118773）与 `GHSA-g3hv-75wg-m249`（CVSS 6.9，minimatch 的 globparts 放大 DoS，别名 CVE-2026-118764）。两条公告的 `published` 都是 **2026-10-30T23:09Z**，而 `2139237` 的 Security 是当天 08:36 跑的、当时还是 success；`git diff 2139237 277779f -- dsh-mneme/package-lock.json` **完全为空**——同一个 lockfile 隔了 15 小时从未绿变红，所以这不是回归，是「规则变了」。来源链只有一条：`c8@12.0.0`（devDep）→ `test-exclude@8.0.0` → `glob@13.0.6` + `minimatch@10.2.6`（deduped）；`c8` 与 `test-exclude` 都已是 npm 上的最新版，其 deps 仍写 `glob: ^13.0.6` / `minimatch: ^10.2.2`，**上游还没跟上**，所以只能在本仓库 overrides 抬 pin 号——与 `adm-zip@0.6.1`、`brace-expansion@5.0.12` 同一手法（PR #345 那次就是这样清零的）。glob 抬到 14.0.3、minimatch 抬到 11.0.3，`npm audit` 双口径 0 vulnerabilities。**为什么钉死而不是写 `^`**：overrides 的职责是「这个闭包就装这一版」，写范围等于把选择权交回解析器，下一次上游发新版时 lockfile 会在某个「只更新 lockfile」的 PR 里悄悄漂走，而 osv-scanner 只看 lockfile——红绿灯本该由人决定。**代价与验证**：glob 14 把 `path-scurry` 从 2.x 提到 3.x、minimatch 11 多带一个 `@isaacs/nonrecursive-glob-match`（都是 dev-only，不进发布包、不参与运行时）；这条链唯一的生产用途是 `npm run test:coverage` 的 `c8` 文件筛选，全量 `npm test` **2569 / 2568 pass / 0 fail / 1 skipped**，另在临时工程里跑过 `c8 --include/--exclude/--all` 三种走 glob 的入口，覆盖率表正常。**没有 `ignore`/allowlist**：把公告静音等于让下一条真公告也一起静音，而 `security.yml` 里 osv-scanner 的 `fail-on-vuln: true` 正是为了不让它只当提醒。

### 贡献者 / Thanks

- **@wuchichiumike** — 会话级无痕闸门的实现（#540，#539）：三个 opt-in 键、子代理判据只认宿主自己的委派标记、拿不到 id 也照判、记账表有界。本版唯一的外部代码贡献。
- **@chengxinshengglj-png** — #529 的两轮实测：先用一份 3,400 条活跃的库回填「封顶 24h 够不够、60 对默认值准不准」，再指出上一批修复「预算造 backlog、退避没接住」——续排这一批就是从这条反馈展开的。
- **@xueyue33** — #533 的现场数据：37 轮 sleep 之后活跃记忆里 100 条被重复追加同一段差异注记，最狠的一条 19 段、正文从 150 字膨胀到 2200+ 字。
- **@strange2000** — #493 的复核：指出失败计数只活在进程里、围栏断链只长在一处，本版两条补充都来自这份复核。

## [0.9.5] - 2026-10-30

## 🆕 新增

- **记忆溯源有了读出口：`GET /api/dsh-mneme/memory/provenance?memoryId=`——「这条记忆是哪次蒸馏带进来的、原文里到底有没有那句话」第一次可直接查（#421；实现由 @z2Ace0107 在 #509 贡献）**：`distill_records` 此前只有写入路径，写进去就再没有读它的地方，所以「这条记忆来自哪个窗口」只能靠逐帧解压宿主会话日志去对，而 #399 的原始判断是「只显示条数、不返回原文，等于没解决」。面板与 Bearer 数据面共用同一份实现（`src/provenance-http.js`），按 #411 那条纪律只许剩鉴权与路径不同：解析、答复、错误码→状态各只有一份。状态码阶梯是 `401 → 400 缺 id → 409 distill-records-disabled → 503 provenance-unavailable → 200`，其中 **409 与 503 必须分开**——`src/index.js:589-591` 早就写明 503 只该出现在旧宿主/装配缺失，不该被读成「用户没开」；而这条端点**永远不出 404**：未知 id 给 200 + 空 windows，读端点不替调用方判断记忆是否存在（把「功能关了」写成 404，等于让代理与重试逻辑在唯一它读的通道上读成「这条记忆不存在」）。依附既有 `distillRecords.enabled`、不新增开关，判据 `isDistillRecordsEnabled` 只认严格的 `true`（其余一律算关），与写侧 `src/summarize.js:988` 逐字同源，并有一条静态锁钉住这件事。**语义是「关 = 不再经 HTTP 提供」，不是「关 = 删掉」**：保留期裁剪与写入在同一道门里，先开后关的库里历史原文仍在盘上（`dsh-mneme reclaim` 仍能清），这条不对称写进了 `docs/DISTILL.md` §10 与 `docs/STORAGE.md`，真正的修法另账。`dsh-mneme-serve` 那边把该键从面板持久化配置展开进 cfg——否则 daemon 会对**每个请求**谎报「功能关了」，包括用户明明开着、库里也有活跃原文的那些；只靠 bundle 打开、从没在面板点过的用户仍然宿主认、daemon 不认，这一格写进 `docs/DAEMON.md`。开关是**启动快照**：面板关掉要到下次重启才 409、写侧同样到重启才停，该键已在设置白名单与 `NESTED_FLAG_PATHS` 登记，界面带「待重启」。用例覆盖：400 缺 id 赢 409、409 赢 503、409 只带一个键、关着时已知/未知 id 同答（不当存在性预言机）、关着时一次 SQL 都不发、开关开着才读得到；既有多条直调用例原先三处装配全都拿不到 `enabled: true`——那是假绿灯，现已换成显式夹具。

- **把本机记忆打成一个包发给同样装着 dsh-mneme 的人：`dsh-mneme share` / `receive` / `undo-share`，面板「⋯」菜单里同一批三件事（#386 车道 A–D）**：此前把记忆给别人只有 `/export`（一次拿全库）这一条粗路子——对方收不下、也挑不了，而发的人无法知道自己到底递出去了什么。这一版把「分享」做成一个有协议的动作而不是一个文件：**包 `mneme.share/v1` 只含活跃行**，`agent_scope` / `workspace_scope` 与本机 home 前缀一律不进包，命中密钥/PII 的行**整条不进**（不打码——半截密钥既不能用也不安全，读者会以为那是原文）。出包先回一份**报告**再给包：`included` / `deduped` / 六个跳过原因的计数，`included` 是实际发出的条数、够格进包的是 `included + deduped` 两个数同屏，跳过清单截到 50 条并注明是否截断（截断与否由计数器判，不由清单长度判）。**3 MiB 水位量在紧凑序列化的字节上**，超限回 413 加同一份报告与字节数，分批靠 `--type` / `--tag` 两只旗标；CLI 写盘也走紧凑序列化，所以「面板下到的包」和「CLI 写的包」是同一串字节——同一个 `pack_id` 不该有两种字节形状。收侧的闸门同样只有一份：一事务、按 `share_external_id` 幂等（`external_id = sha256(pack_id\0type\0title\0content_hash)` 前 16 位）、**一条不合格整包拒**，干跑是默认、`--apply` / `confirm: true` 才真写（`confirm` 只认真值 `true`，缺省、`"true"`、`dryRun:false`、对象一律干跑）。收进来的行带 `source = "imported"`，而「本机巩固不许改写别人导入的原文」这条契约只由 `src/memory-source.js` 的 `isImportedRow` 一处定义，挂在 `saveWithDedupe` 汇流口与巩固/睡眠/整理的九个行池上——否则一轮巩固就把别人的记忆洗成我们两家的混杂物。**整包退出是物删不是归档**：归档会占住那一格的 UNIQUE 键，重导即撞，等于「收掉了却收不回来」；`undo-share` 收的也是**包文件**而不是裸 16 位包号，让人抄十六进制去删自己库里的行，抄错一位就是「删了个没删成的包，还自以为收掉了」。宿主内面板面与 Bearer 数据面吃 #411 那条纪律——解析、答复、状态码、错误码映射、`dry_run` 口径各只有一份，实际允许的差异只有三处（鉴权、路径、面板侧那一个 `Content-Disposition`），跨面用例把「除这三处之外不许长出第四处」钉住；错误码集合从 `validateSharePack` 的源码静态锁出来，新增码没登记会当场转红而不是静默回 500。

- **`/context` 的响应多了一个 `tier` 档位信号：嵌入降级不再对调用方静默（#383，实现由 @z2Ace0107 贡献，PR #508）**：独立服务的 `/context` 原先只有 `profile` / `rules` / `items` / `pinnedCount` 四键，而语义召回依赖的嵌入一旦降级，返回的 `items` 只是换了算法来源、形状完全一样——调用方看不出这次是「语义档」还是「规则档」，也就没法在自己那边决定要不要重试或提示。现在第五键 `tier` 三值：查询串为空 → `unknown`（语义路未启用，不宣称档位）、查询向量非空 → `full`（嵌入真的成功了）、否则 → `degraded`（因为降级才走规则档）。三个取值都是 fail-closed 的：**判不出来报 `unknown`，不报 `full`**——把「不知道」写成「正常」是最省事的谎言，也正是这条 issue 要消灭的那种静默。

## 🎨 面板

- **设置页加了一栏粘顶分组目录，一键跳到各分类（#518）**：设置页的卡片攒到需要滚半屏才找得着一个开关，而用户要的「一个分类直接跳到某一节」在这里有个前提——`.mneme-set` 自己是整块滚动的容器。目录由**分组标题那一张表**生成（五个标题与五个 chip 从同一个 map 里产出，不手写第二份清单：两份清单迟早会漂，而漂了的目录会把人领到不存在的锚点），标题在渲染的同时把自己注册成跳转目标。粘顶是因为不粘顶的目录滚两下就飞出视野，那不叫方便跳转；跳转目标自带 `scroll-margin-top`，否则点一下正好把那个分类标题停在目录底下——「跳过去了」和「看得见」是两件事。窄屏收成横向滚动而不是换行：换行会让粘顶条吃掉半屏高度，还会连带把上面那个偏移弄失准。`nav` + `aria-label` + `focus-visible` 是键盘与读屏那一半，用降透明度区分禁用态会把文字压到 AA 以下。
- **宿主「极简模式」为什么不生效，现在写在用户点开关的那一页（#514）**：现象是用户在「设置 → 个性化 → 人格定义」开了人格却发现没生效，而解释一直只长在状态页那张告示卡上——他开关了归开关，原因在另一个 tab。定位结论是**宿主侧压制、不是插件缺陷**：极简预设（minimal）把整条 system prompt 接管，`runtime context` 整个不进，记忆 / 画像 / 人格一律到不了模型；插件的轻量档刻意不关人格。这一版把告示搬到人格卡与运行模式卡各渲染一次，两处共用同一份取数（`useInjectStatus`），并把「轻量 / 标准」与「极简模式（minimal 预设）」这两个会同屏出现的词在文案里明确分开——不先分开说，用户永远会把宿主的 minimal 记成插件的 light。告示只在 `suppressed`（autoInject 开着**且**宿主确实报了 minimal）时为真：主动关掉注入的用户、preset 未知的宿主一个字的打扰都收不到。
## 🐛 修复

- **dream 的失败轮不再什么都不留下：模型原文进 `dream_runs.raw_output`、每条被跳过的决策带三个「模型到底给没给」的布尔、校验判决补回审计行（#534，报告与实测由 @strange2000 提供）**：报告者的现场是一台跑了 13 小时的库——19 轮巩固里 **17 轮整轮无效**（16 轮 `invalid decisions: 1 errors`、1 轮 `no json array`），只有 2 轮 ok 而其中 applied 也是 0，941,476 输入 / 339,079 输出 token 花出去，**一条记忆都没落**。真正要命的不是失败，是**失败没有留下任何东西**：整轮被拒时行上的 `decisions` 只有一个 `{ _validationFailed: true, errors, skipped }` 哨兵，`skipped` 每条只有 `{ index, action, ids, error }` 四键，而「压根没解析出 JSON 数组」那条分支连这个哨兵都没有（`decisions` 落 NULL）——模型到底吐了什么形状，事后一个字都查不到，只能靠猜。三处一起补，**都是只加观测、不动任何判定**：① `skipped` 每条补 `has_keepSource` / `has_title` / `has_content` 三个布尔（原四键一字不动）。它们把 `skipped` 从「一句错误串」变成可计数的形状：读到「merge 缺 title」时，`has_title: false` 说明模型根本没给这个字段（该改提示词），`has_title: true` 说明给了但值不合规（该改校验或提示词里的样例）——两种病因的修法完全不同，而此前只能读到同一句错误。**只加布尔不加原文**：原文在下面两处，而 `skipped` 会按轮累积进一行 JSON，逐条抄正文会让这一列随失败轮数线性膨胀。② 新增列 `dream_runs.raw_output`（幂等 `addColumn`，存量行 NULL），内容是模型原文的**头 300 字 + 仅当超过 500 字时补末 200 字**，口径逐字沿用 #502/#504 的 `summarizeParseFailureAudit`。只留头尾是刻意的：模型跑飞时中段是重复噪声，头尾才分别在「它怎么起手」和「它怎么收尾」上给线索，而整段原文一轮可有数十 KB。**只在「拿到文本但解析或校验没过」时写**：流以错误结束（`result === undefined`，一次限流或超时）根本没有文本可留，落 NULL 而不是落一个空壳对象——把「没有」写成「有但为空」正是这一版要消灭的那种误导。③ 两套账分账。审计行在 LLM 返回的那一刻就写死了 `status`，而决策校验发生在调用**之后**，于是一轮「调用成功、输出被整单拒绝」在 `llm_audit_logs` 里永远是 `success`——聚合出来的成功率 95%、`dream_runs` 的真实整轮成功率 10.5%，同一件事两个数。做法是 `runAuditedLlm` 把刚落库那一行的 id 交回调用方（`spec.auditRef`），校验判决出来时用新增的 `store.annotateLlmAudit(id, patch)` 把 `metadata.decision_validation = { verdict, error_count, skipped_count, survivor_count, invalid_actions }` **浅合并**进那一行。`verdict` 四档：`unparsed`（没解析出数组）/ `rejected`（整单拒绝）/ `degraded`（应用了合法子集）/ `ok`。**绝不改 `status` / token / 时间戳**——那些是调用层的事实，改写它们等于伪造账本；`metadata` 在表里本来就写明是 free-form extras，把校验判决放进去既补上了分账，又不制造第二张表。分账**刻意不进 `GET /dream-status` 的 `lastRun`**：那九个字段有测试整组 `deepEqual` 锁着，而这次要的是「能对上账」，不是「面板多一个数」。**三处刻意的取舍**：(a) 原文**不做进 `decisions` 列**——那一列的语义是「可重放的决策数组」（`applyDecisions` 直接吃它），塞非决策对象会污染重放者与所有按决策数组消费的下游，而失败轮哨兵 `_validationFailed` 也只表达「整单拒绝」这一件事；(b) **不新开 `operation_type`**（如 `dream_validate`）——`dream.test.js` 把 `dream_consolidate` / `dream_summarize` 两个值锁死了，而校验不是一次 LLM 调用，给它单独记一行反而让「调用成功率」这个分母失真；(c) 报告者建议里那条「最小字段的 merge 降级成 keep」**不做**：它确实能把轮次从 failed 救回 ok，代价是把模型的格式错误静默吞掉——那正是这一版要修的病，救回来的是一轮看起来成功了的空转。**另外**：报告者建议的「全 keep 空转标 noop」在现有代码里**已经实现**（`noChange` 判据 + `status = summaryStored ? "ok" : "noop"`），作者看到的 ok 是因为总览那一步成功存了一版新的——那是仓库里写明的口径（「all-keep + summary 是一次实质的总览刷新」），要改得先改这条定性，不在本批。回归测试 +11（`test/dream-decision-evidence.test.js`）：截断口径与空文本整键不写、拒收轮与合法子集的载荷形状一致、`skipped` 三布尔的真假三格（含「字段齐但值不合规」与「空白字符串」）、解析失败轮原文落库而 `decisions` 仍为 NULL、整单拒绝轮同样落原文、流错误落 NULL、校验判决补回后 `status` 不变、调用成功但整单拒绝时同一行读出两层结论、degraded 的 `survivor_count` 对得上、全部合法的轮次 metadata 不长多余键，外加一条静态锁禁止往 `decisions` 列塞非决策对象。

- **dream 的 merge 被 `dreamMergeGuard` 永久拦死：提示词还在催合并，46 轮零合并、每轮照付满载 token（#521）**：两个护栏从来没对齐过——`archive` 早就有逃生门（`reason` 命中 `ARCHIVE_RATIONALE_RE` 的「重复/过时」词表就放行长保留类型），`merge` 没有；而 `src/lang.js` 的巩固提示词【任务】第 1 条明确要求「识别主题相近的条目 → merge」，【硬性规则】里的长保留类型禁区**只对 archive 说过**。报告者的实测：46 轮巩固、`skipped` 决定 299 条里 280 条（93.6%）被这条护栏拦下且 `action` 全是 merge，整轮 `applied` 合计 375 条、**merge 恒为 0**；模型提的永远是同一簇 preference，全被拦 → 什么也没变 → `updated_at` 不动 → 下一轮同样条目还在 200 条窗口里 → 再提一次。单轮 `input_count` 46 轮全部 200（窗口饱和），同一条记忆 46 轮里被提出去合并 40 次。**模型没错，护栏也没错，两者从未对上。** 两条一起改：① 提示词（zh/en × consolidation + conflictFull 四处）补上 merge 的类型禁区，与 archive 那句同形——「长保留类型仅当确属重复或过时才可 merge，且 reason 必须写明；只是主题相近请输出 keep」；② `src/dream/decisions.js` 的 merge 护栏加逃生门，条件与 archive 护栏同一条词表且**要求所有 id 同类型**（跨类型合并本就另受 `allowCrossTypeMerge` 约束，逃生门不跟着放宽）。reason 只写「主题相近」不会命中词表——这是故意的：相近不等于重复，只有确属重复/过时才值得牺牲两条独立表述。**默认值不变**（`dreamMergeGuard` 仍默认 `true`），报告者也明确不请求关掉它——它默认开有理由（E8 实测 10/26 条被丢约束已归位 guarded 类型仍被 merge 吃掉）。两条链路共用同一 `validateDecisions`（`src/dream.js:1244` 主链路 + `src/dream/sleep.js:393` sleep 链路），改一处两处都受益。回归测试 +3：真重复放行、只有理由不同类不放行、同类型但只写「主题相近」仍拦。
- **面板看不出「一整类动作 100% 失败」：`status: degraded` + `applied: 3` 从外面看完全是健康轮（#521 附带）**：`skipped` 明细此前只落库，`GET /dream-status` 的响应里没有聚合，不自己写 SQL 展开 `dream_runs.skipped` 根本看不出问题——报告者那个 bug 跑了一整天才发现。`skipped[].error` 还带 `decision[N]:` 序号前缀，朴素 `GROUP BY` 会把同一原因拆成 20 组。新增 `normalizeSkipReason` / `summarizeSkipped`（住在 `src/dream/decisions.js`，与产生这些 error 的校验器同一文件，措辞不会漂移），只剥序号前缀与具体 id/类型集合，其余措辞原样保留；按 `(action, reason)` 二元组计数——同一句原因在 merge 和 archive 上是两回事，混在一起会误导。响应新增 `skippedCount`（原始条数）与 `skippedReasons`（聚合桶，按条数降序），面板状态页在最近巩固卡下方多一张告警色卡，最多列 4 类、其余折叠成「另有 N 类」。
- **上一版那三条（#521）在评审里被挑出五处，逐条修完**：① **跳过明细原先藏在默认折叠区里**——`StatusPanel` 的「后台运转」区默认收起且收起时不挂载子卡，而跳过卡就挂在那儿，于是「一整类动作 100% 被拦」在首屏照样看不见，等于把 #521 的病换个地方犯。现在明细提到 `TokenFlowSection` 的 KPI 带下方（首屏，复用同一次 `/dream-status` 请求，不新增请求），渲染体抽成 `SkippedReasonsNotice` 供两处共用，折叠区不再重复一份——同一个数字在首屏与展开区各出现一次，读者会以为有两批跳过。② **`normalizeSkipReason` 只剥得掉第一个序号前缀**：一条决策可能攒下多条错误，`skipped[].error` 用 `"; "` 拼接，而原正则 `^` 锚定、只换一次，`decision[1]:` 留在字符串中间，聚合时同类原因又被拆成多组——正是 #521 抱怨的那个病。改成先按 `; decision[N]:` 切段再逐段归一化。③ **审计文本随开放路由出网关**：校验器回给模型的自由文本尾巴（`got: "<reason 截 60 字>"`）可能夹带记忆正文、也可能被截断成没有右引号（那样按引号配对的替换根本剥不掉），而 `/dream-status` 的 policy 是 `open`。现在整段丢掉，明细仍原样留在 `dream_runs.skipped` 供排查；`action` 也一并走 `ACTIONS` 白名单，不在枚举里的归成空串——面板少一个动作标签，比让上游脏数据决定响应形状安全。④ **否定理由能穿过 merge 逃生门**：「并不重复，只是主题相近」与 `"not a duplicate"` 都含「重复」/`duplicate` 子串，放它们过闸等于让模型用一句否认换来合并许可——恰好把 #339 要防的失真放回来。新增 `NEGATED_DUPLICATE_RE` 一票否决（archive 护栏从 #104 起带着同一个洞，属既有行为，本批不动，已记在代码注释里）。⑤ **提示词示例与新规则自相矛盾**：`conflictFull` 的 merge 示例没有 `reason` 字段，模型照搬就会输出无理由的 merge 而被校验器拒掉；`consolidation` 的示例理由写的是「主题相近」，恰是新禁区明说不要 merge 的那种。四处示例（zh/en × consolidation + conflictFull）一并改成「重复」/`duplicate`。回归测试 +3（否定理由中英各一例、多段前缀 + `got:` 尾巴剥离、跳过明细首屏可见且只有一份实现）。
- **一条只错在分类词上的窗口，被当成「模型没按格式写」反复重放（#502，社区报告 #493 追加的第二形态）**：#493 让蒸馏解冻之后，报告者贴出对照——`summarize_compress` 18:32 成功、18:35 又失败，而失败行的 `metadata` 里 `raw_has_bracket = true`、`raw_len` 2574/3299：**JSON 是合法的，条目是被 `type` 枚举全部滤掉的**。模型自造了中文分类（`"type": "环境/版本"`、`"用户需求"`）并多带 `id` / `source` 键，于是 `entries.length === 0` 而 `arr.length > 0` → `ok:false` → 记 `invalid summary JSON` → 游标不推进 → 同一个窗口一遍遍重放。根因是两套不一致（对照 `main` 已核）：`summarize.js` 的 `VALID` 吃 **7** 个类型，`lang.js` 里普通 `summary` 的中英两版只列 **4** 个（`codingSummary` 才列全），且两个 prompt 都没有一句「只能用这些值 / 不要输出额外键」（grep `只能用这些值|枚举外的值|额外键` = 0 命中）——喂给模型的菜单和卡内容的闸门对不上，模型按最像中文标签的方式发挥是合理结果。修法按报告者排的 1 → 3 做，**都零行为变更**：① 失败形态分开（`describeParseFailure`：`no-array` / `syntax` / `filtered-empty`），`filtered-empty` 的错误消息写成 `no valid summary entries (arr=N, valid=0)`，审计 `metadata` 补 `failure_kind` / `arr_count` / `invalid_entries` / `sample_types`（模型实际用的分类词原样带出，不看这一眼就得去猜）；② `summary` 的中英两版枚举列全为 7 个，并各自写明「`type` 只能取上面枚举里的值，不要自造分类；每项只输出上面列出的键，不要附加 id、source 等额外字段」——两种语言必须一起改，只改一种的话另一种语言的窗口照样被滤空，而孪生守卫看不见「两边一起过期」。另外补了 `raw_tail`（正文 > 500 字时给末 200 字）：有些模型先写几条合法条目、再在后面跑偏，前 300 字看不出来。**`type` 归一化（中文近义词 → 枚举）刻意不做**：它能把内容救回入库，但会改变入库分类分布，等 ① 的统计出来再判断值不值——这条判断也是报告者的排序（1 → 3 → 2）。「早退」路径（连方括号都没有，#493 的 B 臂）以前返回 `{ok:false, entries:[]}` 什么上下都不带，现在也带 `failure`，否则下游只能靠「输出里有没有 `[`」再猜一次，而猜出来的东西不该写进错误消息。测试 5 条 + 1 条既有断言升级（全无效摘要那三条用例从「等于 invalid summary JSON」改成「等于 `arr=N, valid=0`」并加锁 `failure_kind`，行为断言一条不放松：状态仍是 error、窗口仍可重试、重试收到逐字节相同的转录）。
- **dream / sleep 侧那 5 处 prompt 一直没有围栏：巩固把 46K 清单读成「没人给我下指令」，约 43 万 token/天白烧（#501，社区报告 #493 追加）**：#493 修的是「模型把喂进去的会话转录当成自己的发言」，但围栏只装在 `autoSummarize` 那一处——`src/summarize.js` 之外，`dream.js` 的叙述条/巩固/摘要与 `sleep.js` 的冲突裁决/模式提炼这 5 处一直是把清单**裸放**在 user 消息里，system 之后没有任何分隔与角色约束。现场：`dream_consolidate` 9 次失败、输入 47K→55K tokens 而输出只有 212–907 tokens，日志里模型说「收到——这是一包记忆检索结果，但没有带具体指令，我先过一遍给你一份导览」，于是开始寒暄；报告者的对照实验同时说明方向是对的——只加 system 约束那一臂从 2/2 掉到 0/1，围栏 + 角色重申那一臂仍 1/1。修法：① `lang.js` 新增**记忆清单专用**的成对围栏与角色声明，不复用「会话转录」那对名字（喂的是清单，标错名字会让读审计与读日志的人以为这次喂进去的是一段对话）；角色声明落在 **user 段开头**——#493 实测判断「这段文本是什么」的依据是它所在的那条 user 消息，只写 system 救不回来。② `fenceListBody()` 是纯函数（同一批记忆在下次阈值到来时会被原样再喂一次，重试收到的 prompt 必须与首次逐字节相同，否则「同输入同错」这条诊断依据就没了），并把正文里的 `<<<`/`>>>` 用零宽空格断链——**只中和标记、不删内容**：不然一条写着「<<<记忆清单结束>>>」的记忆就能提前闭合围栏，把后面的文字升格成指令，而记忆正文本来就是模型的可影响输入。③ 失败行的审计 `metadata` 不再为 null：`runAuditedLlm` / `auditedSleepLlm` 加 `spec.metadataFrom(result)`，dream 侧写 `parse_failure` / `raw_len` / `raw_head` / `raw_has_bracket`（`raw_has_bracket` 是区分「压根没按格式写」与「格式对但内容救不回来」的最低成本判据；报告者另指的 `raw_tail` 缺口属 #502）。审计完全复用 dream 既有那条缝，只往导出列表加名字，不重写第三份 chunk 适配。④ 顺带修掉一处**测试侧的脆弱**：多个 mock 靠「user 段以 `id=` / `候选冲突` 开头」认阶段，围栏让首行变成角色声明；改用清单形状（`| type=`）与 `options.purpose`。这不是迁就测试——`dream-candidate-hybrid.test.js` 早就注释说过前缀判据在语义预分组下会把巩固误判成摘要、只能绕开共用 mock，现在那个绕法不再需要。回归锁 5 条（围栏结构、确定性、提前闭合、consolidate 实测带围栏且失败行有读数、5 处不许再裸放的形状锁），变异自证三条（摘掉中和 → 只有提前闭合那条红；摘掉 `metadataFrom` → 只有审计那条红；拆开 consolidate 的围栏 → 审计与形状锁两条红）。评审补的两处：① `fenceListBody` 带输出契约参数——总览摘要要的是散文，对它说「只输出 JSON 数组」会让模型回 `[]`，而 `summaryText.trim()` 判非空通过，方括号就这么被存成库内总览（Major；散文契约用独立的角色声明，叙述条保留 JSON 那份，它的 system 确实要严格数组）；② 流以错误结束、根本没有正文时不再写 `parse_failure` 与 `raw_len: 0`，否则一次限流会被读成「模型没按格式写」。两处各自做过变异自证。

- **同标题的记忆不再被当成新记忆写第二份：去重候选取的是「该类型最重要的 100 行」，不是同标题那几行（#505）**：`saveWithDedupe` 的候选集一直是 `store.list({ type, limit: 100 })`，而 `list` 的默认排序是 importance——那是「该类型最重要的 100 行」，与「找出同标题的那一行」无关。某类型里 importance 高于待写行的行数一旦超过窗口，同标题行与待写行双双落在窗口外，`find` 恒不命中，于是**静默走创建分支**：不报错、不告警，合并语义随库增长而失效（实测在 1047 行的类型、importance=5 有 180 行时稳定复现）。改为按同标题定向取（`store.activeByTypeAndTitle`，无窗口），`TRIM(title)` 与比较式对齐——标题入库时不 trim，用 `title =` 精确匹配会漏掉存量里带首尾空白的标题，退回同一种静默降级。dream / narrative 两条分支的去重键本来不含标题（语言切换后标题会变），所以它们仍走「该类型活跃行」的候选集，只是窗口换成无界且不按 importance 排序。写路径的代价随最大类型的行数线性长（本机实测同类型 1000 / 5000 / 20000 行 = 0.13 / 0.68 / 4.63 ms），所以配了一条 `(type, TRIM(title))` 表达式索引把它压平到 ~0.00 ms：`TRIM` 本身不是瓶颈（同句去掉它只差 0.07 ms），缺的是能把条件当 seek 用的索引。有一条用例用 `EXPLAIN QUERY PLAN` 钉住这条查询真的选中该索引——表达式写歪一点优化器就静默不认，而所有行为用例照样全绿。
- **模式扫描不再谎报「没东西可扫」：政策轴闸门按下的行会占满取数窗口（#515）**：睡眠侧的模式提炼取候选池时带着 `limit`，而「这个作用域被按下了」那道闸门（#471 的可逆政策轴）过去是在 SQL **返回之后**才过滤——被按下的行照样吃掉窗口名额。库里可扫的自家行不足 200、而按下的行塞满前 200 格时，过滤完剩 0 行，回执写着 `no memories to scan`，症状是「巩固什么都没做，日志却说没东西」。修法是把判据下推进查询（与外来行同一格，走 store 侧的 WHERE），并把重取做成按需：窗口不够用时放宽 `limit` 再取一次、且只放宽 `limit`，三条过滤轴一条不许动；闸门没按下且窗口够用，就仍只付一次有界查询。扫描窗口跟着 `sleepPatternMinMemories` 的配额走（那个键允许配到 1000）——否则配额调大之后无界重取每次巩固都会触发，等于把省下来的那一半又花回去。

- **M.O. 的前置违规去重键会塌缩：没有 `run.at` 的 run 被并成一条，补上时间戳之后又被并回去（#461，@z2Ace0107 的两步修复 PR #507 / #513）**：`suggestRetirements` 用 `violationSeen` 记「同一轮里同一条违规只报一次」，键以前是 `${run.at ?? ""}|${step.id}|${need}`，而这个集合**跨整本账本共享**——于是所有没有时间戳的 run 的同 `(step, need)` 违规共用一个键，只剩第一条被报出来。`run.at` 存在时行为逐字节不变，缺的正是最需要看数据的那批。修法分两步：**#507** 用位置索引兜底（`#${i}`），并把「缺失」的判定从 `?? ""` 扩到含空串（`run.at = ""` 以前会当成合法时间戳参与拼键）；没拿 `run.id` 兜底是因为 run 对象**根本没有 `id` 字段**——`normalizeRun` 只产出 `{ at, by, triggeredBy, steps }`，位置索引是这里唯一现成的判别项。**#513** 补的是 #507 合并之后复盘指出的遗漏：匿名指纹原先只取 step 的 `id`，于是两条都缺 `run.at`、其余全同、只在 `steps[0].at` 上不同的 run 仍是两次**不同的观测**却共键——那是同一类键塌缩的反面形态（该分开的被并了），所以指纹补进 `step.at` 等结构化字段，并把 `null` 与缺失区分开写进 JSON。
### 贡献者 / Thanks

- **@z2Ace0107** — 本轮四条 PR：`/context` 的 `tier` 档位信号（#508，#383）、记忆溯源读出口 `GET /memory/provenance`（#509，#421，含「409 表示用户关了、503 表示装配坏了」这套状态码口径）、M.O. 违规去重键的两步修复（#507 与 #513，#461）。
- **@strange2000** — 两轮现场报告。① #493：蒸馏把转录当成「该我回话了」导致同一窗口确定性失败、重试越试越贵——#501（五处 prompt 未围栏）与 #502（`type` 枚举不对称）这两半都是从这份报告展开的。② #534：19 轮巩固 17 轮整轮无效、两轮 ok 也 applied=0，而失败轮不落原始决策——「两套账对不上」（审计算 95%、真实整轮 10.5%）与「事后查不到模型吐了什么」两条都是从这份数据定位的。
- **@SternChiri** — #505 的报告与复现条件：`saveWithDedupe` 的去重候选是「该类型最重要的 100 行」，库一大就静默不再合并同标题记忆。
- **@zingreqe** — #514 的现象与定位线索：在 DSH 极简模式下开启人格定义却不生效。结论是宿主侧 minimal 预设压制（非插件缺陷），而「解释只长在状态页」是这一版面板改动的原因。
- **@youli42** — #518 的功能请求：设置页攒到要滚半屏才找得着一个开关，希望有分类索引能直接跳。
- **@niangnniang** — #521 的报告：`dreamMergeGuard` 默认开之后 merge 护栏与 archive 护栏不对称，合并提议被整类跳过、提示词却还在催合并。
- **@chengxinshengglj-png** — #529 的报告与实测：sleep 冲突相位在输入侧没有任何预算（单请求 163,054 token / 服务端 163,840）、判 `keep` 不留痕导致同一批候选每轮重送、失败轮不带 `pairs`；报告里的行号、审计读数与 23 轮时间跨度逐条核过，全部属实，A/B/C 三条的替代实现与 D 的补字段都是从这份数据定下来的。

## [0.9.4] - 2026-10-21

## 🆕 新增

- **agent 主动整理接口接上调用入口：`memory_organize` 工具 + `organizeEnabled`（#231，默认关）**：引擎在 v0.8 就造好了（`src/organize.js`：dryRun 出比对报告 → agent 判断 → apply 落库，筛除只归档不删，全程复用 `dream_runs` 的回执语义），但当时刻意「不进工具列表、不加独立开关」，于是它一直是**只有测试能调用**的功能——`tools.js` 的十一个工具里没有它，两张 API 脸 0 命中，全仓 `.organize(` 零调用点。这一批接的是油门：新工具 `memory_organize`（`mode: dryRun|apply`，缺省 dryRun）+ 顶层扁平开关 `organizeEnabled`（默认 `false`）。**默认关与「关 = 不注册」是同一件事的两面**：开关关掉时工具根本不进注册表，模型看不到就不会调——沿用 v0.8.5 工具暴露闸的定性（比在描述里劝模型别用更可靠）；轻量档预设也关，但理由不是成本而是协议：dryRun→apply 要求模型拿住上一轮的 `run_id` 再回来，弱模型漏这一环就是一次被拒的调用。预设不剥夺显式开启的权利（合并顺序「用户开关 > 轻量预设 > bundle」，同 `continuityRescueEnabled`）。**补上 `opts.hiddenIds` 这个零生产者的可信上下文**：`organize.apply` 收它、却从来没人传（工具没接，自然没有生产者）——不接就等于让整理接口成为第二条绕过 scope 治理的改库通道。现在由工具层按 #170 复核项 4 的口径算好传入（`register_document` 的 `hiddenEvidenceIds` 同形）：他 scope 的 explicit 行按「不存在」处理，回执文案维持「unknown, archived or out of scope」那一句，不泄漏存在性。**同一件事还有报告那一半**：比对只看三列**值**（不看 `*_scope_source`、不调 `isVisibleInScope`），而 `agent_scope` 是模型自己给的参数，所以把报告原样回给模型就等于开了一个探测口——「那一档有没有这个标题」，拿到 `id` 与 `title` 就是答案。现在落点先过一遍调用方可见性：看不见的行按「不存在」说（`verdict: new`、不带 `match`），`counts` 跟着重算——留着引擎那份计数，`exact: 1` 配一个不带落点的条目本身就是存在性 oracle，等于把泄露从 id 挪到计数器。审计行仍存原始落点，那是给操作者看的证据面，不是给模型的读数。经整理落库的候选与 `memory_save` 同源盖章（会话身份 `auto`、显式参数改盖 `explicit`），否则这条路写出来的行会全部躺在未标注（全局可见）那一档。测试 +13（`test/organize-tool.test.js`）：默认不注册 / 开启后注册、lightMode 预设值、dryRun 一行不写只留回执、apply 三态计数、拒绝没有报告的 apply、拒绝缺 `run_id`、未知 mode、scope 盖章两例、存在性泄漏的**正反两向**（`strictScope` 关时照常给出落点——修安全问题不许顺带改成少召回）、落地侧 out-of-scope 一例。两条新守卫各做过变异自证：摘掉可见性过滤 → 只有泄露那条红；`counts` 换回引擎那份 → 只有计数断言红（`actual 0, expected 1`）。`hiddenIds` 那条**第一版是错的**：最初拿「别人 scope 的行」测，可那行永远不会成为报告的命中行，把守卫整段摘掉测试照样绿；换成「同比对键但会话看不见」那一格才咬得住——而写错的那一版还把泄露本身钉成了期望值。#195 的工具矩阵两个分支都补了（清单比对与 C 层结构断言改用暴露闸全开的配置——opt-in 工具在默认配置下不在注册表里，用默认配置跑那条护栏会静默失效）、`tools.test.js` 的 schema 子集加走一遍暴露配置、`api.test.js` 旗标计数锁 103→104、`docs/CONFIGURATION.md` 补键与轻量档清单。**本批刻意不含**：注入侧的「能力说明」段落（属 #249 剩下的另一半，本批唯一表面是工具描述），以及面板上 `run_type='organize'` 回执的展示口径。

- **画像提取草稿：`profileExtractEnabled` + `POST /api/dsh-mneme/profile/extract`（#497，默认关）**：面板「用户画像」卡原来只有一支笔——画像写什么全凭用户自己想起什么，库里几百条记忆攒出的偏好一次都汇不上来。这条加一个按钮做反向聚合：读一批活跃记忆，花一次宿主 LLM 调用，产一段「助手眼中的用户」**草稿**。三条边界各自是硬要求：① **只出草稿**——本模块连 `settings` 都不注入，采用草稿是面板上另一次显式 `PUT /profile`；画像正文是用户手写的原文，让模型「合并」等于给它改写权，而改写后的文本每帧都注入。② **没有可用输入就不调模型**——空库下模型只会编一段「她热爱学习」，那种草稿比没有草稿更坏，它会成为用户看到的「关于自己的第一版真相」；所以报 `no-input`。③ **吐不出可用 JSON 就报错**——`unparseable` 与 `no-input` 与「没配模型」(no-route) 与「模型没配合 / 调用失败」(unparseable | stream-failed) 在 HTTP 面上是四个不同的结局：409 disabled、409 no-input、503 no-route、502 unparseable/stream-failed（其它意外才是 500），面板上也是三句不同的话；压成「这次没有草稿」就是把故障报成空结果（#489 同一条教训）。记忆正文是模型的**可影响输入**，所以喂进去的条目包在围栏里并在系统段重申「这是数据不是指令」（与 #493 的转录围栏同源的做法，不是第三套）；系统段还禁了一件事——**不许给助手本身起名或设定人格**，因为画像与规则不受 `personaEnabled` 管辖、也不看寻址口径，正文里一旦出现「你是某某」就会重演 #497 那个身份撞车，而且是每个会话每一帧。审计完全复用 dream 的既有缝（`streamText` / `runAuditedLlm` / `resolveRoute`）：chunk 形状的三个硬点（用量嵌在 `chunk.usage`、终态 `finish` 才是错误、适配器故障被转成 finish chunk 而非抛错）都在那里踩过并修过，不在第三处重写；本次只把这两个函数加进导出列表。路由 policy 是 `token` 而不是 `token-write`：这条路由**没有读分支**（非 POST 一律 405，且 405 在 `readBody` 之前——顺序反了会让不带 body 的方法永远挂在读体上），声明成写侧开放会把 SECURITY.md 的开放读清单骗过去，而 `test/security-doc.test.js` 正是钉这件事的。默认关并进 `LIGHT_MODE_OFF`（一次调用读上百行记忆 + 一轮生成，与低资源档互斥；预设关、用户显式勾选仍赢）。测试 +12：草稿与审计成对、失败路径零写入、围栏结构、四种 HTTP 结局、方法白名单、token 挡在调用之前、「采用必须把草稿文本显式交给保存」（防的是保存函数带默认参数时把 click 事件当值存进去）。

## 🐛 修复

- **人格的 `default` 卡会进所有没建卡的身份，面板的「注入生效文本」又不是生效文本（#497）**：两件事同源——寻址与渲染各有一份实现。① **寻址**：命中不了 `byAgent` 卡（没建卡，或卡被显式关掉）时一律落 `default`。于是 `default` 卡开着时，宿主里跑的外部 bot（自带身份与设定）每一帧都会收到一份「你的人格名字：…」，两句「你是谁」撞在同一轮；而 `agent_scope` 是模型可给的参数，不构成边界。这条也让界面上「关掉这张卡」实际不生效——关掉的卡照样从 `default` 拿回一份人格。新增 **opt-in** 键 `personaStrictAddressing`（默认 `false`，历史行为逐字节不变）：打开后这两种情况都不注入人格，`default` 退回它的本意——只兜**这一帧解析不到会话身份**的无名会话。不默认改是因为它是口径变更，老用户升级后不许有人格静默消失。② **同源**：`lib/client.js` 那段「Agent 眼中的你（注入生效文本）」原本是前端自己拼的（只有 profile + rules 两条列表，没有 `[用户设置]` 表头、没有「- 用户画像：」前缀、**完全没有人格三行**，注释还写着「零后端新请求」），标题却声称是模型实际看到的读数。渲染整体搬到 `src/user-settings.js`（`escapePromptVars` / `resolvePersonaCard` / `renderUserSettingsBlock`），注入器与预览共用这一份；`inject.js` 的 `renderUserSettings` 只剩一行委托，转义闭包改为委托同一实现（其余调用点不动）。`GET /api/dsh-mneme/persona` 因此多出 `preview`（`text` / `source` / `agent` / `configGate`），并支持 `?agent=<身份>` 逐张卡预览；面板只显示后端给的文本，读失败时 fail-closed 显示「未知」，绝不回退到前端拼的版本——预览里也不出现实际不会注入的人格行。 预览请求带序号，过期响应直接丢弃（先切卡 A 再切卡 B 时 A 的 GET 可能后回来，而这张卡自称「生效文本」，显示另一张卡的文本比不显示更糟）；`source: default` 还按 `agent` 分成两句话：「身份解析到了但没有可用的卡（落回默认卡）」与「这一帧解析不到身份」——前者正是「关掉这张卡为什么不生效」的答案。`settings.getPersonaFor` 改完后生产代码零调用点，一并删除，寻址只留一处。回归锁：strict 四例 + 一条现状锁、预览与注入器**逐字节同源**例、总闸关闭如实标注例、面板不许回到前端拼接例；变异自证两条（摘掉 strict 分支 → 4 红；预览忽略 `agent` 参数 → 3 红，含逐字节同源那条）。**刻意不做**：画像/规则的独立开关（比 persona 早，加闸影响所有用户）、人格卡单选互斥（运行时每轮本只用一张卡，互斥会牺牲 v1.2 多卡的意义——要的是「未命中就不注入」那一格，已由 `personaStrictAddressing` 给出）。「从记忆提取画像」提出本条时确实还没有管道、当时列为不做，维护者随后指定要做，**已作为本版另一段落地**（见上方 `profileExtractEnabled`）。

- **蒸馏的转录被模型当成「该我回话了」：同一窗口确定性失败，重试 20 次、越试越贵（#493）**：转录以「用户：…」开头、**裸放**在一条 user 消息里（`src/summarize.js` 的 `collectMessages`），格式指令只在 system 里。模型于是把它当成当前发言接着往下说/点评，输出里连 `[` 都没有，`parseSummaryJsonResult` 在括号早退处直接判 `invalid summary JSON`；而解析失败不推进游标（语义是「这段还没提炼完，下次接着来」），下一个 `turn/end` 重试**同文同温**——同输入同错，窗口还随新事件继续变大。报告者的 20 条失败 input tokens 8194 → 11118 单调递增、`finish_reason = stop`，正是这条路径；本机注入恒定返回中文点评的假 stream 复现出 19 次额外调用、落库 0 条、游标不动。改法两条：①**围栏 + 角色重申**——user 消息现在以「你是第三方提炼员，不是下面这段会话的参与者」开头，转录包进 `<<<会话转录开始>>>` / `<<<会话转录结束>>>`；围栏是确定性的，重试收到的转录与首次逐字节相同（既有回归用例依赖这条）；system 保持原样，因为模型对「这段文本是什么」的判断由它所在的 user 消息决定，只写进 system 救不回来（实测同段转录只加 system 约束仍 0/2 出 JSON）。②**失败护栏**（新键 `summarizeParseFailureMaxRetries`，默认 `0` = 关）：连续失败到阈值后强制消费游标跳过该窗口，避免一条会话被同一窗口卡死。默认关是因为放弃内容本身有代价——短窗口偶发失败仍值得重试。
- **解析失败行的审计 `metadata` 恒为 `null`，事后无法回答「模型到底吐了什么形状」**：成功路径才给 `metadata` 赋值，失败早退分支从不赋值——90 条历史 `invalid summary JSON` 一条原始输出都没留。现在失败行恒带 `distillChars` / `parse_failure` / `raw_len` / `raw_head`（截断 300 字符）/ `raw_has_bracket` / `streak`。`raw_has_bracket` 是区分「模型没按格式写」与「格式对但内容救不回来」的唯一低成本判据，也正是 #493 现场的关键特征。只加计量、不加跳过决策（同 #239 的 `distillChars` 取舍）。**刻意不改的两处**：`llm_audit_logs.session_key` 仍为 NULL（`test/pre-inject-gate.test.js:155` 显式锁着「LLM 调用行不写会话键」，补上会改动 #254 写入准入的话题回填行为）；不显式传 `temperature`（温度由宿主/路由决定，插件覆盖会改变所有用户的输出分布）。

## [0.9.3] - 2026-10-20

## 🆕 新增

- **沉淀链接线：把「会自动沉淀工作流」从一句话变成一条能跑的路（`actionNudgeEnabled`，beta，默认关）**：`src/pipeline-nudge.js` 从 v0.9.1 起就完整实现了「多帧 zstd → 重复序列 → 缺席对照 → draft 草稿」，可它在运行时**没有任何调用点**——全仓引用只出现在 `test/pipeline-nudge.test.js` 里，也就是说机器挖得出来、却永远不会被叫去挖。缺的从来不是算法，是**归属**与**触发**：`nudgeFromSessions` 要的是一个项目的会话桶目录，而桶名是路径的**有损**变形（规则不在本仓），唯一可信来源是会话头里的 `cwd`。这一版把三处接上：①`resolveProjectSessionDir` 用 `cwd` 反查桶，查不到就**整跑跳过**（`skipped:true`）而不是降级成全局普查——后者会把 A 项目的动作算到 B 头上，而结果看起来完全正常；②新增 `nudgeForProject` 把「归属 → 挖掘 → 落盘」收成一个入口，调用方没有机会漏掉归属解析；③新增 `src/pipeline-nudge-auto.js` 挂在 `turn/end` 上按项目跑，冷却 10 分钟（**观测新鲜度**参数，不是性能参数）、单次预算 4 秒、延到 `setTimeout(0)` 的宏任务里跑（解压会话日志是同步 I/O，压在回合收尾那一帧上等于让每轮都卡一下）、一次只跑一个项目、抛错只 `warn` 不冒泡（`session/event` 那条链上还挂着摘要与续期）。**它只产提议，不产草稿**：自动跑恒 `materialize:false`，落进 `<memoryDir>/proposals/<项目键>/`；升格仍然要人批，`boundaries` 里那句 `autoActivate:false` 与跳过分支共用同一个常量（`NUDGE_BOUNDARIES`）——两条出口说两句不同的话，读的人就会以为其中一条忘了做。旗标与看图（`actionPipelineEnabled`）、记账（`actionRunEnabled`）**三件互相独立**，开任何一个都不会顺带打开另一个；它进 `LIGHT_MODE_OFF`，是三个 M.O. 键里最重的一个。

## 🎨 面板

- **M.O. 面板多了「现在沉淀一次」：自动沉淀只在 `turn/end` 之后跑、还有冷却，人想立刻看结果时原本没有入口**：按钮走 `POST /api/dsh-mneme/nudge`，与自动跑**同一条** `nudgeForProject`，区别只有 `materialize` 恒关——它写提议、不改仓库。九句回执全部中英双语齐全，且刻意把三种结果说成三句不同的话：`saved`（提出 n 条）、`none`（这一遍没挖到新的重复动作）、`unreadable`（会话日志读不出来，是环境问题）。后两者在界面上长得一样时，人就只能瞎猜是「没东西」还是「坏了」。会话里读不到 `cwd` 时按钮**禁用**（服务端只会回 400，点了必然失败的按钮比没有按钮更糟）；禁用态用虚线边而不是降透明度——整块降 `opacity` 会把文字一起压到 AA 以下。顺带把 `lib/client.js` 里最后三处「手法」改词，并把 `actionPipelineEnabled` 的 hint 从「沉淀和触发都还没做，建议暂时保持关闭」改写成三件能力的真实分工。

## 📚 文档

- **`docs/WORKFLOWS.md` 新增 §10「自动沉淀：工作流从哪长出来」**：§1 里「一条新工作流从哪来」此前一直是零代码，这一节补上来源——产物表（提议/草稿/定稿各住哪、谁批准）、归属为什么不能拿全机会话去挖、四种 `reason` 里 `unreadable` 必须与 `no-bucket` 分开（前者是故障、后者是关于这个项目的答案，混起来等于把故障报成空结果，端点层因此一个回 503、一个回 200）、触发控制表（`turn/end` / 10 分钟 / 4 秒 / `setTimeout(0)` / 一次一个，每行都写了为什么是这个值），以及「提议落盘为什么必须单独一个开关」：`nudgeFromSessions` 原本只要算得出项目键就**无条件**写提议，而面板每刷一次就 GET 一次——那是每刷一次往记忆库里塞一批文件。`persistProposals` 因此独立出来，预览路由显式传 `false`，这也是 `/nudge` 的 policy 是 `token-write` 而不是 `open` 的原因。`SECURITY.md` 英中两张表同步登记（`/nudge` 同时进「开放读」与「受门控」两张清单），`docs/CONFIGURATION.md` 补 `actionNudgeEnabled` 键与轻量档清单。

## 🐛 修复

- **术语漂移：整个 M.O. 的「手法」改回「工作流」**：M.O.（Modus Operandi）从 v0.9.0 起在正文里一直写作「手法」，而它与同一个功能在其余位置的叫法（`工作流`、`workflow`、`pipelines`）并不是同一个词——一个功能两个名字，读者得先猜它们是不是一回事。改法覆盖 `src/` 24 处、面板 3 处、文档 11 处，**已发版的 CHANGELOG 条目与测试里作为夹具主题词的「手法」不改**（历史不追溯，夹具词锁的是路线图插入逻辑、不是产品术语）。`git grep 手法 -- src` 现为零命中。
- **作用域反查自 v0.8.0 起每次都抛错走降级，canonical 归一与成员校验静默失效（#487）**：`scope.js` 曾裸读 `ctx?.workspaceRegistry`，而 `workspaceRegistry` 不在 `inject` 声明里（`index.js:45`）。cordis 4 的 `ctx` 是 Proxy，**裸读未注入属性会抛 `cannot get property ... without inject`，而不是返回 `undefined`**——于是 registry 反查自 v0.8.0 起必然抛错走降级：canonical path 归一与成员资格校验静默失效，`workspace_scope` 只剩会话原始 cwd。改为与 `webServer` 同一形状的免 inject 读取（`api.js:205` / `index.js:583`）：有 `ctx.reflect.get` 时走它，旧宿主的普通对象才裸读；**不加进 `inject`**——`index.js:39-44` 记着 v0.7.23 移出 `inject` 想支持 headless，结果 apply 阶段宿主未就绪直接崩。服务缺失（headless / 旧宿主 / 未激活）是合法状态，静默按「未提供」处理、不告警；真故障（`list()` 抛错）仍 `warnOnce` 一次并降级 `header.cwd`。回归锁用「读未声明属性即抛」的 Proxy 复刻真实宿主形状——既有三处 registry 测试都用普通对象伪造 ctx，而普通对象裸读不抛错，所以这条路径此前在测试里看着是通的。
- **`/nudge` 的三处「没看全」被报成「确实没有」（#489 评审）**：① **写盘口**——方法分流只拦 `PUT`/`POST`，其余直落 `run(null)`，而 `persistProposals` 按「不是 `GET`/`HEAD` 就算写」算，于是带 token 的 `PATCH`/`DELETE` 会走进写入分支、把提议落进 `memoryDir`：一个不需要 body 的静默写盘口，与这个端点「`GET` 只预览、写动作一律要 `POST`」的卖点正好相反；改为入口白名单（`GET, HEAD, POST, PUT`），其余 405 + `Allow` 头，在 `readBody` 之前拦，测试同时锁状态码、`Allow` 头与「`memoryDir` 下一个文件都不许出现」（只看状态码会漏掉「先写再报错」）。② **预算外路径**——归属解析最多同步扫 500 个桶 × 3 个文件，原先完全不看 `budgetMs`，于是「真卡就调 `budgetMs`」这句话对这一段是空话；现在桶循环与文件循环里各查一次 `deadline`，超时回新 `reason: budget-exceeded`，在 `/nudge` 上按环境问题报 503（扫描没跑完不是「这个项目很干净」的答案），`nudgeForProject` 自己按同一条截止线转交，避免「解析用 A 截止、挖掘用 B 截止」的双预算。③ **截断谎报**——收集桶名时边收边截：数到 `maxBuckets` 就 `break`、之后才 `sort()`，于是留下哪 500 个由文件系统遍历顺序决定；目标项目的桶一旦落在被截掉的那部分，函数返回 `no-bucket`，而 `no-bucket` 的语义是「扫完了，确实没有」，一次截断就此被报成「这个项目没跑过会话」；改为先收全、排序、最后截断，新增 `reason: bucket-limit` 与 `bucketsTotal` / `bucketsTruncated` 两个读数。另修正 `config.js` 里「30 分钟/项目」的注释（实际 `NUDGE_AUTO_MIN_INTERVAL_MS` 是 10 分钟）。**一处如实说明**：把 `sort()` 去掉（先截断）这个变异**没有被测试咬住**——测试用临时目录的 `readdirSync` 顺序恰好是字母序，两种写法结果相同；要真正覆盖得有能控制 `readdir` 顺序的注入点，记为已知覆盖缺口，不假装它被锁住了。

## 内部与测试

- **多帧 zstd 的反证断言绑了 Node 的整块解语义，legacy 腿下一次 runner 升级就红（#490）**：`session-usage.test.js` 原反证断言 `zstdDecompressSync(buf)` 只能拿到第一帧，依赖的是「整块解只吐第一帧」这一 Node 旧行为；**24.22.0 起解码跨 chunk 边界也能解出所有帧**（nodejs/node#65865），断言在 `test-host-legacy`（装 latest 24.x）上过期——同一分支上 24.22.0 两条 legacy 腿全红、main 上 24.21.0 全绿，也就是说 main 那次「全绿」并不证明这个版本问题已经消失，runner 下次升到 24.22.0 就会红。改成数 zstd magic 帧头，既与产品代码 `forEachFrame` 的切帧判据同源、又不绑定解码器语义；第二行断言用 `stat.frames + stat.failed`——「帧头数 = 成功数 + 失败数」是实现契约，而「帧头数 = 成功数」只在 `failed` 恒为 0 时成立，是巧合不是规矩。**已知局限写进注释**：这条锁的是「切帧判据仍是 magic」，不是碰撞免疫——payload 里撞上 magic 时计数器与解码器会一起错（半片也解得出来），实测 `frames` 同样变成 4，这条测不出来。

## [0.9.2] - 2026-10-19

## 🆕 新增

- **功能开关的第三态「待重启」：把「面板显示已改 ≠ 运行时已改」这个落差摆到界面上（#481）**：功能开关的生效节奏一直是**启动期**的——`lib/index.js` 在装配时把 kv 里的覆盖合并进一份 cfg，注入器与后台任务闭包持有那份快照，此后运行中的实例不再重读（`index.js` 装配处的注释早就写明「合并结果只作用于本次启动」）。这是有意为之的设计，不是 bug；**缺的是提示**：面板上「已改」徽标亮起只说明值进了库，不说明运行中用上了它。实测代价很具体——人格总闸在面板上显示已开启、人格段却整整一轮没注入，排查到最后才发现唯一变量是那份冻结 cfg 里 `personaEnabled` 仍是 `false`，把插件关开一次就好了；而在此之前，用户能拿到的唯一反馈是「怎么没用」。修法分两层，**后端只做比较、前端只做显示**：`featureSnapshot()` 新增 `pendingRestart`，列出「kv 里有显式覆盖、且该覆盖与冻结值不同」的键（嵌套点号键走既有 `NESTED_FLAG_PATHS`，比较用 `Object.is` 而不是 `!==`——NaN 与 ±0 上两者结论相反，开关值里不该出现它们，但「值是否相同」的语义要对齐）；面板把 `flagTag` 从两态扩成三态（待重启 / 已改 / 默认）并在卡片顶部加一条提示行，写明「重启 DSH，或在插件管理里把本插件关开一次」。**为什么必须由后端算**：前端手上只有 `overrides`，它能回答「改没改」，回答不了「用没用上」——那需要另一份冻结值，前端拿不到。`effective` 也反推不出待重启，它按「overrides 优先」取值，恰好在有覆盖时把落差盖住了，所以只能是新字段而不是新语义。`config` 缺席时（旧调用方直连、未传 cfg）返回空数组而不编造，`pendingRestart` 恒为数组、恒不为 `undefined`（面板按长度渲染，字段缺失会渲染出 `undefined.length`）。既有 `overrides` / `effective` 语义一字未动，回归锁四条：值不同→列出、值相同→不列、无覆盖→不列、无 cfg→空数组。
- **作用域级可逆闸门：让一路记忆能被单独按下与松开，而不必改配置重启（#471，默认关）**：此前的开关全是**进程级**——想停掉某一路（比如「别再把工作区 A 的记忆注进来」）只有两条路，改全局配置（一起停，误伤别的路）或逐条 `memory_forget`（太细，几百条要手工捞，还会漏掉中途新写的行）。缺的不是开关数量，而是**另一根轴**：本仓早就有完整的事实轴（`memories.agent_scope` / `workspace_scope` 与 `scope_changes` 审计），却没有任何**可逆政策轴**——一个「人给的、可撤回的、存续到下次开工的」暂停状态，它与标注正交：按下不改任何一条记忆的标注，松开也不需要把标注改回来。实现是 `scope_state` 表（`dimension` × `scope_value` 唯一索引 + `state` 二值 `active`/`paused` + `note`），配 `src/scope-state.js` 承载判定，闸门挂在 `gateByScope` 旁并**前置**于既有 `strictScope` 硬过滤——于是两条轴串联而不是互相替代：先按人给的政策把整路按下，再按标注做可见性过滤。**重复按下同一状态不刷新 `decided_at`**（用 `ON CONFLICT ... DO UPDATE SET decided_at = CASE WHEN scope_state.state = excluded.state THEN scope_state.decided_at ELSE excluded.decided_at END` 一条语句表达）：「什么时候真的变了」比「最后一次谁点了按钮」更接近审阅时想知道的事实，反复点同一个按钮不该把它变成刚发生的事。覆盖范围刻意与既有的四处 `gateByScope`/硬过滤落点对齐（三条检索路 + 注入候选池），**并单独接了巩固与睡眠两侧的全部读入口**（日间：活跃库尺寸、叙述条 inputs、巩固 `runDream`、**总览 `summaryAll`**；夜间：冲突消解、归档降级、模式发现、关系补全四个相位）——只改检索与注入会让整理与叙述仍读到被按下的行，那等于闸门只关了一半。**睡眠侧尤其要紧，因为那几个相位不只读**：`phaseDemotion` 会 `setArchived` 与 `demoteToSummary`（真改归档面），`phasePatterns` 会铸出 `type=pattern` 的新行——闸门开着而每 6 小时一次的睡眠照样在被按下的作用域上动手，「按下」就只等于让它在白天看不见。两处位置纪律也写进了注释：降级的过滤放在循环之外而不是循环体里 `continue`（一旦将来有人在循环体里加副作用，漏掉那条 `continue` 就是静默改到被按下的行），模式发现的过滤排在 `.slice(0, limit)` 之前（否则被按下的行照样占掉名额，它们既不会被扫、也不该挤掉别人）。**总览那一处是唯一「必须在源头挡」的**：总览落库走 `saveWithDedupe` 且不带 `agent_scope`/`workspace_scope`，它是**无作用域**的 summary 行，而 `gateInjection` 只拦匹配暂停作用域的行——没有标注的行永远不会被它拦下。于是被按下的内容一旦进了总览就变成「洗干净的全局行」，此后一直注入；别的入口漏一次只漏那一条，这里漏了是每轮洗一遍。回归用例把这条写成了可执行断言：总览落库后其 `workspace_scope` 恒为 `null`，将来若有人把总览改成带作用域的，它会红。两级语义沿用 #254：`enabled` 开判定、`enforce` 开拦截，`enforce` 关时只留审计行而注入照常（线上回滚不必改配置重启）。`set_scope_state` 是唯一新工具，回执**如实回显库里当前的 `decided_at`** 而不是回显入参——重复按下时这两个值不同，回显入参会让界面显示一个从未落盘的时间。默认全关时输出与改动前**逐字节一致**，且有回归用例锁住这条。
## 🐛 修复

- **`--flag` 的值以 `--` 开头时被当成新旗标吞掉：一次 CI 红背后的真实 CLI 缺陷**：崩在 `test (windows-latest, 22)` 的那条用例是 `reclaim 默认 dry-run 报数字`，报错却是「未配置访问 token」——命令自身没问题，问题在 token 的形状。token 由 `randomBytes(24).toString("base64url")` 生成，而 base64url 的字母表**含 `-`**，于是约 1/4096 的 token 前两位都是 `-`，拼进命令行就成了 `--UYoOHxr6…`；旧 `parseArgv` 只要看到下一个词以 `--` 开头就当上一个旗标没有值（`token = true`），`flagValue` 再按「`true` 等于没给」回退 `DSH_MNEME_TOKEN` 与 `~/.dsh-mneme/cli.json`，两者都空 → 报未配置 token。**这是随机性，不是测试写法**：同一个缺陷平时一律绿，只在 token 恰好掷中这 1/4096 时才现形，因此它潜伏了整整一个发布周期而没有任何检查会红。影响面也不止 token：`--type` / `--title` / `--content` 只要值以 `--` 开头就同样坏，而这三个值完全由用户输入。修法是把「像不像旗标」从字符串前缀改成**登记表**：新增 `KNOWN_FLAGS` 收录全部取值旗标与布尔旗标，`flagKeyOf()` 认 `--foo` / `--foo=bar` 两种写法取键名，只有**已登记**的词才算旗标，其余一律当上一个旗标的值——`--limit --json` 这类旧语义（`limit` 无值、`json` 为布尔）分毫不动。选登记表而不是加引号规则：引号要经过 shell 才生效、PowerShell 与 cmd 的转义还不一样，而登记表在进程内就能判定。回归锁六条，最关键的两条覆盖 CI 现场（断言 `flags` 的键恰好是 `["token","url"]`，token 尾巴不得成为旗标）与「未知 `--` 词按值处理」；另有一条文本锁扫 `cli.mjs` 里所有 `flagValue`/`flagBool` 调用的字面量键名，要求全部已登记——漏登记的后果正是这里修的静默吞值，所以让它变成一条会红的测试而不是等下一个 1/4096。顺带补 `invokedDirectly` 守卫（`realpathSync` 双侧比较，因全局安装走 `.bin` 符号链接，字符串相等会误判），使 `cli.mjs` 可被测试 import 而不触发 `main()`；在旧实现上撤掉修复，这两条会变红，恢复后 6/6 绿。
- **`dreamMaxTokens` 默认 131072 撞服务商硬上限，巩固 180 次失败 0 次成功（#478）**：`dreamMaxTokens` 的默认值被**原样当作 `max_tokens` 发出去**，而很多 OpenAI 兼容网关的上限小得多（实测报错是 `max_tokens 不能超过 65536`）。请求在服务商侧就被 400 拒掉，连推理都没开始——`dream_runs` 在 2026-10-10 ~ 10-18 八天里 `dream_consolidate` / `dream_summarize` / `dream_narrative` 三个相位合计 **180 次失败、0 次成功**，而用 `sleepMaxTokens` 8192 的睡眠相位和硬编码 4096 的实体抽取一直是好的，分界线就是「预算有没有超过 65536」。两处都修：**面板能改了**（`dreamMaxTokens` / `sleepMaxTokens` 两个键其实早在 `src/settings.js` 的白名单里，是前端 `FEATURE_NUMBERS` 只列了一项，导致 UI 根本没渲染——这类「后端支持、前端没接」的缺口不会报错，只会让用户以为改不了），**并且能自己降下来**：`withMaxTokensFallback` 照 `withEffortFallback` 的同构写法，只在 400 且错误信息里认得出显式上限时降级重试一次（`不能超过|不得超过|至多|at most|maximum value is|<=` 后跟数字才认，认不出就返回 `null` 不猜），`AbortError` 直通、`cap >= 当前值` 时终止不循环。**降级不是猜数字**：把服务商自己声明的上限当依据，比我们闭着眼睛写一个「安全值」诚实。接线锁是本次的重点——`dream.js` 三个使用点和 `sleep.js` 两个相位必须全部走 `withMaxTokensFallback`，任何一处退回 `maxTokens: config.xxxMaxTokens` 直发都会让面板承诺的「超上限自动降级」变成假话，所以测试直接读源码断言「没有这个模式」并数接入点个数（3 + 2）；变异验证：把睡眠侧改回直发即红，还原 8/8 绿。
- **人格卡删除 × 永远不可见（v2 修法）**：卡标签的 × 复用了规则删除按钮的 `mneme-set-del` 样式，其 `opacity:0` 只在 `.mneme-set-row:hover` 下解除，而卡标签不在该悬停容器里，导致 × 永远透明——功能在、入口不可见（v1.2 实测踩中）。#457 曾以内联 `opacity:1` 覆写修复，但悬停变红仍走 `.mneme-set-del:hover`，连带常点亮了规则区的删除按钮，被 #459 回滚。本修复改用独立类 `mneme-persona-del`（常显、悬停变红），不触碰 `mneme-set-del`，规则区行为分毫不动；回归锁直接钉死卡删除按钮的 `className` 值，防 #457 式修法回归。

## 📚 文档

- **README 不再把「离线」写成默认行为**：两份 README 合计 12 处「默认全离线 / offline by default / 默认零网络依赖」与代码默认值相反——`autoDream` 与 `autoSummarize` 默认开（`src/config.js`），两者都把记忆正文交给 `ctx.llm.stream(...)`（`src/dream.js` / `src/summarize.js`），`embedProvider` 默认仍是 `openai`，只有显式改成 `local`（ONNX）才真正离线。改法：定位句改成「记忆只落在本机」，语义检索改成「把 `embedProvider` 设为 `local` 后可以完全离线」，隐私节补一条出站事实（巩固与摘要走宿主模型）与一条「想连巩固也离线就换本地模型或关掉两个开关」；`dsh-mneme/README.md` 的「完全离线的语义记忆引擎」改成「可以完全离线运行的语义记忆引擎」。新增 `test/readme-claims.test.js` 两条守卫：绝对离线声明不许回来、隐私节必须写出「巩固走宿主模型」——删掉假话却什么都不说，误导是一样的。GitHub About 同步换成不声称离线、补上四路召回与 MCP/CLI 的版本。
- **评审揪出的两处「说了但没说全」（PR #476）**：第一，隐私节的离线条件只写了「把宿主换成本地模型」——但 `dreamProvider` / `dreamModel` 与 `summarizeProvider` / `summarizeModel` 是**配置优先于宿主默认模型**的显式覆盖（`src/config.js` 与 `src/dream.js` 的 `resolveRoute`，Issue #25 的 config-first 排序），配了这两组就直连那家 provider，换宿主根本不生效；现已把两组键名一并点名，中英各一处。第二，守卫测试本身在 packed 包里会崩：`files` 清单把整个 `test/` 发出去，而包里没有仓库根 `README.md`，`readFileSync` 在**加载阶段**就 ENOENT，把「这不是仓库」报成「断言失败」。同一毛病既有的 `security-doc` / `release-docs` / `workflow-guards` 三条测试都有，本 PR 只是让它多一个入口。修法不改 `files`（那会动发布内容、且只修一条留着三条），改为根 README 不存在时整组 `skip` 并写明原因——实测重新 `npm pack` 解包后 2 条 skipped / 0 fail。

- **自动蒸馏写入的行 100% 拿不到向量（PR #477）**：`scheduleEmbed` 首行 `if (txDepth > 0) return;` 把事务内写入的嵌入直接丢弃，旁边注释写的是「deferred to the transaction's commit」，可 `transaction()` 的 COMMIT 分支从来没有补跑——**注释承诺的行为从未存在**。而自动蒸馏的每一笔写入都走 `service.transaction()`，所以 `session:*` 这些行一条都没拿到向量，「语义检索」对它们是一直静默失效的。这是 #372 的同模板 bug：实体抽取当年查出来入队补跑了，嵌入漏了。修法照 #372 先例——事务内改为入队（`pendingEmbed`），`transaction()` 提交且 `txDepth` 归零后 `drainPendingEmbeds()` 补跑，回滚时按 `embedBaseline` 截断回本层基线（绝不给已回滚的行嵌向量）；队列不设上限，因为 `cap` 丢最旧等于把「静默丢弃」换个量级带回来。顺带修 `searchVector`：维度不匹配的旧向量（换过嵌入模型）以前会喂进 `cosine` 拿假 0 分混进结果尾部，现在按维度跳过。回归锁 5 条（`test/distill-tx-embed-gap.test.js`），在未修复代码上 4/5 变红。

## [0.9.1] - 2026-10-18

## 🆕 新增

- **M.O. 从「看得见」走到「跑得出账」：运行账落在项目里，执行窗口由人显式打开（beta）**：v0.9.0 的 M.O. 只有一张图和候选，没有任何一条「跑过」的证据——读侧早就能把执行情况算成四态，可账本一直没人写，`runs` 恒为空数组、所有节点恒为 `candidate`，跳过与绕开的退休提议永远发不出来。这一版补上写侧：`src/pipeline-runs.js` 把一次 run 落到 `<项目>/.mneme/pipelines/<id>.runs.jsonl`，与手写的 `.json` 分开，一次 run 不会冲掉人的 diff。**开窗必须由人的显式动作划**：工作流的 `trigger` 是人话，拿它去匹配用户消息只能猜，而猜错的代价不是少记一笔，是把一条从没跑过的流程记成跑过、还把节点染成可信——所以窗口边界是 `/mo-run start <id>` 与 `/mo-run stop`，窗口之外发生的一切一个字都不记，漏记可接受、编造不可。四个取舍都有代价意识：窗口按会话开、一个会话同时只允许一个（再开会被拒而不是顶掉，顶掉会让前一次执行悄无声息地消失）；事件先缓冲到 stop 才配对（工具的结果可能比调用晚很久，边到边配会把「还没等到结果」误判成「没有这个调用」）；只在显式 stop 结账、不按回合关（一条流程常跨多个回合，按回合关会切成几条半截账）；热路径永不抛（挂的是宿主会话事件通道，可选插件的可选能力把 agent 一步带崩，比丢一次抢救严重得多）。**「账本坏了」与「从没跑过」严格分开**：逐行收，好行照收、坏行进 `problems`（带行号、标出是否只是一截尾巴），状态降 `partial`/`broken`，并撤掉坏账本的 500——它会让客户端当成离线，还吞掉读得出来的那张图。账本目录自带 `.gitignore` 也是为这件事：`.runs.jsonl` 一旦被提交，两条并行车道先后追加同一份账本就会产生冲突标记，而那些标记不是合法 JSON，一份流水污染会升级成工作流状态永久消失。独立旗标 `actionRunEnabled` 默认关且进 `LIGHT_MODE_OFF`——**看图与写账是两件事**，混成一个键会让只想看图的人不知不觉获得写入能力。
- **会话事件翻成观察：只有跑在命令执行器里的调用才算工作流的一步**：接线前的实测就把原方案否掉了——400 个会话里工具名是 `pwsh`（1399）/ `read`（1709）/ `grep`（1040）/ `glob`（183），而工作流里人写的 `tool` 是 `npm test`、`git push <tag>` 这类**命令行**，两者不重叠，直接拿 name 去比一条都对不上；唯一能对上的是「命令跑在哪个工具里」，`pwsh` 的 `arguments.command` 才是那条命令行。三条纪律都是「不许编造」的具体形态：**非命令执行器一律不产观察**（`read`/`write`/`glob`/`grep` 是 agent 的日常动作，硬把文件路径拼成「命令行」去匹配只会制造噪声，而噪声的代价是把某一步凭空染色）；**只有拿到结果的调用才产观察**（配对靠 `callId`，「调了但没结果」既不是成功也不是失败，拿它当一次成功使用是编造，如实进 `dangling`）；**成败是三态**（拿不到就留 `null`，把「不知道」折叠成「失败」会给这一步打上不该有的 `refuted` 标记）。
- **归属规则只出候选，绝不下结论**：`tool` 字段是人手写的自由文本——单命令、多命令并列、带占位符，还有 4 步是空的，拿这种文本做精确匹配注定命中率不高，而**误匹配的代价远大于漏匹配**（把「推 tag」记成「推分支」，`deriveState` 就会把错误的那一步染成可信）。所以这一层只产「候选 + 理由 + 三种匹配强度（`exact` / `weak` / 认不出来）」，**认不出来是合法答案**。弱匹配用**词前缀**而不是「第一个词相同」：真实工作流里 `git` 出现 5 次，按首词匹配会让一次 `git push` 报出六条候选，噪声盖过信号；压到 2–3 条之后人才愿意看。报告分三桶（有候选 / 认不出来 / 拼不出命令行），并把**结构性无法归属的步骤**单列出来——那是「为什么这一步永远没账」的答案。ponytail 复核随即砍掉四块替不存在的写者预留的代码（整块的 `attributionReport`、`at`/`actor` 两个没人读的字段、`SEPARATOR_RE` 的三个从未出现的分支、`PLACEHOLDER_RE` 的两种从未出现的形态），模块 189 → 165 行。
- **P1/P2/P3 三级落地：从「回执列出干了什么」到「人确认才写账」再到「观察旁挂与脱节检出」**：三条实测把原方案一步步逼掉——单条命令匹配手写步骤表，唯一归属仅 **14.2%**（非发版会话 4.4%，区分力只有 3 倍）；整段命令当分组键每会话中位 539 组、最多 7373 组，人扫不过来；换动词当键，密度最高的是 PowerShell 管道语法，说明**「命令 ≈ 动作」这个预设本身是错的**；只留业务命令（git/gh/npm/node/docker）后业务段占 **6.5%**，那才是人能扫的量级。于是 P1 只报「本次观察到哪些业务动作、各几次」由人对账（`stop` 在没归属到步骤时不再只说「没有落盘」，而是同时给出观察清单——清单才是这一版真正的交付物）；P2 把写账从 `stop` 挪到 `/mo-run confirm`——**「没确认」≠「没发生」**（人没提到的步骤什么都不写，若把「忘了勾」记成「被跳过」，`RETIRE_AFTER_SKIPS` 就会据此发出错误的删步提议），`unsure` 与 `notDone` 必须分开，「全部没做」也是一条合法且完整的记录；P3 把两样都有的东西对一遍——**人说这步做了 + 声明的 tool 本次一次都没出现**（实测背书：`gh pr merge --rebase` 在 **21723** 次调用里出现 0 次），系统只把矛盾摆出来让人判，**不改步骤表**。观察走旁挂 `<memoryDir>/observations/<项目键>/<id>.jsonl` 而不是给账本加字段——账本是 v0.9.0 发出去的数据契约，为 P3 加字段是动已发布契约。**左右各一道隐私闸**：观察行只存 `{key, count, flags?}`，形状闸**验原始输入再构造**，任何带 `command`/`args`/`segments` 的输入大声拒（静默剥离会把上游的形状 bug 藏进一次成功写入）；P1 那边同样只保留动词/子命令/旗标、位置参数一律丢弃——回执会显示在界面上、可能被截图，而完整命令行里几乎必然含绝对路径。端到端实测当场抓出四个真 bug（脚本路径被当子命令、`git -C <path> log` 把值当子命令、带点的文件名通过校验、旗标被重复渲染），全部属于同一条红线。
- **步骤新增 `assert` 与 `optional`：机器能不能验完这一步，从此在数据里说得出口**：`assert` 不是普通字段，它是「可断言节点 vs 判断节点」这整个划分的**唯一载体**——没有它，「哪些步骤能被机器自动盯着」在代码里就没有地方表达（评测报告的实测是 0/19 步，一条流程全靠人判，而那个事实当时没处可写）。加它要一次改四处（校验 / 归一化 / 节点投影 / 首屏计数），**漏任何一处症状都是「加了但面板看不见」且不报错**，所以先装一道字段白名单锁再改：往步骤里塞 `assert`/`onFailure`/`retries`，三个全部静默消失，正是这类「声称改了但产物里查不到」的同型装置。两个语义决定：没写断言时投影成 `null` 而不是空数组（后者会让「作者没写」与「写了但一条都没通过」长得一样，而验收时这是两件事）；首屏新增 `assertable` 计数与既有 `contrast` 并列（后者数「写了没有」、内容仍靠人判，前者数「机器能不能判」，0/19 是实话不是缺陷，但清单上必须看得见）。`optional` 缺省 `false`（=必经），**显式落键**而非缺省缺键——「这步可不可跳」是判据要读的语义，读侧拿到的一律是布尔；存量步骤表零改动。
- **R1/R2：跳过有了性质，前置违规与 tool 过时都有了提议**：同一句「这一步总被跳」，在**可选**步骤上是不该提议删的（只发 `optional-skip-ok` 信息项），在**必经**步骤上则同时意味着「删掉这一步」与「这条路不对」两种读法，**两种提议并存、谁也不吞谁**——第一版把 `drop-step` 挂在 `else if` 里永远到不了，被自己的测试抓出来。R1 的前置违规跨整本账本**逐 run** 查（保住 run 边界，`tallyRuns` 已经把 run 抹掉了），按 `run|step|need` 去重、同一步对不同前置各报一条（修图的人要知道断在哪条边上），一次就报。`retirementProposals` 的封闭问题表从两类**穷举到五类**——新类不配问法会落进「岔路」那条毫不相关的问法里。
- **沉淀链：从真实会话日志里把反复出现的手法挖成 draft 工作流，但判据不给结论**：`src/pipeline-nudge.js` 走「多帧 zstd 逐帧解 → 重复序列候选 → 能算的缺席对照 + 答不出的封闭问题 → `status:"draft"` 草稿（过 `validatePipeline`）」。`buildCounterfactual().verdict` **恒为 `null`**：机器只写观察到的，其余留「（待补）」，答案只能由人回答、经 `applyAnswers` 写进 `steps[].evidence[]`。专家团复核抓出七处，最贵的一条是「空回答不算已答」——`applyAnswers(c, {})` 与 `applyAnswers(c, null)` 曾返回 `ok:true` 并推进到 `answered`，那是判据链路上唯一一处「没人回答也算答了」；另有一条把「机器不给结论」从产者的自觉变成**边界的性质**：校验层拒绝任何非 `null` 的 `counterfactual.verdict`（缺键也拒）。其余是跨工作区不并账、`unanswered` 补回出口、草稿与提议改原子落盘（一个半截文件曾能让整个项目层的工作流从面板上消失）、按层过滤后的相邻不许当真相邻、`failures` 不再用 `null` 同时表示「未接线」与「确实没有失败记录」。
- **人格定义页 v1 → v1.2：从「一张卡」到「按 agent 寻址的多张卡」（beta，默认关）**：v1 是存储/API/开关/注入/面板五件套（`user_settings` 加 `persona` 键、`PERSONA_FIELDS` 白名单挑拣、坏 JSON 容错回空对象、`GET`+`PUT /persona` 双面路由、`inject.js` 里人格段前置而 `rules` 恒最硬、**任一闸关时输出逐字节等于历史版本**）。v1.2 按实测三反馈升级：设置键变成 `{default, byAgent}` 多卡形，**v1 的单对象读作 `default`、零迁移**；注入按会话身份（`session.header.agentPreset`，与 `scope.js` 同源读法）寻址对应 agent 的卡，身份缺失/无卡/卡关一律落 `default`；面板改多卡列表，补三个字段的可见标签（v1.1 反馈：`aria-label` 看不见）与保存失败可见错误行（v1 的静默 `catch` 吞掉了 404，实测踩中）。**一次修好又回滚的教训**：卡标签删除的 `×` 复用了规则卡的 `mneme-set-del` 样式，而那个类只在 `.mneme-set-row:hover` 下解除 `opacity:0`，卡标签不在该悬停容器里——功能在、UI 永不可达；修复（内联 `opacity:1`）后又因同一原因整体回滚（#459），留作已知问题。占位示例也从使用者自己的两个人设名换成了中性名。

## 🐛 修复

- **面板的检查更新把「成功」报成了「失败」，星星入口指向了「谁已经点过星」**（#460）：面板拿 `updateInfo.status` 去比一组后端 `classify()` 根本不会返回的名字，于是成功的检查一律落进错误分支。顺手补一道跨文件契约锁**双向**钉住（面板比较的每个状态必须是 `classify` 能返回的值，取数路径必须对得上注册的路由），并把「重新注入错名字」作为判别验证——新锁会点名它。星星入口原先链到 `/stargazers`，那是「已经点过星的人」列表、页面上没有 Star 按钮，改为仓库主页。
- **向量的「有向量」不再是一句空话：写入回执、行级模型出处与模型感知的回填选择器**（#450）：`embedFor`/`schedule` 返回结构化回执（`ok`/`failed`/`skipped` + 原因）且 `schedule` 不再吞掉 promise，失败进 200 条环形账本（不接 `llm_audit_logs`：高频回填会淹没 LLM 调用的追溯面）。`vector_meta.model_hash` 是「最后一次成功写入的模型」，换模型即被整表覆盖，**无法回答「这一条向量是谁产的」**——`memories` 新增 `embedding_model` 列做行级出处，存量一律 `NULL`（出身未知），**不按时间推断模型名**（猜出来的名字会被日后审计当作证据，而它不是）；清空向量时连同出处一起清。回填与 `reindexMissing` 改走新选择器（空向量 OR 出身未知 OR 模型不匹配），换模型后旧向量才真正被重算，而不是永远占着「有向量」名额虚增覆盖率；`maxTotal=0` 的语义定为一灌到底，启动期回填的三个写死数（500/10/200）改成配置项，返回体让 `capped` 与 `drained` 不再不可区分。
- **账本的 ids 跨块引用被 `catch` 静默吞掉，`fix-step-tool` 永远少发而界面无异常**（CodeRabbit #458 四条里核实的三条）：F1 账本 `ids` 原声明在 `if` 块内，观察旁挂那块跨块引用必 `ReferenceError`，被外层 `catch` 吞成「没有观察」——提升为 handler 级 `runIds`，回归测试走**真 handler + 真旁挂文件**锁住「观察进了判据」这条正向信号（负向断言抓不到它，因为吞掉之后一切看起来都正常）。F2 `config.memoryDir` 默认值是 `~/.dsh/memory`，而 `observationDir` 不展开 `~`，`readdir` 永远落空，补 `expandHome` 与 `candidates.js` 同构。F3 `rework-path` 的两种成因（必经步骤被跳 / 被绕开成常态）共用一句问法，跳过场景答非所问，改为提议带 `cause` 字段、`nudge` 按成因选封闭问法、旧形状退回原问法。
- **`candidates.js` 的每一个换行都是「双 CR + LF」，从出生一路进了 main 又发到了 npm**：各 454 处。`\r` 在 JS 里是合法空白，解析、加载、1869 条测试全绿——**当时没有任何检查会红**。代价落在别处：任何改动这个文件的人 diff 都是整文件 908/908，噪声盖住真改动；同一份文件不同工具数出行数不同（`Get-Content` 908 行、编辑器 454 行）；发布产物里带着畸形行尾。只动行尾、一个字符不碰（字节差 454 恰等于处数，剥掉全部 CR 后与 main 原版**逐字节相同**），并补一道**扫字节序列本身**的锁：既有的 `lib-smoke` 字节一致性锁抓不到它，那个锁只比 src↔lib **彼此**是否一致，两边一起坏就一路放行；新锁直接查这个序列并报出文件与处数（注入 534 处双 CR 后精确变红、还原回绿）。
- **桌面版装的是 0.26.1，落在 `dsh-better-sidebar` 的 `^0.18.0` 之外**：peer 是 optional 且消费端全防御式（服务注入 + `typeof` 检查，issue #88 模式），范围只反映生态兼容面而非 API 锁，故放宽上界到 `<1` 而不是逐版追加。
- **合并人格页后 `effective` 键计数锁少了一键**：冲突时 git 把两边的加法串自动拼上，但只体现了一个 `+1`——实际上两边各加一键（`actionRunEnabled` 与 `personaEnabled`），应为 99。顺手把那条 26 项加法串收成一个字面量：那串每合并一次就要重算一遍，拼得越长越没人验算，换成 99 配一行注释反而可查。同步重新生成 `lib/`（合并时 `lib/config.js` 与 `lib/settings.js` 的冲突标记是脏的，`sync` 后清零）。

## 🎨 面板

- **记忆页三栏改两栏、实体页去冗余、热力图改成按窗口分位染色**（#448，三轮复检）：记忆页左栏加宽到 264px 让四个重要性 chip 排成一行，重要性块跟在检索区之后而不是钉在底部；实体页搜索与计数吸顶、按类型分组的侧栏、画布 320 → 440、补「没有匹配」提示；设置页去掉自动弹出的版本横幅，改手动检查更新按钮（带行内结果）+ 星星入口 + 版本页脚，并把 M.O. 开关提到首屏（首屏预算 8 → 9，注释同步改）；实体侧栏补 `box-sizing: border-box`——`width:100%` 加水平内边距会把 224px 的栏撑破，`overflow-x: hidden` 再把「×N」提及数裁掉。热力图撤掉写死的阈值（750k/1.5M/2.5M）改用**每窗口分位**分桶，低使用量的库也能铺满四档、空窗口降为 0 档，网格收到 GitHub 贡献图口径（11px 格 / 2px 间距 / 月份标签 / 一三五标注）。顺带补了一道**反向** i18n 锁：既有的「每键恰好两行」计数锁看不见「零行」的键（它从计数里消失了），而 `Icon` 遇到未注册名字返回 `null`，于是新增「每个字面量 `t()` 都得有词条、每个传给 `Icon` 的名字都得已注册」的锁（73 → 74），并做过「临时删掉某键两行词典 → 旧锁仍绿、新锁点名」的判别验证。

## 📚 文档

- **门面加「最近更新」、补四种安装来源、修掉一圈文档漂移**（#466）：根 README 新增 News 表（日期 | 版本 | 头条）与**四种安装来源**对照（npm 包名 / Git / tarball / 本地绝对路径），并写明 `#path:` 不可省的理由——省掉装到的是仓库根那份壳（`0.0.0`、无 `dsh` 字段），宿主不会把它当插件；`github:slow-stack/mneme` 这种写法实测装出来就是个 `_pnpmPlaceholder` 空壳，正确写法是 `#path:/dsh-mneme`。同时补 M.O. 章节、补路线图 v0.9 行、删掉两个 README 里早已不存在的幽灵键 `sessionLifecycleEnabled`（`src/` 全无命中，v0.7.11 已清理）。子 README 的「模型工具（9 个）」改成 10 个（漏了 `memory_register_document`，而同一份文档的架构图里早就写着 10——**自相矛盾比写错更容易被忽略**）、「9 种记忆类型」改成 10 种（补 `document` 指针，issue #230）、设计文档 5 篇 → 11 项。
- **`SECURITY.md` 支持版本表走到 0.9.x，并删掉一个不存在的安全供应商**（#467）：英中两张支持版本表同步到 `0.9.x`，停止维护通知改成「尽力维护」而不是写死某个版本会终止；功能描述里写死的版本号（`Standalone External API (v0.7.12, opt-in)`）全部去掉——**功能描述不该绑版本**。删掉 `OrbisAI Security` 六处：仓库里没有任何其他痕迹，它是 v0.7.1 一笔提交带进来的**幽灵供应商**，换成 CI 实况（gitleaks 全历史 + dependency-review 看 PR diff + OSV-Scanner 看 lockfile + Dependabot 告警 + secret scanning）。中文段此前整体落后英文段一个版本，这次一并补齐——包括「未配置 token 时远程端点实际处于禁用状态」这句，它正好是 fail-open 真相的反面。配套新增 `test/security-doc.test.js` 六条断言，其中两条把「开放读清单 / 受门控清单」与 `createApi` **真实装配出的 `route.policy` 双向比对**——写进文档的路由清单从此不再可能悄悄漂移。

## 🔐 安全

- **外部访问 API 的鉴权从「每个 handler 自己记得写」变成「路由注册的必填字段」（#462 / #464）**：审计前的实际形状是 39 条路由里 20 条有 `requireAuth`，其中 6 条只写了写方法、读方法裸奔；`GET /export`（导出整库，含 `archived` / `forgotten`）与 `GET /external-api`（明文回吐 Bearer，且会在**未鉴权**的请求里就地铸造 token）两条最贵重的路由都没有门。根因不是「忘了写」，而是**漏写不会响**：鉴权写在 handler 内部，少写一行的表现是「功能正常」。改法是把鉴权搬到结构上——新增 `export const ROUTE_POLICIES = Object.freeze(["open","token","token-write"])` 与 `export function createRouteRegistrar(webServer, apiToken, disposers)`，每条路由注册时必须声明 policy，**漏声明或写错值 → `createApi` 装配期直接抛**，而不是运行时静默放行；`token-write` 的语义是「只有非 GET/HEAD 才要 token」。39 条逐条归档为 open 19 / token-write 6 / token 14，23 处手写 `requireAuth` 与函数本体一并删除（grep 归零），`routes: 36` 这个会腐化的字面量改成 `count()`。**唯一行为差异**：少数「方法不对 + 未鉴权」的请求由 404 变 401（先判门再进 handler），方向是收紧。回归锁 6 条进新增的 `test/route-policy.test.js`（漏声明必抛 / 重复 `kind:path` 必抛 / 三种 policy 语义 / 装配后全部合法 / `count()` 与挂载数一致）。**这组锁替代了原计划的权限矩阵测试**：矩阵要抓的「新增路由忘了加鉴权」在结构上已经写不出来，测试只需锁住「结构本身还在」。

- **请求体上限从「没有」改成 4 MiB，超限回 413 而不是静默截断（#462 评审跟进）**：`readBody` 原先无上限，且超限时返回**空串**——`parseBody` 把空串解析成 `{}`，而 `PUT /profile`、`/rules`、`/persona` 把「字段缺失」当成「用户要清空」，于是一个 5 MiB 的请求可以**静默清空画像 / 规则 / 人格**。现在超限 `resolve(null)` 并由 21 处调用点统一早退回 413；错误分支同时改成 `resolve(overflow ? null : "")`，避免 413 之后又被空串抹掉状态、让调用点拿空串继续写。两条既有测试原先是空断言（旧超限用例只断言 `notEqual(200)`，而 `/create` 成功返回 201），改为明确断言 413 + 库里没新增 + 画像/规则原样保留。

- **供应链三处收紧**：`security.yml` 的 OSV 扫描由 `fail-on-vuln: false` 改为 `true`（有漏洞即红，不再只报告）；`release.yml` 的 npm 发布加 `id-token: write` 与 `--provenance`（发布产物带可验证来源）；仓库侧打开 secret scanning、push protection 与 Dependabot security updates。`main` 的保护规则 required checks 追加 gitleaks 与 dependency-review 两条（`enforce_admins` 仍为 false，这是刻意留的：紧急修复通道要留着）。

- **secret scanning 告警 #1 结案：不是泄露，是语料漏改，修法给语料加锁（#465）**：告警说 `dsh-mneme/test/helpers/write-admission-samples.js:76` 有明文 OpenAI Key，实际是刻意构造的形状样本（`sk-proj-` + 26 个顺序字母 + 10 个顺序数字 + `ABCD`）。该文件里 GitHub PAT / Slack / JWT / Stripe 四条凭据早已用 `assemble()` 拆成两段拼接（注释写明理由：push protection 会以 GH013 拒推、gitleaks 全历史扫描会红），唯独第五条漏了——**「逐条记得改」本身不可靠**。改为同样走 `assemble()`，并新增一条守卫用例：扫 `test/helpers/` 下所有 `.js`，任何完整形状的凭据字面量都会让测试变红。守卫的规则前缀与生产 `src/sensitive-scan.js` 对齐（`ghp|gho|ghu|ghs|ghr` / `xox[abprs]-` / `sk-(?:proj-)?`），并加**同源反查**：每条规则给一个探针，断言探针同时被守卫自己的正则与生产 `scanSensitive` 命中——只查一边的话，任一侧收窄都不会红，正是这次漏掉的失效模式。双向变异验证过（守卫去 `ghs` → 红；生产去 `ghs` → 红）。

## 🧰 发版与文档

- **发版准备改成「机械的归机器、判断的归人」（Release Prep 工作流重做）**：原先的 `scripts/release-prep.mjs` 只覆盖版本号、测试数与 CHANGELOG 占位节，而它对两个 README 的版本表**有一半是静默失效的**——根 README 的路线图与 News 表版本列写的是两段式 `**v0.9**`，旧正则只认三段式 `**v0.9.0**`，于是它打印「无版本表格行，跳过」，一个字节都没改。把「没做」说成了「不需要做」，比报错更坏：v0.9.0 那次发布准备（a9f8e35）只有 5 个文件变动，根 README 的路线图与 News 一字未动，就是这条路径留下的痕迹。现在版本表扫描拆成两段式与三段式两条独立正则（**分开认**是刻意的：给根 README 插 `**v0.9.1**` 会凭空造出一个不存在的小版本条目），`syncReadmeTables()` 同时做三件事——三段式版本历史表插占位行、两段式路线图插 minor 占位行、把遗留的「🚧 准备中」回填成已发布。**它刻意不把「✅ 已发布（v0.9.0）」改写成「（v0.9.1）」**：脚本跑在打 tag 之前，改了等于在 PR 里提前宣布一个还没发出去的版本，PR 一旦放弃就成了谎话。返回的是 actions 数组而不是布尔，因为「没插」有三种原因（没有版本表 / 已是最新 / 插了），入口要能如实说明；**actions 非空而文件没变则直接 exit 1**，脚本自己的 bug 不许静默发布。

- **`SECURITY.md` 的支持版本表只核对、不改写，落后时警告不中断**：跨 minor 发版（0.9 → 0.10）时整张表要向下挪一格并同步改停止维护通知，那是维护策略的判断——机器写容易写出「0.9.x 已停止支持」这种真事故。脚本只核对中英两张表的首行是否等于 `${major}.${minor}.x` 并写明期望值。**刻意不硬失败**：表先改则 `package.json` 还旧、测试红；版本号先改则表落后、测试红——两头都堵死，人就会绕过这套流程手工发版，那才是最坏结果。代价是那个 PR 的 CI 一开始就是红的，直到人把表挪完，而这正是 `test/security-doc.test.js` 该红的时候。

- **根 README 的 News 表明确划在自动化之外**：它是「日期 | 版本 | 头条」的编辑内容，脚本从不碰，改由工作流在 PR 正文与 commit message 里列进人写清单（连同 CHANGELOG 条目、占位行主题描述共三件）。`CONTRIBUTING.md` 的发布流程由 6 步改为 7 步：第 1 步跑工作流、第 2 步补人写内容、第 3 步跨 minor 挪 SECURITY 表、第 5 步合并后打 tag、第 6 步说明 tag 触发 `release.yml` 的完整链路（三方一致校验 → 测试矩阵 → `--provenance` + `publish-gate.mjs` → 从 CHANGELOG 抽正文建 Release），手工 `npm publish` 降级为第 7 步的「例外，不是流程」。工作流的 PR 正文改用 `--body-file`（多行中文塞进 `--body` 需要一串 `$'\n'` 转义，读的人看不懂、改的人不敢动）。回归锁 8 条进新增的 `dsh-mneme/test/release-docs.test.js`：两份真实 README 的版本表仍被认得出、两段式能插新 minor、三段式插完整 patch 号并带日期、已发布的行不被改写、插入不混入裸 LF、重复跑幂等、SECURITY 同 minor 通过跨 minor 报中英两条、节缺失或表格形状变了也必须报错。

- **Release 正文从「CHANGELOG 逐字搬运」改成「标题 + 一句导语 + 折叠细节」（新增 `dsh-mneme/scripts/release-notes.mjs`）**：此前 `release.yml` 用内联 `node -e` 把 CHANGELOG 该节原样写进 Release 说明，于是 v0.9.0 的 Release 页有 29921 字符、单条子弹最长 3318 字符——正文里全是决策理由与变异验证，读者要点开一屏才知道这条在说什么。抽取搬到独立模块并改成**分层渲染**：每条子弹保留粗体标题与一句导语（默认可见），其余正文折进 `<details>`，**CHANGELOG 本体一个字不动**（那是含决策理由与审计线索的完整记录，压缩只发生在对外渲染这一步）。导语切分规则全由真实语料逼出：句末标点只认 `。！？` 而**刻意不认半角句号**（版本号里的点是同一字符，认了会切在版本号中间）；软标点断点必须**括号平衡**（v0.9.0 实测切出过「GET /external-api（明文回吐 Bearer，」这种把从句切断的收尾）；导语不得短于 24 字符（有条首句只有 8 个字的「两处水源在说谎。」，离开上下文没有信息量）；正文本身比上限还短时整段就是导语、不再加省略号（否则凭空说「后面还有」）。回归锁 17 条进新增的 `test/release-notes.test.js`（含真进程端到端：渲染后 CHANGELOG 字节不变、找不到小节必须非零退出且报出是哪一版），`test/release-workflow.test.js` 补一条「正文抽取必须调模块、不许退回内联脚本」。**两条评审意见都是真 bug，各补一条锁**：一是「短正文保护」原先守在 `lede()` 末尾、排在软断点搜索之后，短正文里只要有逗号就会被加省略号，逗号恰是末字时省略号后面什么都没有、折叠块是空的——这条保护必须最先执行；二是渲染单位错成了「行」，而 CHANGELOG 里有 **179 行缩进续行**（0.8.6 / 0.8.7 / 0.8.12 等老版本集中出现，另有 59 行缩进子列表），逐行 trim 会把续行甩到条目的 `<details>` 外面并丢掉缩进，读者看到的是「正文只有一句，剩下的莫名其妙散在下面」——改为先 `splitBlocks()` 切出「一条子弹 + 它的全部续行」再按**条目**渲染，且**导语只从条目首行取**（把续行拼回正文再切，换行会混进可见行，续行又被推回 details 外面）。变异验证三轮共十处全部变红（删短正文保护 / 去掉括号平衡 / 导语上限归零 / 软断点 `consumed` 少记一位 / details 与正文之间去掉空行 / 删入口守卫 / 删版本格式校验 / 短正文保护挪回末尾 / 退回逐行渲染 / 导语改从整段取）。

- **发版准备把新版本节插在了 `[Unreleased]` 之上，且把攒着的条目留在原地（第一次实跑暴露，随后按评审意见补两处）**：改造后的 Release Prep 工作流第一次在真实 main 上跑 v0.9.1，`gh pr create` 因组织策略失败（GitHub Actions 不允许开 PR，属合理默认，不改），但脚本已经跑完并推了分支——于是它的产出能被直接审。产出是错的，两个位置错误：新版本节被插在 `# Changelog` 之后、也就是 `## [Unreleased]` **之上**，得到「`[0.9.1]` 排在 `[Unreleased]` 前面」的颠倒顺序；`[Unreleased]` 里攒的 9 条条目**原地不动**，新节里只有一条「🐛 修复 /（待填）」。两处都有同一个历史痕迹作证：v0.9.0 那次发版（`a9f8e35`）之后靠一笔人工提交 `77df0fb`「v0.9.0 版本节补上内容——把 [Unreleased] 攒的 27 条搬进来」才掰回来——**机器算得对的事不该留给人补**。现在先切出 `[Unreleased]` 到下一个 `## [` 之间的正文：非空则整段搬进新版本节、`[Unreleased]` 留空；为空才插占位节。搬位置不搬内容，一个字不改，所以「新节里该写什么」仍然只由往 `[Unreleased]` 写条目的人做。**两条评审意见都是真问题，各补一条锁**：一是用 `moved`（`- ` 条目数）当「有没有搬」的判据是错的——正文非空但一条 `- ` 都没有时 `moved` 是 0，入口会打印「占位节（`[Unreleased]` 本来是空的）」，而它显然不空；改为独立字段 `movedContent` 决定日志分支、`moved` 只用来把话说得更具体。二是 `body.trim()` 会吃掉首行的前导空格，`[Unreleased]` 首行若是四空格缩进代码块就会降级成普通段落，与「原样搬」矛盾；改为只剥节边界空行（并以原文行尾拼回，免得 CRLF 文件退化成混合行尾）。回归测试 8 条 → 10 条。
- **发版准备工作流真正跑通：重跑不再撞分支，开 PR 失败会告诉人该去开哪个开关（两次实跑暴露的两个独立真因）**：2026-10-18 把 v0.9.1 在真实 main 上跑了两遍，**八步里前七步全成功，每次都卡在最后一步**，但两次的原因完全不同。①第一次（run 39123249758）报 `GitHub Actions is not permitted to create or approve pull requests`——工作流 job 里写着 `pull-requests: write`，可它只是声明式权限，真正的总开关在仓库设置（Settings → Actions → General → *Allow GitHub Actions to create and approve pull requests*），实测 `gh api repos/slow-stack/mneme/actions/permissions/workflow` 返回 `can_approve_pull_request_reviews: false`；更麻烦的是**这个开关在组织层默认关闭时仓库层根本改不动**（`gh api -X PUT` 直接 409 Conflict：*The organization does not allow GitHub Actions to create or approve pull requests*），所以除了给报错补上「去哪个页面、打开叫什么名字的开关」，代码这边能做的只有把失败说清楚。②第二次（run 39126751114）在**更早的位置**就挂了：`! [rejected] release-prep/0.9.1 -> release-prep/0.9.1 (fetch first)`——上一次运行已经把同名分支推上去了，这条工作流原本**不可重入**。不可重入的代价不是「重跑失败」这么轻：人会以为流程坏了，转去手工发版，整套自动化就此被绕开，而那正是这套流程想避免的结果。修法是把推分支那一步改成三档守卫：分支上有**进行中的 PR** → 什么都不动、静默退出（分支上可能已经有人补了 CHANGELOG 条目，那正是留给人的那部分工作，覆盖掉比不能重跑更糟）；**没有 PR 且顶端是上次机器产出**（提交者是 `modusensus`、标题以 `chore: v<版本> 发布准备` 开头）→ 按重跑处理，用 `--force-with-lease=refs/heads/<分支>:<fetch 到的 SHA>` 覆盖（不是 `--force`：远端在我们 fetch 之后被推过就拒绝）；**其余情况** → 停下并要人先确认那条分支。回归锁加在 `test/workflow-guards.test.js` 两条，五处变异验证（去掉 PR 查询 / `--force` 退回无条件 / 删掉「顶端不是机器产出就停」的判定 / 报错文案去开关名 / 报错文案去具体报错）全部变红；其中后两条第一次是 GREEN——因为对全文 grep 会被注释里解释这件事的文字骗过，改用 `codeOnly()` 剥注释后才真正锁住。

## 📦 仓库结构

- **仓库根补一份「只是壳」的清单，让单仓多包探测器认得出可安装的子包（dshfind 显示「不可安装」的修复）**：本仓库一直是单仓多包——真正可发布的包在 `dsh-mneme/`，仓库根只有文档。这在 npm 与 `dsh plugin add` 眼里没有问题（用 `#path:` 或绝对路径指到子目录即可），但**依赖「仓库根有清单」的工具会判错**：dshfind.com 的探测器在 `probe-install.mjs:182` 返回 `no-manifest`，页面直接写「Not an installable plugin package」，而这句判词与实际能不能装无关。同类项目（包名恰好等于仓库名）不会被误判，我们的包名 `@modusensus/dsh-mneme` 与仓库名 `mneme` 不同，探测器无从推断，只能看根清单。**补的是一份刻意的空壳**：`private: true` + `version: "0.0.0"` + **不带 `dsh` 字段**（带了探测器会把仓库根当插件本体，装出来是一个没有 `lib/index.js` 的空包）+ **不带 `type` 字段**（带了会改变仓库根 `test/` 与 `scripts/` 下 CommonJS 的模块语义，`scripts/release-prep.mjs` 与 `test/mcp-package.test.js` 的运行方式随之变化）。子包声明写进 `pnpm-workspace.yaml` 而不是 `package.json` 的 `workspaces`：**npm 一看到根 `workspaces` 就把 prefix 提到仓库根、在仓库根找 lockfile**，于是 `dsh-mneme/` 里的 `npm ci` 报 EUSAGE 退出 1——`ci.yml`、`release-prep.yml`、`release.yml` 三条工作流全在子目录跑 `npm ci`，会一起炸掉；`pnpm-workspace.yaml` 只有 pnpm 与探测器读，npm 不读，零副作用。**同时改掉一圈因这件事而变假的表述**：两份 README 的安装章节原本写「子目录包、仓库根没有 `package.json`」，现在改说「单仓多包、根清单是仓库壳」；`CONTRIBUTING.md` 的仓库布局与发布红线、`AGENTS.md` 的仓库布局、`ci.yml` 跨包平价腿的注释、`release.yml` 的「勿把 link 指到仓库根」说明同步更新——**文档说「根目录没有 package.json」而代码里有，比没有文档更坏**。

## 🧪 内部与测试

- **注释里的裸行号改成「符号名 + 日期」**：审计发现一批行号引用已经腐坏。判据刻意**不取**「本批改动使该行内容变了」——那会把早就腐坏的引用一起算进来；改为两个维度交叉：锚点法（把引用点名的符号写成正则，看它在基线里能否找到）与平移法（用 `git diff --unified=0` 算净位移），结论 3 / 18 / 0——本批推歪 3 条已改、既有腐坏 18 条只登记不改、反常 0 条。**单靠任一法都会判反**：早期探针只跑锚点法、还把锚点抠成了引用正文里的字样，于是把本批推歪的一条误判成「既有腐坏」。修法照既有约定：不留裸行号，写成「<文件> 的 <符号名>，YYYY-MM-DD 在 :<行号>」——只把数字改对是治标，下次再插一行又错，而注释里的行号不会有人来测。
- **零消费者的代码与「替未来预留」的字段一次性清掉**：`runner` 里赋值后立刻 `void` 的死代码、只出现在 import 行的导入、`confirm` 回执里三块零引用字段、`BUSINESS_VERBS` 从 24 个砍到实测命中过的 6 个（21723 次调用只出现 git/gh/npm/node，其余是「猜未来会用到」的预留）、`looksLikeSubcommand` 的五道 `if` 收成一个正则（字符集天然挡住旗标、含点文件名、`$(…)` 片段与超长值）。**顺带修掉一处隐私回流**：`hints[stepId]` 存的是完整命令行，而它会经提议流进命令回执——P1 的分桶层刚花力气把位置参数剥掉防路径泄露，这里等于从另一个口子把路径带回来，改成只存次数。实际净减 16 行（不是清单预估的 28，有几处加了说明注释抵消）——**「删了 28 行」这种账要按实际算，不然它就是下一轮审计里的假话**。

## [0.9.0] - 2026-10-17

## 🆕 新增

- **M.O. 给图留一个出口：绕行、候选分层与「跳过 ≠ 绕开」（beta）**：一个只会被照着走的图会让 agent 失去自主性——它要么**沉默地服从**（照着走，做错了也不知道错在哪），要么**沉默地偏离**（觉得不适用就跳了，不记账，没人知道这次执行了几成）。一条规矩如果没留出口，走不通的人不会遵守它，会自己凿一个**而且不告诉你**。所以图上必须有一扇合法的逃生门：agent 判断「这条路这次可能不对」时，能按风险档决定记账先走还是停下问人。分界是一句话：**护栏，不是轨道**——允许偏离，但偏离要响。**分档（2026-10-16 拍板 B 档）**：自报 R0/R1 **且**不跨闸门 **且**兜底清单没命中 → `decidedBy: "model"`，**记账先走**；其余 → `"human"`，**停下等点头**。一句话：**自主性住在 R0/R1，刚性只住在它必须住的地方。** 三条各自独立、都要过：① 风险档是自报的，单靠它不够；② **兜底清单**（`IRREVERSIBLE_PATTERNS`）机械匹配、**不看自报**——自报说 R0 但命令里有 `git push` 照样拦，这是「模型在自己上下文里给自己打分不可靠」的直接应用，不是不信任而是**不给单点判断**（清单可审计可 diff 可追责，让模型再判一次只是把同一个错误问两遍）；③ **闸门保护**——这条绕行如果走下去、图上某个 `gate` 会永远不被经过就拦住，**与风险档无关**（闸门本来就放在「错了很难撤」的地方，绕开它等于把安全阀绕掉，哪怕全是只读动作）。**两条路由读的是两处不同的东西**：`/pipeline` 读定稿（住仓库、可提交可 review），`/candidates` 读候选（住 `<memoryDir>/candidates/<项目键>/`、只在本地）。候选不进仓库是刻意的：它是草稿，一天可能长十条死九条，进仓库就是垃圾、也会被当成规程引用。**候选是定稿的唯一入口，定稿只放人亲手批过的东西**——这正是「一个会自己起草 SOP 的学徒」那句的字面意思。`<项目键>` 取「目录名 + 路径哈希前 8 位」：同一项目每次算到同一个键，但不把绝对路径写进文件名（那里面是本机用户名）。**升格两条都要满足**：走过两次（至少一次 `worked`——「复用第二次才算类型，第一次只是实例」）**且**写得出反事实；够格之后系统**提议**、不自己写进仓库（提交是 R1、推送是 R2，分开两档、人始终握着一道），`promoteCandidate()` 只返回内容不写盘，补出来的东西照样要过 `validatePipeline`——**升格不是降低标准，是补齐标准**。**怎么死**：只走过 1 次且 30 天没再被走到 → 归档（`dropped`，**文件留着**当负清单的邻居）；`failed` 直接进负清单（走不通是知识）；人否掉记理由。候选不需要人维护——它只增不减地长，死掉的是「没被再走到」的那些。**「跳过」与「绕开」是两个指标，这一版把它们分开了**：跳过 = 这次不用这一步（≥3 次 → 提议删掉**这一步**）；绕开 = 这条路整个不对（≥3 次 → 提议重看**这条路径**）。混在一起数，两种提议就都发不出来。**绕行不给节点染色**——被绕开不等于这一步坏了（可能只是这次不需要），染色留给真正被推翻过的 `refuted`（唯一有硬判据的信号）。**四处只有实机才现形的坑**：① 兜底清单第一版把**工具名当成动作**，于是 `gh pr view`（只看一眼 PR）也被拦下，直接毁掉「自主性住在 R0/R1」——工具名 + **子命令**才是动作，条目因此拆成 `commands`/`requires`/`forbids` 三层；② `requires` 与 `forbids` 的语义不能混：**requires 表达「必须出现才算数」，forbids 表达「出现就排除」**，对「默认安全、显式才危险」的动作（`gh api` 不写方法时是 GET）只能用 requires，用 forbids 表达「默认安全」会让只读调用被误拦；③ 三种处置第一版写成 `if/else if`，**绕行把跳过吃掉了**——一次绕行很可能同时是「这一步这次没用」+「从这里岔出去了」，两件事驱动的提议不同，吞掉一个就少一条提议，改成各自独立累加；④ **变异验证本身会假绿**：`node --test --test-name-pattern` 在**零匹配时照样报 pass**，拿断言里的提示语当用例名跑，得到的是「变红 ✗」的假象（同类的还有「只查最终树的冲突标记」）。**边界（写在契约的 `boundaries` 里，免得以后有人以为忘了做）**：`autoPromote: false` / `autoApprove: false` / `injectIntoMemory: false`——不做自动升格、不做绕行自动批准、不把候选塞进注入路径，也不做「图自动重写」（图的变化一律经过提议 + 人批，回写是新版本）。**执行侧仍未开始**：所以这一版只有判定与落账的代码，**没有触发绕行的地方**，提议与批准的动作也还没有落点。回归锁 24 条进新增的 `test/candidates.test.js`（分档、兜底清单的 34 条子命令判定、requires/forbids 语义、项目键不含绝对路径、候选按形状归并、两次才够格、失败留痕、归档不删文件、升格必须过 `validatePipeline`），另 7 条进 `test/pipeline.test.js`（跳过与绕开分开计数、绕行不染色、两种提议互不吞并、`suggestions` 字段必须在、候选路由与三条边界）；**关键规则逐条变异验红**（兜底失效、闸门失效、子命令不分、候选不归并、reason 不再是硬要求、升格跳过校验、归档改成删文件、绕行吃掉跳过——各自精确红对应那一条）。

- **设置面板把折叠线划在「新手之外」而不是「冷门」，条目名改说人话（issue #427，纯 UI 层取舍与文案）**：issue 实测的账是——「功能」卡 24 个常显开关，分组名（基础/检索与增强/巩固与睡眠/多会话隔离）是架构图的分区而不是人的问题，条目名是术语（`bm25SearchEnabled`/`preInjectGate.enforce`），折叠线划在「不常用」上，于是新用户敢动的只有 3–4 个，其余 20 个要读文档才敢碰。本次只动 `lib/client.js`（手写文件，不参与 sync）与测试，`config.js` 一位未动——验收红线就是 git diff 不出现任何 `.default(...)` 变更。**①折叠线挪到「新手之外」（建议 1）**：新增 `FEATURE_FIRST_SCREEN = ["group.basic", "group.scope"]`，新首组只装 3 个总开关（autoInject/autoSummarize/autoDream），作用域组整体留在首屏——「它记的东西会不会被别的会话看到」是新用户的必答题，藏进折叠等于没答；其余组整组收进新的「全部设置」第一层折叠（`showAll`），原「高级」降为它内部的第二层（`showAdv` 保留，7 个条目一位不动，标签「更少用的 7 个开关」与数组长度互相锁）。首屏可点项 = 3 总开关 + autoInject 的 2 个子开关 + scope 2 开关 + 「全部设置」按钮 = 8，压在验收线 ≤ 8 上。成员是从 core/dream 组里**移走**而不是渲染时过滤——`renderGroup` 是唯一的组渲染路径（`g.items.map(flagRow)` 字面量保留在其内部，`inject-parent-gate.test.js` 的门照过），同一项因此只可能渲染一次。scope 组不拆进 basic 还有个现实理由：`client.test.js:991` 的组成正则锁着 `key: "group.scope", items: ["scopeEnabled", "strictScope"]`，整组留首屏让既有锁零改动。**②条目名与 hint 重写（建议 2）**：22 个条目中英成对改写——名 = 一句「打开会怎样」（「顺带带上最近几轮原话」「别人设为私有的记忆我看不见」），hint = 「开：…；关：…（术语，默认 X）」三段式，术语与默认值沉到句尾；`writeAdmission` 与 `preInjectGate` 两级在 hint 里互相指路（「要真拦，见下一项/需先打开上面那项」），`hybridInject`/`selectiveInjectEnabled`/`adaptiveThresholdEnabled` 按**建议 5** 点明是「带什么回来」的三档而不是三个不相干的并列开关；「默认 X」逐条对照过 `src/config.js` 的 schema 值。删掉 `basicToggle`/`advancedToggle.hint` 三对旧键，新增 `group.basic` 与 `allToggle`，`features.desc` 补一句「先看常用，其余收在全部设置」。**③「默认 / 已改」徽标（建议 3）**：`FeatureRow` 加 tag prop，`flagTag(k)` 读 `state.overrides` 并用 `hasOwnProperty` 判「已改」——`settings.getFeatureFlags()` 无值时返回 `{}`，键不在其中就是仍取 config schema 默认值，面板自判、不加后端字段、不动 API 面；两个徽标类照抄 contrast 测试已验过的语义色组合，`test/contrast.test.js` 零豁免通过。**回归锁**进 `test/client.test.js`：首屏层组成正则、basic 成员必须从旧组移走（负向断言 core/dream 组头不再以这两个开关开头——防「渲染过滤」式回归造成双重渲染）、`restGroups` 只在 `showAll` 展开后渲染且「高级」按钮序在其后、`FEATURE_ADVANCED_BOOLS` 恰 7 项、徽标与分组/折叠键中英成对（occurrences ≥ 2）、判定必须走 overrides 而非后端字段。既有锁（inject-parent-gate、A4 scope 组、i18n 计数、contrast）全部零修改通过，全量 1772 tests 全绿。
- **M.O. 从「全局」改成「项目级 + 有名字的清单」（上一刀的回填）**：上一刀把工作流本体放进了**插件包自己的** `pipelines/`，于是不管在哪个项目、哪个会话打开，读到的都是同一套——「项目级」这个词当时根本没落地。发布前的实测反馈指出：不管在哪个项目，读到的都是同一套工作流。根因三处都在这一刀自己写的代码里：① `defaultPipelineDir()` 取的是 `import.meta.url` 的上一级，也就是**装了哪个包就读哪个包的**；② 面板把它注册成右栏**页面类型**，而右栏是面板级、与项目无关，会话头那个座位的标签又写死成「M.O. · 手法」，于是到处长一个样；③ 一进面板就是一张图，`id` 与 `title` 只画在图顶一行小字，没有能点选的条目——Hermes 那边是一串能干活的条目，——条目列表才是这个功能该有的形状。**改法**：本体搬到 `<项目>/.mneme/pipelines/<id>.json`，读的时候**项目层在前、全局层（包内 `pipelines/`，今天为空且有意为空）在后，顺序即优先级**；同 id 两处都有则项目层赢，并把被挡住的那份记进 `shadowed`——**不静默丢弃**，否则以后有人往全局层加一条同名工作流、发现它「不见了」，会去翻文件系统而不是查这条记录。项目层的坏文件进 `unreadable`（带 `scope`/`dir`/`detail`，`detail` 点名是哪个文件）而不拖死全局层：一层写坏不该让人连兜底那份也看不见；全局层是自家发出去的包，坏了照抛。「默认项目级」这句话的落点就在这里，而它不只是口味：本机 7,647 条记忆里带 `workspace_scope` 的只有 227 条（≈3%）、活跃的 2,629 条里 2,517 条（95.7%）为空——默认全局等于把一条本地规约推给所有项目，会原样重演「全局变成谁都不看的杂物堆」。**`project` 由客户端从会话读出来带过去，服务端不猜**：插件侧的 `ctx` 上只有 `logger`/`llm`/`reflect`/`webServer`/`inject`/`commands`，没有 cwd；取不到时**如实标「项目未知」，绝不回退 `process.cwd()`**——回退会把「读不到」变成「读到别处」，而后者在界面上看不出来，是最难查的一类错。路由 `GET /api/dsh-mneme/pipeline` 增加 `?project=<绝对路径>`，**不是绝对路径就回 400 `project-not-absolute`**：忽略它比拒绝危险得多——忽略会静默退成「全局」，而全局看起来一切正常。面板第一屏从「一张图」改成**清单 + 图同屏**（清单当选择器：名字 + 作用域 + 步数／闸门数／对照覆盖率 + 状态计数；画布在下面，默认展开第一条，点别的条目只是换图）——中间那一版做成「清单 ⟷ 图」两屏来回切，结果画布藏在一次点击后面、界面上没有任何提示，反馈连着两次说「看不到画布和节点」；作用域标签只取目录名（`projectLabel()`），绝对路径里有本机用户名，而面板是会被截图的那一面。**两处必须拆成两个组件的地方**：清单与图不能在一个组件里按 `openId` 分支——hook 不能条件调用，那样写会在点开那一下炸成「Rendered more hooks than during the previous render」，运行期才看得见；投影缓存也按项目 + 按工作流分桶，否则同一个进程里开着两个项目时会**把 A 项目的清单端给 B 项目看，而画面看不出错**。**回归锁**：`test/pipeline.test.js` 14 → 18（清单行自带规模与作用域、同 id 项目层赢且报出遮蔽、项目层坏文件不拖死全局层、不给项目根就只读全局层），其中原来那条「`pipelines/` 必须进 `package.json` 的 `files`」**原地反转**成「不许在包里」——两头都防：进包则装完之后**每个**项目都能读到它，「项目级」又悄悄退回全局级，而这一幕在任何一次本地测试里都看不出来（测试读的是仓库目录）；`test/client.test.js` 三条既有锁按新签名改写，并新增「第一屏是清单不是图」。全量 `npm test` **1796 / 1795 pass / 0 fail / 1 skipped**。同一段 `[Unreleased]` 里上一条 M.O. 文末那句「`package.json` 的 `files` 漏了 `pipelines`（已补，并加锁）」在本条被反转，两条一起发布时**以本条为准**。**一处只有实机才现形的自伤**：新写的详情屏容器与既有的「节点详情」面板**撞了同名类**`.mneme-pipe-detail`——后写的 `flex:1` 赢下冲突，先写的 `max-height:180px; overflow:auto` 却留着，于是详情屏被钉在 180px、里面的画布 `flex:1` 分到 0 像素，屏幕上只剩一片空白加一条滚动条（截图确认）。只查颜色的 `test/contrast.test.js` 抓不到这类撞车，所以补了一条通用的类名撞车锁（`.mneme-pipe-*` 每个类名只许有一条规则，连扫描量一起钉住，避免正则失配时假绿），并给画布与窄态列表加了高度下限——`flex:1` 的基准是 0，祖先没有确定高度时（浮层与居中 sheet 都是 `max-height` 封顶）画布会「在 DOM 里、但看不见」。窄态阈值从 640px 降到 320px：那张图是竖链、固有宽度只有 174px，栏窄一点反而更该画图——640 那档是按当年摊得很开的假数据定的，真数据下它把右栏（通常 400~600px）整个推给「一列节点卡片」那一支，于是「看不到图谱」。缩放条也提到宽窄分支**外面**，成了「新代码到没到」的肉眼标记。画布可缩放：`−` / `+` / 「适应宽度」三个按钮，外加 Ctrl/⌘ + 滚轮。缩放靠改外层容器的**百分比宽度**而不是 `transform`——百分比改的是布局尺寸，容器照常出滚动条，平移顺带就有了；`transform` 只改绘制，放大出去的那一半永远滚不到。滚轮那一条**自己挂非被动监听**：React 的 `onWheel` 是挂在 root 上的被动监听，`preventDefault()` 会被浏览器忽略（控制台那句 `Unable to preventDefault inside passive event listener`），Ctrl+滚轮会变成「画布和整页一起缩」——这个错本地测不出来，所以测试锁的就是这两个字面量。**一处只进浏览器控制台的自伤（实机复现）**：右栏那个 tab 的类型注册与正文座位注册原本写在同一个 `try` 里。宿主对重复的类型 id 会抛（`sidebarRight: tab type id "…" is already registered`），而这两件事的生命周期并不一样——类型挂在宿主服务 `sidebarRightTabs` 上、插件重挂时**留着**，正文座位挂插件 scope、随插件回收。于是第二次挂载时类型那一抛把正文一起带走：界面上只剩宿主的 fallback「这类内容还没有可用的查看方式」，而 `catch` 里只有一句 `console.warn`，界面上零痕迹。改成两个 `try` 各自兜底 + 类型注册前先 `tabs.get(id)` 幂等判断；回归锁按「类型注册块里必须有 catch、且必须出现幂等判断」来钉（把幂等判断去掉即变红）。**已知边界**：画布观感未动（后续再补）；执行侧与运行记录写入仍未开始，所以清单上每一条的状态计数都还是「候选 19」。

- **M.O.（Modus Operandi · 手法，beta）：服务端旗标 + 客户端三面**：新增 feature flag `actionPipelineEnabled`，默认 false（opt-in）。`config.js` 的 schema 与 `settings.js` 的白名单成对登记，`test/api.test.js` 的旗标计数锁 96→97，并补默认值与 PUT 往返断言——只改白名单不够：effective 的默认值只从 `config.js` 的 schema 来，缺 schema 时无 override 会静默少一个键。显示名给全名「M.O.（Modus Operandi · 手法）」，缩写不靠注释解释、靠设置项与 hint 的第一句让用户第一眼看见；内部标识（旗标键与数据契约 `mneme.pipeline/v1`）保持原样，改名纯亏。客户端在 `lib/client.js`，三个座位（会话头 action、对话行卡片、右栏 tab）**全部在旗标为真之后才注册**，无旗标时一个座位都不注册；模块级 inject 仍只有 `["slots","locale"]`，右栏是软依赖。**本阶段只到「界面就位」**：服务端没有 M.O. 的表与路由，界面接的是内置样例数据，旗标默认关，因此对用户可见行为零影响。

- **会话蒸馏写入也盖作用域章（项目记忆的地基）**：`scopeEnabled` 开启时，此前只有 `memory_save` 那条工具路径标注 `agent_scope` / `workspace_scope`，而机器提炼是写入量的绝大多数——实测某次真实部署的库中 7,385 条 `source='session:*'` 只有 1 条带 scope，于是「项目记忆」在库里几乎不存在。现在 `summarize.js` 复用同一把解析器（`scope.js` 的 `createScopeResolver`）与同一把闸门（`scopeEnabled`），值取 `session.header` 的 `agentPreset` 与 registry 反查的 canonical path（`header.cwd` 兜底，取不到落 NULL，解析绝不阻塞写入），来源标 `'auto'`——auto 不构成硬过滤，只吃软加权。合并进既有行时不盖章：作用域属于那一行原来被提炼出来的语境。关闸门时一个 scope 字段都不加，老行为逐字节不变。副作用：去重键含 scope，新盖章行与存量未标注行不再互相合并，过渡期可能出现同题重复——跨项目隔离是本次想要的效果。

- **面板补上蒸馏留存的两个开关，文档里那句「面板可启停」不再是空头支票（#399 跟进的第三步）**：`docs/CONFIGURATION.md` 写着 `distillRecords.enabled` 与 `distillRecords.retentionDays`「两个键都走 feature_flags 白名单（面板可启停）」，而后端确实全都就位（`config.js` 的 schema、`settings.js` 的白名单、`api.js` 的 `NESTED_FLAG_PATHS`）——唯一缺的是面板：`lib/client.js` 的 `FEATURE_GROUPS` 是一份写死的清单，这两个键在该文件里全历史零命中。用户照文档去找开关，够不着；验收这个功能只能绕开产品界面直接写库。现在留存总闸挂在 core 组末位，保留天数收在它的子块里、只在总闸开着时展开（关着一行不写，改天数没有意义），子块按组尾渲染所以总闸必须在组末。新增的整数输入行 `type` 刻意用 `text` + `inputMode="numeric"` 而不是 `number`：number 输入框在部分内容被判非法时 `e.target.value` 会变成空串，草稿与用户所见脱节，就没法把非整数挡在本地并退回生效值。中英各两条文案，hint 讲清两件事——这是**原始对话**落盘（隐私面，所以文案要说明私密推理与工具结果不落），以及天数只管启动期裁剪（reclaim 走另一条 `--older-than`，不读这个键）。8 条变异逐条验红（草稿不从 effective 初始化、天数行不看父开关、非整数不退回生效值、enabled 从组里删掉、数值键不进清单、中文文案删掉、子块不接到组尾、数值行不从 numRow 渲染）；其中头一条断言起初写成子串匹配，把 `eff["distillRecords.enabled"]` 也算了进去——删掉组里那一项照样全绿，改成把 core 组的 `items` 数组抠出来单独看才成立。**检验「某容器里有没有 X」必须定位到容器再查，子串断言会被别处的合法引用蒙混过关。**

- **M.O. 从「界面就位」走到「读真数据」：工作流的本体住仓库，面板不再画假数据**：上一版客户端三面接的是内置样例数据（`lib/client.js` 的 `PIPELINE_MOCK`），服务端一条路由都没有——界面能开、形状对，但图上那 8 个节点与 3 条运行记录全是常量。这一刀补上读侧与数据面，并把那份常量删干净。**住址的选择是这一刀的核心**：工作流是要跑的东西，必须能提交、能 diff、能整版回退、能 PR、能 review、能被 CI 读——记忆库一条都给不了（表里改一行没有 diff）；而「为什么这么定」与「跑得怎么样」反过来只有记忆库记得住。所以分工是**记忆是「为什么」，仓库是「怎么跑」，图是「看起来怎么样」**，三者不下同一张桌子：把工作流塞进记忆库，它会长成一份死文档。新增 `pipelines/<id>.json`（一条工作流一个文件）与 `src/pipeline.js`（读盘 → 校验 → 投影，零运行时依赖）。**为什么是 JSON 不是 YAML**：本包运行时依赖只有 `morphicons` 一个，为配置文件引 YAML 解析器不划算，手写子集解析器则是给未来埋一个「读起来对、跑起来错」的坑；人读的形态交给面板渲染，不靠文件格式。**校验很硬**：`id`/`name`/`project`/`version`/`status`/`done` 与每一步的 `phase`/`title`/`when`/`do`/`done`/`why` 缺一不可，`risk` 限 R0–R3、`who` 限 main/subagent/human/ci、`needs` 必须指向存在的步骤、图里有环直接报错——任何一处不合规就**整条读不出来**，不做「跳过坏文件继续」：半个工作流比没有工作流更危险，因为它会被当成完整的跑。报错一次列全（`PipelineError.problems`），不让人一轮修一条。新增只读路由 `GET /api/dsh-mneme/pipeline[?id=]`，**刻意不做功能旗标闸门**：旗标管的是客户端座位（关=一个座位都不注册），不是数据面，给它加闸门只会让「为什么面板打不开」多一种成因；读不出来回 500 + `pipeline-unreadable`，`detail` 就是校验器那份清单。答复契约 `mneme.pipeline/v1`——**前端渲染与 agent 读的是同一份数据**，画面只是它的投影（只画不存，agent 就什么也读不到）。投影里 `counterfactual` 装的是准入判据（「没有它，这次会不会失败」）而不是备注，答不出对照的步骤在图上要显得比答得出的虚；节点状态四值（`refuted` / `trusted` / `stale` / `candidate`）**全部从运行记录推**，不由作者写死——今天还没有任何运行记录的落点，所以全体恒为 `candidate`，而这正是面板上那句 beta 免责必须摆在脸上的原因。客户端四处（会话头图标、居中 sheet、右栏 tab、对话行结算卡）改成读同一份模块级缓存，杜绝「会话头说有 3 条候选、右栏说有 5 条」这种两个数字都对、没人查得出来的分家。**三处踩到的坑**：① `package.json` 的 `files` 原本没有 `pipelines`——漏了的话源码树里跑得好好的，发布出去的包一条工作流都读不到（已补，并加锁）；② 右栏 tab 原先打算把 hook 直接塞进 `slots.register` 的回调，改成包一层具名组件：那个回调是不是当组件渲染由宿主决定，赌错就是「Rendered more hooks than during the previous render」这种只在运行时炸、测试看不见的错；③ 校验器写完后自己验出两个 bug——`tallyRuns` 建了计数对象却忘了放回 Map，于是所有节点都算无记录；测试对 node 用了不存在的 `needs` 字段（node 不暴露 needs，判达点必须走 `edges`）。回归锁 14 条进新增的 `test/pipeline.test.js`（必填字段、坏文件整条抛、重复 id、悬空 needs、成环、投影形状、状态四值、空目录、`files` 白名单），另有 5 条客户端接线锁进 `test/client.test.js`（假数据不得复活、四个座位共用一份缓存、数据面路由名、右栏 tab 必须走具名组件、空态与「全候选」两句文案中英齐全），**5 条逐条变异验红**。文档同步：新增 `dsh-mneme/docs/WORKFLOWS.md`（住址的选择、文件形态、对外接口、状态如何推导、已知坑、还没做的），`AGENTS.md` 模块地图加一行，中英 README 的文档表各加一行。**已知边界**：执行侧（触发、拆子 agent、接进 CI/CD）与运行记录的写入都还没做，今天只有读侧；`source.memoryIds` 是留给本机的口子（记忆 id 是本机私有数据，不进仓库文件），今天还没有人填它。

## 🐛 修复

- **候选层的项目键不再借平台的 `basename()`：同一条路径在 Linux 上不再退化成整条路径**：`projectKey()` 原先用 `path.basename(root)` 取目录名，而它**跟着运行平台走**——posix 上 `\` 不是分隔符，一条 Windows 路径会被整条当成文件名，再经「只留安全字符」清洗与 32 字符截断，得到 `C--Users-<用户名>-Desktop-<项目名前段>`：**用户名的残片进了目录名**，而这把键的设计前提恰恰是「不把绝对路径写进文件名」。**这条缺陷在 Windows 腿上是结构性看不见的**（`win32.basename` 两种分隔符都认，旧实现在本机算出来的就是对的），所以它在 CI 上的形状是 ubuntu 四腿全红、windows 两腿全绿。改成按 `[\\/]` 两种分隔符直接切、取最后一段非空片段，与平台无关；反斜杠、正斜杠、尾随分隔符三种写法结果一致，Linux 路径上的结果与改动前逐字相同。新增回归锁 1 条（三种写法都必须取到目录名，且目录名里不得残留分隔符与用户名），并已用**变异检验**确认杀伤力：把实现退回平台相关写法，新旧两条用例同时转红。**这条锁在 Windows 上永远是绿的、也永远抓不住回退**，注释里已写明它的杀伤力只在 ubuntu 矩阵腿上——免得日后有人在 Windows 上跑绿了就把它当冗余删掉。

- **面板上的作用域标签不再借平台的 `basename()`：Windows 路径不再整条画进面板**：`projectLabel()` 原先用 `path.basename(projectRoot)` 取目录名，而它**跟着运行平台走**——posix 上 `\` 不是分隔符，一条 Windows 路径会被整条当成标签。这个函数的注释本来就写着「只取目录名，不把整条绝对路径画出去：绝对路径里有本机用户名，而面板是会被截图、被贴进 issue 的那一面」，旧写法在 Linux 上恰好把这条规矩破了：标签里带着本机用户名整条。改成**语义显式指名**——含反斜杠按 Windows 语义解析、否则按 posix，两个平台的正确结果就此一致；`""` 回退整串的原语义一位不动。**这条缺陷在 Windows 腿上是结构性看不见的**（`win32.basename` 两种分隔符都认，旧实现在本机算出来就是对的），所以它的杀伤力只在 ubuntu 矩阵腿上。新增回归锁 1 条（反斜杠 / 正斜杠 / posix 三种写法都必须取到目录名，标签里不得残留分隔符与用户名，取不到时回退原串），并已用**变异检验**确认杀伤力：把实现退回平台相关写法，本用例连同两条既有锁一起转红。

- **面板的保存失败不再静默，被拒的草稿退回生效值**：功能开关卡片里，写入失败的提示只有一个座位、且带 `!state` 条件——首屏加载失败才渲染；`state` 一到手，此后每一次保存失败都不出声。于是「框里的值」与「在用的值」可以长期分家而人看不出来：新加的保留天数输入行把这条路径变成可达的（填 99999 提交，服务端按 1–3650 拒掉，面板照旧显示 99999）。改三处：`put` 读出服务端 400 的 `error` 正文（`api.js` 那条 400 本来就是为此把键名与范围写进去的，此前被丢掉只剩状态码），失败写进独立的 `saveError` 并在卡片描述下方渲染（不跟首屏那条走），返回值告诉调用方成败——字符串项与整数项都在失败时把草稿退回生效值。4 条变异逐条验红（摘掉渲染座位、丢掉 error 正文、整数项不退回、字符串项不退回）；认「座位存在」的断言起初只查 `setSaveError` 的出现次数，而写入路径调它、渲染处读它，两处都在就算命中，必须把渲染位置单独钉住。**已知边界（本次刻意不动）**：两个语言下的文案是「保存失败 — <服务端原文>」，服务端原文是英文；要汉化得在服务端另造键值对，那是另一件事。

- **失败表的保留期从写死改成可配（issue #275 伞下）**：`failure_memories`（用户纠正 / 反思失败记录）的启动期清理此前是 `store.deleteOldFailures(new Date(Date.now() - 90 * 86400000).toISOString())`——排在 `createStore` 之后、`cfg` 装配之前，90 天硬编码在表达式里。它是四张启动期清理表（`llm_audit_logs` / `distill_records` / `recall_runs` / `failure_memories`）里**唯一没有键可陈述**的一张：另外三张各有自己的保留期键（`llmAudit.retentionDays`、`distillRecords.retentionDays`、`recallRetentionDays`），只有它既改不了也看不见。**这次动的不是「加一个键」，是「挪一行清理」**：新增顶层扁平键 `reflectionFailureRetentionDays`（`z.natural().min(1).max(3650).default(90)`，形态对齐 `recallRetentionDays`），并把那条清理下移到 `cfg` 装配之后、与另外三张并排，从此读的是装配后的值（装配前读 `rawCfg` 会漏掉合进来的开关，另外三张的注释就是这条教训）。**默认值 90 一位不动**，不配置的库行为逐字节一致。**为什么这次不做成面板可调**：进 `settings.js` 白名单要同时补 `api.js` 的 `NESTED_FLAG_PATHS`、`lib/client.js` 的面板行与 `test/api.test.js` 的计数锁（#254 的教训：漏一处 `effective` 会静默缺键），那是三处机械改动、属「有人真要调」才值得花的面积；这一刀只补「写死的数字」这条欠账，面板留作后续，`lib/` 与白名单一位未动。**下限取 1 而非 0**：这张表的用途是挖掘重复出现的纠正模式，窗口太短就只剩最近一次；要彻底停掉「记录用户原话」，源头关 `reflectionFailureTracking` 比写了再删更省（也少一段盘上停留）。**已知边界三条**：① `dsh-mneme reclaim` 不读这个键——它只覆盖 `dream_run_inputs` / `archived_embeddings` / `distill_records` 三张表，本表不在其中，所以「让 reclaim 按同一个天数回收本表」目前做不到，得等 #275 那张伞往下收；② 本表没有 session 归属字段（#435 评审的同一条 concern），归属仍靠本地库的文件边界 + 启动期裁剪；③ 保留期只在**启动时**读一次，改完要重启才生效。回归锁 5 条进新增的 `test/failure-retention.test.js`：行为锁（删窗口外留窗口内、边界两侧各留 1 小时裕量只锁比较方向、空表返回 0 不抛）、接线锁（清理必须排在 `cfg` 装配之后、天数必须取自 `cfg.reflectionFailureRetentionDays`、写死的 `Date.now() - 90 * 86400000` 不得复活）、配置锁（默认 90、`0`/`3651`/`2.5` 被拒、键形与 `recallRetentionDays` 一族同形、README 与 `docs/CONFIGURATION.md` 必须同步列出该键——加了键不改文档正是这一族欠账的来源）。**五条变异逐条验红**：天数写回 90 / 改读 `rawCfg` / 把清理挪回装配之前 / 默认值改成 30 / 文档里删掉该键，各自让对应用例转红，还原后摘要一致。
- **写路径不再为了取 20 条正文而物化整个记忆库（issue #430）**：`saveWithDedupe` 的质量过滤近重复判定只要最近 20 条 `content`，代码却是 `store.all().slice(0, 20)`——全表 `SELECT`（`updated_at DESC`，无 WHERE 无 LIMIT）逐行走 `toRow`（27 字段、三次 JSON 解析）之后只取前 20 条正文。`memoryQualityFilter.enabled` 默认 true，于是这笔开销挂在**每一次存记忆**上：5k 行实测 `all()` 96.3ms / `all().slice(0,20)` 95.0–114.1ms，而它真正要的那份数据（`SELECT content FROM memories ORDER BY updated_at DESC LIMIT 20`）是 0.06ms 级——三个数量级，也是本次唯一那种量级的改动。新增 `store.recentContents(limit = 20)` 承接它，口径与 `all().slice(0, 20)` 严格一致：**不加 WHERE**（archived/forgotten 行仍参与近重复判定，`all()` 也不筛）、复用同一份 `updated_at DESC`、同刻顺序未定义、limit 走 `sanitizePage`（0/负数/undefined 落回 20，调用方不必自己防）。**同一批把 `store.list()` 的 `SELECT *` 换成与 `all()` 共用的显式列清单**（`memoryColumns` 由 PRAGMA 派生、排除 embedding；`toRow` 本就不输出向量，`SELECT *` 只是把全表最重的列拖进内存再丢弃）：无界档 5k 行 263ms → 117ms，窗口档 50ms → 41ms，受益的是本函数**全部**调用方（面板分页、document 索引、sleep 模式池、注册器精确 supersede 的全量扫描）。**第三处落在写提交路径上的是 `syncMirror`**（每个写事务的 `finally` 都会走到）：它此前 `store.all().filter(...)` 物化整库再逐行丢弃不可见行，现在改走 `store.list({ limit: null, order: "chrono", excludeTypes })`——`list` 默认的 `includeForgotten:false` + `includeArchived:false` 与旧 filter 逐字同口径（store 里就是这两条 clause），document 闸改由 `excludeTypes` 在 LIMIT 之前排除，`#296` 第二批那条行为（闸关时顺手删掉陈旧的 documents.md）原样保留。**顺带发现 `chrono` 排序里藏着一棵临时 B 树**：`ORDER BY updated_at DESC, id DESC` 用不上 #202 建的 `idx_memories_updated`（EXPLAIN 多一条 `USE TEMP B-TREE FOR LAST TERM OF ORDER BY`，100.6ms），去掉平局键后走纯索引扫描（23.4ms，裸 SQL 不含 toRow 21.4ms——代价全在那棵树，不在 `toRow`）。改动只针对**无界档**（没有跨页拼接，今天唯一调用方 syncMirror 只用它算覆盖集，与顺序无关）；**分页档的 id 平局键一位不动**——跨页拼接要求稳定，同刻两行在相邻页之间会漏一条或重复一条，谁去掉谁错。**端到端 A/B（同一份 5006 行 fixture + 真镜像 + 质量过滤，各 9 轮取中位）**：`saveWithDedupe` 370.24ms → 273.95ms，每次业务写约 −96ms（≈ −26%）。**回归锁 6 条**进新增的 `test/store-write-path-columns.test.js`：`recentContents` 与它替掉的 `all().slice(0,20)` 按集合等价**且逐位同序**（含 0/-1/undefined 落回 20、archived 行仍在、空库；顺序那条锁由评审提出，变异检验确认「取到的行一个不少、只是全反序」的写法集合锁抓不到）、`list()` 不泄漏 embedding、**SQL 级探针**（包住 `store.db.prepare` 逐条断言：无 `SELECT *`、无 `embedding`、`recentContents` 那条必须带 `LIMIT`）、质量过滤写路径不得再碰 `all()`（抛错探针）、syncMirror 不得再碰 `all()`（抛错探针 + 真镜像）、document 闸在渲染之前就由 SQL 决定（含反向判据：闸开→documents.md 出现且含该 id，闸关→删除）。**6 条变异逐条验红**，其中两条初版抓不住、补齐判据后才转红的值得记下来：「syncMirror 不排除 document」起初全绿（假 document 行根本没进镜像，判据没判别力），补种**真** document 行（`store.saveDocument` 要求 `doc_path`）+ 闸开/闸关反向断言后才红；「`recentContents` 退回 `SELECT *`」起初全绿（列清单里恰好没有 embedding），把探针扩到 `recentContents` 自身那条 SQL 后才红。**已知边界（刻意不动）**：①这笔收益按**活跃集比例**走，不是常数——在几乎无归档行的干净库上 syncMirror 的新写法（100.6ms）反而比旧 `all()+filter`（92.6ms）略贵，把一半行标 archived 后是 68.9ms 对 99.4ms；质量过滤会持续把低分行归档，真实库非零归档，所以按老写法钉「一定更快」的断言不能写；②本轮只动「每次业务写都付」的两条，`dream.js` / `dream/sleep.js` / `recall-stats.js` 里的低频 `all()` 留给后续批次；③要再压 syncMirror 那层行数线性得换按 type 分页取，而**任何截断都还不能加**——「宣称覆盖活跃集」与静默截断不能共存（#278 第一批的纪律，注释里原位保留）。
- **连续性抢救的触发器从「试过压缩」改成「历史真的被折叠了」（#249 N3 后续）**：宿主的压缩插件在 **每一步** 都会试一次压缩（`agent/pre-step` 里的 `compactIfNeeded`），而代理层会把原生压缩整个拒掉（本机实测：两个长会话 12,000+ 事件里 `compaction/start` 与带 `error` 的 `compaction/end` 各 1,287 / 2,895 次，`compaction/summary` **0** 次）。原口径把 `compaction/start|summary|end` 一视同仁地当成「压缩边缘」，于是**每次失败尝试都置位一次**：一次都没折叠成功的会话，触发器退化成「每步都救一次没被折叠的历史」。实测注入量 359 / 625 次，而真正落地的折叠只有 39 / 161 次 —— 降 91% / 88%。**根因在宿主的事件契约里**（`dsh-compaction-basic/lib/index.js`）：`compaction/end` **成败两条路都发**，成功路只 spread `lifecycle`，失败路额外带 `error`（`:484` vs `:495`）；只有 `compaction/summary` 是「正文真的提交了」的发射点（`commitCompactionBody`，`:634`），而 `compaction/start` 只是开锁标记（源码注释自述「a failed close deliberately leaves the unmatched start detectable」）。现在只认三种**内容真的被移除**的事件：`compaction/summary`、`compaction/prune`（tool-result-pruner 把超预算的旧结果真的折叠出表面，`cmp-pruner.js:159`）、以及**不带 `error`** 的 `compaction/end`；`compaction/start` 与带 `error` 的 `compaction/end` 不再置位。**为什么不能只认 `compaction/summary`**：那个口径在本环境得 0 次注入 —— 那不是修好，是把这个功能停用。**注入洪流本身是有代价的**：「不变不重复」判重按全文比较，而快照的 `next_step` 取最近一条 assistant 回复的尾部 200 字符，每一步都在变（实测 331/331、551/596 全部不同），判重挡不住它；每条注入都是往工作线里追一条消息，是代理层按内容哈希记账的 `fold-reconcile` 的候选改写源之一。回归锁 3 条（`test/continuity.test.js`）：start 与带错 end 都不置位且提案不落库、三种真落地都置位、以及照实测形状复刻的「50 次失败尝试 → 0 次注入 / 1 次真 prune → 恰好 1 次注入」。**这三条是必需的**：文件里既有的 11 处 `compaction/end` 触发点都不带 `error`，按新旧两种口径都算落地，一条都抓不住这次改动。变异检验 3/3 逐条验红（退回旧口径 → 3 条转红；只认 summary/prune 漏掉无错 end → 8 条转红；带错 end 也放行 → 2 条转红）。触发口径同步写进 `docs/CONTINUITY.md` 与 `src/config.js` 的键注释。

- **连通性测试不再把「档位被拒」报成连接失败（issue #215 后续）**：面板的「测试连通性」按钮此前是仓里**唯一**「接受并转发调用方档位、却没有兜底」的 LLM 调用面——`src/api.js` 的 `testLlmConnectivity` 直接调 `llm.stream`，档位被拒就 502 报红；而巩固/睡眠/蒸馏/总览/实体抽取的真实路径全都包在 `withEffortFallback` 里（实体抽取是 `src/index.js` 的手写等价版），被拒后丢掉 `reasoningEffort` 重试一次即成功。于是同一份配置「后台一直在正常跑、点测试却报错」，把用户引向「换哪家 Provider 都失败」这个错误结论（实际换 Provider 无用——档位是模型侧的能力声明，与线路无关）。现在探针复用 `dream.js` 的 `withEffortFallback` + `EFFORT_REJECT_RE`（单一来源，不手写正则），路径与语义与真实 run 完全一致；降级跑通返回 200 并在响应里置 `effortDropped: true`，面板在中英双语下把「连通了、但不是你配的档位」讲出来——**静默成功和静默失败一样有害**：前者让人以为档位生效，后者把人赶去换 Provider。真失败（鉴权、余额、网络）照旧 502 带原始原因，绝不重试、也不带 `effortDropped`（不制造假降级）。**流级拒收也已覆盖**：适配器把 provider 的拒收折叠成终止 `error` finish chunk（不抛错）时同样触发降级，只在 catch 里兜底的实现等于死代码。**同时清掉一处从落地当天就是错的前提**：面板与测试里那句「sleep 无回退重试，测试是事前唯一的暴露口」——`git merge-base --is-ancestor 939fbfc 25f90e4` 证明回退（2026-09-08）早于该注释（2026-09-17），它不是腐化而是出生即错，两处注释与新增静态锁一并收口。**回归锁 7 条（改写 1 条既有锁）**：抛错路径降级、流级拒收降级、真失败仍 502 且不盲重试、**抛错型真失败（socket 断开）同样不盲重试**、无档位配置时不报降级、防分叉静态锁（`api.js` 不得自带拒收正则、必须 import 单一来源且只经 `withEffortFallback` 一次）、面板降级呈现（严格 `=== true` 读取 + 文案只在成功行 + 双语成对）。既有那条「抛错即 502」锁按行为变更**原地反转**成「降级即 200」，并保留其调用计数断言（降级必须是恰好两次：带档位一次、无档位一次）。**13 条变异逐条验红**（含「探针不做降级」「流级拒收不交还」「真失败吞成成功」「**catch 路径盲重试**」「**catch 路径把真故障吞成成功**」「重试仍带档位」「自带拒收正则」「只加中文」「陈旧前提复活」等）；其中「重试仍带档位」由降级用例先一步抓住（重试仍被拒 → 502 而非 200），比字段断言更靠前，属预期。**已知边界**：`result === undefined` 那道守卫按构造不可达（两边用同一份 `EFFORT_REJECT_RE` 判同一个字符串，中间无变更；codecov patch 会把它标为 uncovered）——保留它是因为该分支一旦真被走到就意味着判据漂移，宁可退回已捕获的流失败原因也不让探针 500；本仓无 `c8 ignore` 先例，不为两行引入新约定。

- **实体抽取的失败原因不再塌缩成一句话，审计行补上它归属的那条记忆（issue #405）**：`src/index.js` 在流以 error/aborted 结束时写死 `writeAudit("error", "llm stream aborted or errored")`，`reason.failure{message,code,status,providerRetryAfterMs}` 一个字段没读——主库 `llm_audit_logs` 里 `operation_type='entity_extract'` 共 1464 行，其中 error 735 行全是这一句，429 / 配额 / 鉴权 / 超时在账本上长得一模一样，排障只能求报告人贴日志。现在改走仓里已有的 `describeStreamFailure()`（`src/dream.js`，`api.js`/`summarize.js`/`dream/sleep.js` 早就在用同一份），把 code/status/message 归一后落进 `error_message`；拿不到细节时退回原字面量，不制造新形状。同一行的 `related_memory_ids` 恒为 `[]`，审计行因此不知道这条失败属于哪条记忆——而该值本来就该从 `extractEntities(memory, …)` 的 options 里传下去，补一行 `if (memory.id) options.memoryId = memory.id;` 即可。**记账纪律照旧**：没有产生任何行就必须留空，挂一个不存在的 id 就是造虚账（`src/service.js` 的既有注释），所以取不到 id 时仍是 `[]`。**已知边界（本次刻意不动）**：`success` 仍然在流一结束就写，而 JSON 解析在其后的 `src/entities/extractor.js`——「流成功但输出畸形」必然记 success，这是结构决定的，不是这一刀能关的口子。5 条回归锁（真实 finish chunk 带 `reason.failure` / 无细节兜底 / 抛错路径 / 取不到 id 不造假 id / 防分叉静态锁——归一逻辑只许有一份）。

- **注入审计行写真实 query，并找回蒸发掉的 recall_runs 保留期清理**：两处水源在说谎。其一，`recall_runs.query` 恒写空串（实测注入行 100% 为空），而调用方 `inject.js` 本来就带着 `lastUserQuery` 传进来——信息是在 `service.js` 的落账块里被丢掉的。落账改记真值；`NOT NULL` 约束与「真没有才空串」的占位语义不变（改列约束要重建表，不值得）。下游 `recall-stats` 按 mode 分账、不读 query，面板数字逐字不变。其二，`purgeRecallRunsOlderThan` 与它的启动调用在 `dd0ed78`（v0.7.12 发布提交）里整块蒸发，而配置键 `recallRetentionDays`、README 与 `docs/CONFIGURATION.md` 一直宣称它有保留期——那张表于是涨到 18,442 行、跨度 2026-09-08 → 2026-10-13，只增不减。（数字出自一次真实部署的库，非新装环境。）**这两件必须同批交付**：query 里从此装的是用户原话，保留期就不再是「表膨胀」，而是「原话无限期留存」。启动调用读装配后的 cfg 而非 rawCfg，面板改保留期才生效；清理失败只 warn，绝不挡插件启动。

- **四个启动期清理都必须出声**：failure-table / llm_audit / distill_records 三处原先静默吞异常（`catch { /* non-fatal */ }`），与 `llm_audit` 注释里「失败只 warn，与失败表清理同款」的说法正好相反——注释是规约，代码不合规。连同 `recall_runs` 一起统一改成 `catch (err)` + `ctx.logger.warn`。理由是这一族清理的失败方式刚刚演过一遍：函数与调用一起静默蒸发，表涨到两万余行而无人察觉；清理再失败而仍不出声，同一类回归照样看不见。

- **失败表的 query 落当轮用户原话，取法与注入侧共用一份**：`failure_memories` 2,367 行里只有 69 行 query 非空（2.9%），但这个分母是误导的。按「expected 是否落在某次 `dream_runs.decisions` 里（±12h 窗口）」把它分成两侧：dream 侧 2,118 行、非空 0 行（0.0%）；入口侧 249 行、非空 69 行（27.7%）。dream 侧恒空是**设计使然**——`applyMerge` / `applyConflict` / `applySupersede` / `applyDifferentiate` / `applyUpdate` 五个巩固动作本来就不该有「用户原话」，机器批注没有意图可言。第二口径（`receipt_chain` 按 run_id 还原碰过的 memory_id，±120s 窗口）独立复核给同向结论：命中侧 0.2–0.4%，未命中侧 8.5%。所以真正要修的是入口侧：`memory_update` 工具的 `reason` 是可选参数，模型不填就没有 query——27.7% 是「模型愿意填」的比例，不是「拿不到」的比例。而工具 `execute` 的第二个参数同时握着改写动作与本轮会话，正是注入侧在吃的东西，所以没给 reason 就退回当轮用户原话，取法复用 `lastUserQuery`——**只把它 export，不复制第二份**。复制一份的代价本仓库付过几次，而「`visibleSeqs` 过滤被 rewind/compact 遮蔽的事件」这种细节在副本里最容易漏，漏了就会把用户撤回的话写进审计表；新测试专门有一条锁它。两边都取不到时写 `NULL` 而不是空串：空串会假装「有意图」，`recall_runs` 那一列当年就是被空串占位糊过去的。`expected` / `actual` / `failure_type` / `memory_id` / `before` 五个字段一个都没动。

- **mint 的记忆带上管道来源，机器写的不再落回 manual 兜底**：pattern 表 144 行 `source` 全是 `"manual"`，看着像「人手工写的」——实测是错的。按 `dream_runs` 的 `patterns.applied` 逐轮求和得 144，与表内行数 144 相等（72 轮 sleep 里 48 轮 ok，auto 轮 0），它们全是 sleep 的 `phasePatterns` mint 的；`"manual"` 只是 `saveWithDedupe` 没拿到 `source` 时的兜底值。于是「这类条目从哪来」在数据面上不可读，靠它做出的判断也跟着错。改法：**来源由调用方（管道）声明，不从决策对象取**——`create` payload 是模型写的，信 `d.source` 等于让模型给自造条目盖「人写的」戳。三条 mint 管道各自声明（`dream` 主链路 `"dream"`、sleep 两处相位 `"sleep"`），面板确认冲突那条**刻意不传**（由人触发，manual 兜底恰好是对的意思），注释写明是刻意的免得日后被当成漏传；取不到就一个字段都不传，落回原有兜底，行为与改前一致。连带更正 `service.js` 里那句「pattern 只由手工写入（实测 40 条全 source=manual）」——它的**前提**是错的，但它支撑的结论（巩固层护住而注入面不给看是同一口径两头不一致）不依赖那个前提，所以注释改写时把这点写清，免得把仍有效的决策一起推翻成无依据的推断。**不改 `?? "manual"` 兜底本身**（那会一次动到面板 / recall-stats / dream 等所有消费方的可取值），**也不回填存量 144 行**（改写用户记忆库不可撤销，留给人拍板）。

- **修掉一个能把宿主钉死的轮询**：`setEmbedder` 里的 `if (emb.ready === true || attempts >= EMBED_READY_POLL_LIMIT)` 把上限判断写在了会抛错的读取**右侧**——`emb.ready` 是 getter（OpenAI embedder 经 `settings.getVectorConfig()` 读库），getter 一抛错整条 `||` 当场中断，右侧的天花板永远轮不到。触发条件是真实宿主走的正路：插件被禁用或重载时 `fiber.dispose()` 会 `store.close()`，此后每 100ms 读一次 ready 就抛一次 `Error: database is not open`，定时器活过注释写明的「~3s ceiling; never poll forever」。修成先 `readReady()` 带 try/catch（只 warn 一次）再自增判定，探针读数由「读 46 次 / 天花板 31 被击穿 / 残留 1 个 Timer / 进程挂住」变成「31 次 / 未击穿 / 0 Timer / 正常退出」。**上限判断别写在会抛错的读取右侧**——短路求值让右侧在左侧抛错时根本不执行。

- **注释里的行号引用改成带符号名带日期**：审计指出本批在 `inject.js` 头部插了导出注释后行号整体 +5，而树内注释与交付记录仍写旧值。查下来面比这条大：本批给 `index.js` 插了 28 行、给 `tools.js` 插了 1 行 import，把**别的文件里**对它们的引用也一并推歪了。判据不取「本批改动使该行内容变了」——那会把早就腐坏的引用一起算进来；改用两个维度交叉：把引用点名的符号写成正则看它在基线里能否找到（锚点法），再用 `git diff --unified=0` 算净位移（平移法）。结论是本批推歪 3 条（已改）、既有腐坏 18 条（只登记不改，改动面不在本批写域）、反常 0 条。修法不是改数字（明天还会错），而是**去裸行号、改成「<文件> 的 <符号名>，<日期> 在 :<行号>」**——静态行号是腐坏不是笔误，只改数字治标。早期探针只跑锚点法、且把锚点抠成了引用正文里的字样，于是把一条本批造成的腐坏误判成既有腐坏；**自动从注释里猜「这条引用指哪个符号」不可靠，锚点必须人工定。**

- **会话蒸馏的作用域章：两处「读起来对、跑起来错」（自动评审核出）**：CodeRabbit 在 PR 上报了四条，逐条对着代码核验后，两条是真缺陷、一条是真问题、一条是文档歧义，全部在这一条里交代。**其一，去重命中后新行丢章**：`scopeEnabled` 与 `summarizeDedupeMode` 同开时，第二轮蒸馏会命中第一轮的行；候选筛（type + source + 时间窗）不看 scope，真正决定并不并的是 `saveWithDedupe` 的 `scopeMatches` 门。原实现用「命中就不传章」表达「不重贴既有行」，可新条目的 scope 因此变成 null——与已带章的候选不等 → 门拒 → 回落新建，而那一行**同样是新行、同样该带章**却没有章。实测两轮蒸馏留下同题两行、一行 `auto` 一行 NULL，恰好是「跨作用域隔离没做成、同题重复倒留下了」。改成两维都无条件传，让合并分支按它自己的口径处理（它只认 explicit 来源升级，从不采纳这里传的 auto 字段），「不重贴」与「新行必贴」才相容。**其二，header 字段读取会穿出解析器**：`scope.js` 文件头写着硬约束「任何异常都被吞掉」，但它只覆盖了 `session.header` 的取得与 registry 查询，header 的**字段**读取裸着——宿主给出会抛错的 accessor 时异常直接穿出，蒸馏路径上一个窗口的记忆与游标一起丢、工具路径上是一次 `memory_save` 直接失败。两处字段读取各自护住，失败落 NULL 并 warn 一次。**其三**，居中回退面板（老宿主没有右栏服务时的唯一完整入口）此前挂在没有 `tabIndex` 的元素上收 Escape、打开时也不移焦点，键盘用户只剩 Tab 摸到关闭按钮一条路；现与记忆库浮层同款：打开时焦点移进面板、Escape 挂在 window 上收、关掉把焦点还给 trigger。**其四**，配置文档里 `scopeEnabled` 一行补明「标注只贴新建行：并入既有行时不重贴」。**回归锁 4 条**（`test/scope-distill-stamp.test.js`），三条经变异验证确认会变红：回退其一时两个方向各红一条（跨作用域那条把新内容并进未标注行、同作用域那条反被门拒），回退其二、其三各红一条；还原后哈希逐一核对。

## 🧪 测试

- **ego 2-hop 用例不再拿墙钟当规格线，改钉确定性的遍历工作量（issue #409）**：原用例断言 `ms < 50` 并自称「spec §7」——那个 50ms 预算在 `docs/` 里找不到出处，而且它要抓的东西本身也不对：全量并行跑实测最坏 60.4ms，于是 CI 偶发翻车；真正的退化（把逐节点取邻接改成全图扫描）在 121 个节点上根本看不出区别。ego 路由的遍历工作量由 `limit` 卡死、与图规模无关，且请求内 `service.getRelations` 的唯一调用方就是这次遍历，所以现在数它的调用次数：小图（121 节点）上界 3×limit；再拿约 5× 大的图（641 节点）跑同一个查询，断言工作量不随图长——一条不含时钟的确定性锁，全图扫描型退化会立刻越界。墙钟只保留 250ms（≈4× 实测最坏值）的离群告警，不再是规格线。

- **蒸馏留存的完整回路由装配级用例锁住**：新增两条端到端用例，从 setting 一路走到磁盘——`setFeatureFlags` 写进 kv（面板真正的写入面）→ 真装配插件（bundle 里说关、kv 里说开）→ 驱动一轮 `session/event` 的 `turn/end` → 复查库里两张表。一条断言开着的会长行，另一条断言**从没设过这个开关时一行都不写**。另有 `test/failure-query.test.js`（7 条，含「用被撤回遮蔽的用户消息不算原话」——这条同时锁住「没有抄第二份取值实现」，naive 副本会漏掉可见面过滤）、`test/mint-source.test.js`（9 条，含**对抗条**：决策对象自带 `source: "manual"` 时管道来源照样赢，并先用 `validateDecisions(...).ok === true` 证明这个威胁真实存在）、`test/embed-ready-poll.test.js`（1 条三断言，钉住上限读取次数、越过之后不再读取、只 warn 一次）、`test/recall-retention.test.js`（七条，故意分「行为锁」与「接线锁」两半——弄丢的正是「两半都在」这件事，只锁一半，另一半断了也没人知道）。

## 🧹 工程

- **发布闸门从假绿改成真闸门（`release.yml` 的 `Verify published version`）**：原先这一步是 `echo "Published: $(npm view "@modusensus/dsh-mneme@${V}" version)"` —— 命令替换里的失败**不会**让 `set -e` 退出。v0.8.16 那次日志白纸黑字写着 `npm error code E404 / 404 No match found for version 0.8.16`，step 与 job 却都是 success：**真发不出去**（token 失效 / 权限不足 / npm 侧拒绝）与发布成功在 CI 上是同一种颜色，只有人翻日志才看得出来——而闸门的意义恰恰是没人翻日志的时候。换成 `scripts/publish-gate.mjs`：轮询 registry 公开 HTTP 面直到该版本可见，超时（默认 10 分钟 / 每 15 秒一次）即非零退出，日志里带上每次探测的原因与最终的重试次数。**为什么是轮询**——registry 有传播延迟，v0.8.16 实测 publish→可见约 4.5 分钟，一次性查询只有「忽略失败」（就是原来的假绿）或「拿传播延迟当发布失败」（假红）两种结局；而幂等跳过那条路径（版本已存在）首次探测即通过，所以只有真发新版才付等待成本。探测走公开 registry HTTP 面而不是 `npm view`：不依赖 `.npmrc` 里的 token、不依赖 npm CLI 的 E404 语义，且能区分「还没传播」与「网络异常」——两种都重试，但日志里必须分得开，否则排障又得靠猜。超时预算的语义刻意定成「等多久才放弃」而非「多久之后就算没发布」：探测成功即通过、不再回头比期限（单次探测自带 15 秒 HTTP 超时，晚到的成功最多超出十几秒），因为版本真的在 registry 上就是发布成功——消灭假绿不该顺手制造假红。14 条回归锁（假时钟 + 注入 probe/sleep/now，零网络零等待）钉住两端与这条语义：版本已发布 → 首次探测即通过、不白等；等满预算仍看不见 → 必须 `ok:false` 且入口退出 1，谁把「拿不到」改成「跳过校验」谁转红。附带修掉一个把成功报成崩溃的退出路径：`process.exit()` 紧跟 HTTP 请求会在 Windows 上撞到 libuv 的 `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`（成功路径实测退出码 0xC0000409），改用 `process.exitCode`。已知边界（已由下一条的独立改动收口）：`release` job 当时仍只 `needs: [verify, test]`，publish 失败时 GitHub Release 仍会建出来。

- **Release 不许抢在 publish 之前（`release` job 的 `needs`）**：GitHub Release 是对外的「这个版本已发布」，registry 才是唯一事实。原先 `release` 只 `needs: [verify, test]`，于是 publish 真失败（token 失效 / registry 拒绝）时 Release 照样建出来：Release 页写着 v0.8.x、registry 上却没有，用户照 Release 装回的是上一个版本——与 `Verify published version` 同源的一处豁口，那边是校验假绿，这边是声明抢跑。改成 `needs: [verify, test, publish]` 后两条路径都收口：publish 失败 ⇒ 本 job 被跳过；dry_run 时 publish 被跳过、而本 job 的 `if` 同为假 ⇒ 不会发出无从兑现的发布声明。回归锁进 `test/release-workflow.test.js` 三条：release 必须等 publish；仍必须等 verify 与 test（免得修依赖顺序时顺手绕开版本号与 CHANGELOG 校验）；publish 内必须调用那道阻塞闸门、且不得退回 `echo "Published: $(npm view …)"`（否则 release 等的是一个不做校验的空壳，第一条形同虚设）。工作流是 YAML 而本仓不引解析依赖，锁落在 `needs: [a, b]` 的内联列表形状上：改成块状列表会红，那是真变化、值得人看一眼再改锁，而不是静默失效。

- **注释里写死的行号引用改成「符号名 + 日期」**：三处在写下时都是对的（`tools.js` 的 `memory_save` 里 `resolveSessionScope` 到 `workspaceLabel` 那一段、`autoStamping` 那一行、`scope.js` 的 `createScopeResolver`），但写死行号的引用不是笔误而是会腐坏——跨文件插行会把别处的引用整批推歪，把数字改对只治当下，下次再有人插一行又错，而注释里的行号没有任何测试会去测它。改成「<文件> 的 <符号名>，<日期> 在 :<行号>」：符号名是稳定锚点，日期说明这个行号属于哪一刻的树。行为零改动，只动注释。

## [0.8.16] - 2026-10-12

## 🆕 新增

- **面板「Token 去向」三屏：把账本里已有的成本数据摊开（issue #412）**：原「LLM 消耗」卡只有一个总数与调用次数——`getLlmAuditStats` 早就返回了 `by_source`/`by_status` 却被丢弃，用户看得见花了多少、看不见花在哪。后端**新增**两个聚合并原样保留 `by_source`/`by_status`（既有形状锁不动）：`by_operation` 按 `operation_type` 分组，因为 `trigger_source` 太粗——它把 `dream_consolidate` 与 `dream_summarize` 并成一个 `autoDream`，恰好把 2026-10 审计里最大的一项（7 天 token 的 37%）藏起来；`by_day` 按天升序给趋势图供数。前端把单数字卡换成三屏：KPI 带（7 天总量 / 调用次数 / 巩固占比 / 待确认冲突，后两项分别来自 `by_operation` 与 `mneme:conflicts-changed` 事件、与 DreamStatusCards 同源）、按组件 donut（半径 15.9155 使周长≈100，`strokeDasharray` 可直接填百分比；段间留缝；`write_admission` 只计量、token 恒 0，不画弧只留图例）、7 天柱状（纵轴上限取整到整 M）+ 8 周热力（右缘对齐数据末日、左侧补齐到周一，超窗格子隐藏）。「缺日补零」与「未到 vs 已知为空」严格分开：`stats` 为 `null`（请求还没回来）整块不画柱，`{}`（已知为空）才补七根零柱；8 周热力单独请求 `days=56`，复用 7 天那份数据会让 48 格恒为 0。原 9 张状态卡降级进折叠区，开合开关挂在 `summary` 而不是 `details` 上——挂在 `details` 会把子卡片的点击一起吃掉。面板侧 6 条回归锁进 `test/client.test.js`，三条变异检验（缺列不补零、热力复用 7 天数据、开合挂错节点）各自转红后才还原。

- **蒸馏原文留存 + 记忆级溯源（issue #399，opt-in 默认关）**：蒸馏是一条**有损**管道——它把窗口喂给 LLM 拿回几条记忆，然后消费掉游标，原文此后在库内没有任何痕迹。后果是三件事同时成立：记忆没写进去的细节事后**无法回查**（不是没保存，是没地方找）；一条记忆**说不清自己出自哪段对话**；蒸馏质量出问题时**没有基线可比**。信息论依据（arXiv 2609.36059 §3 Eq.1）很直白：旁路索引不丢信息——`I(Y;M,H,X)=I(Y;M,H)`，留存原文不改变已蒸馏产物的互信息，但取回原文的能力被保住了。所以这不是「再存一份」的冗余，而是把单向替换变成可回指的**叠加索引**。形态是两张只增不改的新表（`CREATE TABLE IF NOT EXISTS`，无 ALTER、无回填、**不动 `memories`**）：`distill_records`（蒸过的窗口原文，主键 `(session_id, seq)`，`INSERT OR IGNORE` 幂等——同一窗口重蒸不翻倍且保留首次落盘时间）与 `memory_provenance`（`(memory_id, session_id, seq_start, seq_end)` 唯一索引 + `ON CONFLICT DO NOTHING`，每条新记忆回指来源窗口）。写入点在 `summarize()` 里**顺手落**：那里已经持有会话事件、已经算出窗口边界，不新建常驻管道、不新开监听器，于是留存范围与蒸馏范围天然一致；落盘与记忆写入同事务（游标消费也在同一个事务里），不存在「记忆写了但原文没落」的半截状态。**最要紧的约束是隐私谓词只有一份**：渲染与落盘都从 `publicTranscriptParts(event)` 取数，因为两条路各写一遍过滤逻辑必然漂移，而漂移方向必然是「存下来的比 LLM 看过的更多」——模型没看到的私有内容反而进了持久库，最糟的方向。口径：真实用户提示与助手公开 `text` 块两条路都进；私有推理链、插件注入的机器内容（AGENTS.md / skill 正文 / 文件变更通知）两条路都不进；工具调用入参与结果、code 输出**只进渲染、不落盘**——这是刻意的路径差异而非漂移（`codingRetrospect` 靠工具输出沉淀踩坑根因，渲染路径必须带它；但它体积大、含路径与命令、不属于对话内容），差异方向仍满足「落盘的 ⊆ 渲染的」。留存文本**不受** `distillMaxChars`（默认 24000，超长保尾部）与工具裁剪 `trim(args,300)` / `trim(out,500)` 约束——截断过的「原文」没有回查价值。删除语义两分：到期裁剪**只删 `distill_records`**，溯源链接保留指向空区间（面板显示「来源已过期」而不是查无此记忆），**绝不级联删记忆**；删记忆是另一条路，`store.remove(id)` 在事务内显式清链接（不靠 `ON DELETE CASCADE`——`store.js` 从不启用 `PRAGMA foreign_keys`，翻它会顺带激活 `recall_events → recall_runs` 那条既有约束的行为，不是本次范围）。配置照 `llmAudit` 形状：`distillRecords: { enabled: false, retentionDays: 90 }`，默认关 + 进 `LIGHT_MODE_OFF`（`retentionDays` 不进——它是时长不是行为面）；两个键都进 settings 白名单与 api.js `NESTED_FLAG_PATHS`（#254 的教训：漏了后者 effective 会静默缺键）。启动期裁剪与 `reclaim` 都读装配后的 cfg（面板改了保留期也认），且默认关时启动期不动手（一张空表不该被每次启动扫一遍）；`dsh-mneme reclaim` 报告从两项变三项，入口语义一字未动。已知边界三条：**无历史回填**（只对此后发生的蒸馏生效，从记忆反推原文是编造）、**从未蒸馏过的窗口不留记录**（窗口太小已消费游标 / 插件当时关着 / 没触发过蒸馏 / LLM abort，是「留存范围 = 蒸馏范围」的推论而非丢数据）、**不覆盖工具结果与 code 输出**。回归锁六条 + 五条：幂等（删游标换实例重跑同窗口仍一行）、隐私过滤（四类注入 + reasoning + 工具输出绝不落盘，而渲染路径仍带工具输出）、未截断（超长提示记录里逐字全文、渲染里找不到头部标记）、裁剪不毁资产（原文 0 / 链接在 / 记忆数不变 / `provenanceFor` 仍可查）、默认关零写入（写入调用计数为 0，连收集都不做）、进 reclaim dry-run 报告（报真实行数与列文本大小且一字节不改，执行只删窗口外原文），另加启动期裁剪读装配 cfg、白名单与 PUT 往返（含范围外整数被拒）、轻量模式只关 `enabled` 不动 `retentionDays`。非目标：不嵌入、不进 `fuseRecall`、不进注入、不做取代判定、不做 value histories 查询、不动 8000/300/500 三刀——这两张表是旁路索引，不是第二条检索路（接进召回是另一个决定，成本与召回质量都要重新测）。设计文档见 [docs/DISTILL.md](docs/DISTILL.md)。

- **面板手动新增记忆（issue #386 第 5 条）**：面板此前只能读、改、删、导入，**没有任何手写入口**——想记一条只能切到对话里让模型调 `memory_save`，而模型看不见的东西（一次现场结论、一条口头约定）恰恰最需要手动落库。「更多操作」菜单新增「新增记忆…」，弹层收类型 / 标题 / 正文 / 重要性 / 标签，字段与 `memory_save` 工具对齐。类型下拉**刻意不含 `document`**：那是 agent 注册长文档的指针行，铸造口唯一（`registerDocument`，#230），列出来只会让人点了才被拒。**表单不放 scope / sensitivity**：显式归属走详情抽屉那条路，它带「放宽可见性」二次确认；在新建表单里顺手盖章会绕开那道确认。新增后端路由 `POST /api/dsh-mneme/create`，落库走 `service.saveWithDedupe`——去重键仍是 `(type, title, scope, sensitivity)`，所以**同类型同标题会并入既有条目而不是长出第二行**，服务端回 `action: "created" | "merged"` 决定提示语说「已新建」还是「已并入」：两者对用户是不同的事实，都报「已保存」会让人以为自己新写了一条、实际旧行被改。三处校验比 standalone 的 `POST /memories` 收紧（口径向 `/update` 看齐）：`content` 要 trim 非空（面板是人工输入，空正文只可能是误操作）、`document` 提前 400、scope/sensitivity 不接受。写入准入（`write-admission.js`）对面板路径不生效——它无会话身份即放行——但路由仍显式处理 `action === "denied"` → 422，免得日后面板带上会话身份时静默吞掉拒绝。回归锁六条进 `test/api-routes-gaps.test.js`（①鉴权 401 且 GET 落 404；②六种 400 校验且库内零写入；③201 created 且 `source` 为 `panel`；④200 merged 且 `count() === 1`；⑤`denied` → 422 且理由随行；⑥落库异常 500），面板侧另有一条 `test/client.test.js` 锁「入口真的挂在树上」（菜单项确实调 `setCreateOpen(true)`、弹层确实被条件挂载、`onCreated` 确实刷新列表并选中新行、请求体逐字只有 type/title/content/importance/tags、表单不得长出 scope/sensitivity 输入框、类型下拉不得含 `document`）。评审期补的两处：**成功路径不得重置 `busy`**——提示要停 900ms 才关窗，那段时间按钮若重新可点，第二次同 type+title 会落进同一行并由 `appendContent` 把正文再追加一遍，提示还会从「已新建」翻成「已并入」，一次误触就写坏一条记忆；因此整个弹层只允许错误路径重置 `busy`，按钮文案也随之改成 `busy && !msg`，免得写完了还写着「保存中…」。另把字段锁从「整包里包含这些词」改成在 `CreateDialog` 源码切片上匹配真实请求体写法（在整包上断言 `clientSource.includes("title")` 恒真，等于没锁）。两侧都做了变异检验：面板/后端逐条把锁打回坏状态都转红（含「菜单项变哑」「弹层摘掉」「成功路径放回 setBusy(false)」「按钮文案只看 busy」「表单长回 scope」「不 trim title」「打错路由」这类只有肉眼才能发现的退化）。

- **面板存储回收入口（issue #386 第 4 条）**：库文件只增不减，回收一直只能靠命令行（`dsh-mneme-maintenance`）或独立服务的数据面，面板侧连「现在能收多少」都看不见。状态页新增「维护」分区与「存储回收」卡：挂载即 GET 一次预估，摆出文件体积、空闲页、本次会清掉多少条输入快照与多少条归档向量；改窗口后必须点「重新估算」，数字与输入框不一致时执行钮保持禁用——对不可逆动作来说，确认态里摆着另一个窗口的数字是最坏的一种错位。执行是**两步确认**：第一次点击只进确认态（换成仓库既有的实心红 `mneme-btndangerconfirm`），确认态里把窗口与 VACUUM 状态一并锁死显示，第二次点击才发出请求，请求体逐字 `{dryRun:false, confirm:true, olderThanDays:Number(days), vacuum}`。**VACUUM 默认关**：它会短暂独占数据库（别的进程此时写入会 `SQLITE_BUSY`），属可选动作，默认开等于每次回收都替用户独占一次库。**VACUUM 失败不得渲染成干净的成功**：两个 UPDATE 各自提交且不可逆，VACUUM 只负责把文件缩回去，半成功态单独出文案说明「清理已完成、不可逆、重跑幂等」，并且无论成败都露出回执号（缺失时明写「未记录」）——不可逆动作没有回执，出事时无法对账。面板侧不使用 `window.confirm`（宿主 webview 里不可靠），确认门是渲染出来的分支而不是阻塞弹窗。后端新增路由 `GET/POST /api/dsh-mneme/maintenance/reclaim`，底下就是 `src/maintenance.js` 那一份与 CLI、standalone 共用的实现，**未改动数据面**（`src/api-standalone.js`、`src/maintenance.js` 零改动）：GET 恒为只读预估；POST 默认 dry-run，要真执行必须带 `dryRun:false` + `confirm:true`，否则回 400 `confirm-required` 并**附上那份 dry-run 报告**（确认的依据就是报告里的数字，且报告必须描述「将要执行的那个动作」——带了 `vacuum` 就得看到会 VACUUM 的那份，否则用户照着「不 VACUUM」的估算按下去）。两个方法都要鉴权：这是不可逆内容丢弃的入口，不能有例外。窗口解析在两侧**刻意不同口径**：GET 是 query 字符串域，只收十进制整数字面量（`/^\d+$/`），**不用 `Number()`**——它把空串、空数组、纯空格都化成 0，而 0 在这里的含义是「清掉全部快照」，最坏解释绝不能从一个畸形输入静默拿到；POST 收 JSON 数字域，字符串 `"3"`、`-1`、`3.5`、`true`、`{}`、`[]` 一律 400（`NaN` 不在坏输入列表里：JSON 表达不了它，`stringify` 会把它变成 `null`，而 `null` 与缺省同义、落默认窗口）。边界值 0 两侧都合法。`invalid-json` 与 `invalid-body` 分开报（前者查调用方序列化坏了，后者查把数组当 body 发了），不用会吞成 `{}` 的 `parseBody`。报告**不加包装层**，字段就在顶层——面板与 standalone 两个客户端必须看到同一个字段路径。接线：`createApi` 增第 9 个参数 `maintenance`，`src/index.js` 把实例构造前移到 webServer 块之前并同时传给面板与 standalone（构造晚了面板路由拿到 `null`，功能「看起来加了」但每次都回 503；少传则如实报 503 `maintenance-unavailable` 而不是把 `undefined.reclaim` 落成崩溃，既有 14 处不传第 9 参的调用照旧工作）。回归锁 14 条进 `test/api-routes-gaps.test.js`（鉴权、GET 只读且畸形窗口不落最坏解释、POST 默认 dry-run 且三个改库原语一个都没被调用、确认门回带同窗口报告、执行真清且行数不变只置列、非布尔 vacuum、invalid-json 与 invalid-body 分开、POST 数字域、缺依赖 503、抛错映射 500 且 logger 留住原始错误文本、非 GET/POST 落 404、报告无包装层、执行时 VACUUM 真的跑、确认报告复述调用方要的窗口），面板侧 8 条进 `test/client.test.js`（32 个 i18n 键中英成对且分区真的渲染、路由是 in-process 那条而非数据面、请求体逐字含确认门且全卡只有一处 POST、无 `window.confirm`、卡片真的挂在状态页维护分区下、成功态只在确认门另一侧且 stale 时禁用、VACUUM 失败与回执如实渲染、VACUUM 默认关且非 2xx 带出服务端 error 串且成功后复位确认态）。**独立验证**：第三方复核方独立重做了实现者报的全部 19 条后端与 12 条面板变异（全部 RED），并**额外找出 5 条契约硬要求没被任何锁钉住的覆盖洞**（最严重的是「VACUUM 默认关」——危险默认没有任何测试守住），已逐条补锁并同样做变异检验转红；另有一处诚实记录：去掉 GET 内层 catch 后**只断言状态码抓不住**（外层 catch 也兜 500），必须靠注入 logger 断言原始错误文本留住才算真锁住。**评审期（PR #410）另修三处**：① `olderThanDays` 补**上界** `MAX_RECLAIM_WINDOW_DAYS = 3650`（与 `llmAudit.retentionDays`、`recallRetentionDays` 同值），GET 与 POST 两侧统一——整数校验挡不住量级，`1e20` 也是整数，而 `maintenance.reclaim` 会拿它算 `now() - days * 86400000` 再 `toISOString()`，超出 `Date` 有效范围就抛 `RangeError`；GET 侧还要额外挡 `Number.isFinite`，否则 400 位十进制字面量化成 `Infinity` 会被当成畸形输入静默落回默认窗口 7——调用方要一个巨大窗口，实际只清了 7 天外的东西，且报告上写着 7 看不出异样。② `confirm-required` 分支里那份 dry-run 报告挪进 `try/catch`：它在 `readBody` 的回调里计算，外层 try 那时已经退栈，抛出去就是一个没人接的 rejection——调用方拿到的是「一个字节都没回」，而不是执行路径给出的 500 `internal`。③ 面板「未记录」文案改成「未记录（审计未启用或回执写入失败）」：`writeReceipt` 返回 null 有两种成因（审计被关、或回执写库失败只 warn），旧文案把后者说成前者，而这行出现在不可逆操作的结果区，用户会照它去对账。面板同时补上本地窗口上界（超界直接提示窗口不合法，不发请求，免得用户把 400 看成网络故障）。补锁三条并逐条变异转红（GET/POST 两侧量级、confirm-required 抛错映射 500、文案必须同时点出两种成因）。

## ⚠️ 行为变更

- **`dreamMaxTokens` 默认值维持 131072，并补上「调小反而更贵」的实测依据（#135 成本审计）**：审计的原始假设是「把默认从 131072 降到 8192~16384 能省 token」，实测否定了它，故**默认值不动**，只把结论与证据写进 `config.js` 注释与文档。三条依据：① 这个键是**上限**不是计费口径（流式按实际用量计费，与 `sleepMaxTokens` 同口径），压上限只在真撞顶时生效，而近 10 天 88 个成功轮的 output 中位 24022、**73.9% 超过 16384**；② 撞顶的后果不是「少烧一点」而是**整轮失败**（截断 → `extractJsonArray` 得 null → `no json array in llm output`），且调度器只有 `ok` 轮才刷新基线（`src/dream.js:905-915`，刻意设计「失败必须能立刻重试」），下一次写入用**同一批输入**重跑；按 133 个有真实用量的成功轮逐轮折算净总量：cap=8192 **+49.7%**、cap=16384 **+54.1%**、cap=24576 +43.3%、cap=32768 +15.9%、cap=49152 +6.5%、98304 起为 0；③ 真正的大头它治不到——把「时间就近」配上的 133 次成功调用的决策正文（merge/update 的 content+title，剥离代码自动补的隐式 keep）按中英分估约 419,487 token，同一批调用输出合计 3,543,111 token，**正文约占 11.8%**（换算方法敏感性区间 8.2%~22.0%，逐轮中位 12.1%），其余约 88% 是推理与 JSON 骨架，病根是推理与正文共享 `max_tokens` 单一池子，能治它的是 `dreamReasoningEffort` 与模型选择。**共享预算这件事在插件侧没有接口可分离**：宿主（DSH）侧确有分离机制（`DEFAULT_THINKING_BUDGETS`、`adjustMaxTokensForThinking()`、`clampThinkingBudgetToAnswerRoom()` 保证正文至少留 1024 token），但**仅 Anthropic Claude 路径默认生效**；chat-completions 网关（volcano-engine / deepseek / glm 均在此列）须由路由 profile 开 `compat.supportsThinkingTokenBudget` 并指定 `compat.thinkingTokenBudgetField`（上游端点还须认这个字段，asar 注释明写 "Off by default"），且两者都是 **profile 级**配置、插件 `ctx.llm.stream()` 无法 per-request 传递——故本次只把这条约束与前置条件写进注释（含「需要旧行为的库显式设回 131072」，以及显式调小仍然允许、但需知悉净成本方向）。**用户可见行为零变化**（默认值与上限都没动）。

- **新增 `dreamMaxMergePerRun`（默认 40）：单轮 merge 决策数量闸（#135 成本审计派生）**：merge 是巩固里**唯一回吐正文**的动作——每条 merge 都要求模型重新写出合并后的 content（实测 2113 条 merge 平均 550 字符/条），而 keep / archive / conflict 都不带正文，所以单轮 merge 数是「输出里正文占比」唯一可控的杠杆；此前 update(2) / create(5) / archive(8) 都有上限，唯独 merge 没有。形态与现有三道**完全一致**：全局信号、`dreamSkipInvalid` 也不豁免、超限整单拒绝（run 记 failed）。默认 40 的校准依据（只读探针：全库 246 轮 / 近 10 天 88 轮 `dream_runs.decisions`）：每轮 merge 数全库 p50 7 / p90 15 / p99 28 / max 39，近 10 天 p50 9 / p90 20 / p99 39 / max 39 —— 40 即观测分布上沿（历史命中 **0/246**），与 archive 闸默认 8 恰为其 p90=max 是同一校准法：面向未来的尾险护栏，**不是成本削减工具**（现有三道闸在实测分布下命中率均为 0.0%，同一性质）。刻意保守的理由是代价不对称：整单拒绝 = run 记 failed = 基线不刷新 = 同输入重跑，一次误伤约等于该轮成本 ×2；而探针里 merge≥15 的大轮正文/显式决策比例都正常（10~22%），没有失控特征。想用覆盖换成本的用户可自行调低（面板可调，`1`–`200`）。

## 🐛 修复

- **归档净增速率改用精确归档时刻（issue #275 第二批）**：`memories` 表新增可空列 `archived_at`，`GET /api/dsh-mneme/recall-stats` 的 `archive` 块与面板「记忆复用」卡的归档净增速率从**代理口径**升级为**精确口径**。代理口径取行的 `updated_at`（`setArchived` 翻标志位时刷它），偏差方向是**偏高**：对已归档行做一次普通 `memory_update`，或对同一行重复调 `setArchived(…, true)`，都会被算成「本窗口新进归档」。精确口径下 `setArchived` 只在「活跃 → 归档」那一次落值（单条 `UPDATE` 的 `CASE WHEN ? = 1 AND archived = 0`，`archived` 取更新前值，无 TOCTOU 窗口），取消归档清 `NULL`，**重复归档不刷新**——重复归档不是新一次归档，刷新它等于把旧毛病换个入口复活。`updated_at` 的既有语义**刻意不动**（面板排序、快照哈希、CAS 都读它），两列职责分开：`updated_at` = 最后一次写，`archived_at` = 归档时刻。存量归档行**不回填**：用 `updated_at` 回填等于把被推翻的代理口径固化成看不见的脏数据，留在 `NULL` 至少是「已知的不可知」；读侧 `toRow` 把 `NULL` 读作 `undefined`（与 `sensitivity` / `occurred_at` 同款），新增 `archive.undated` 单独计数这些行，**不计入 `addedInWindow`**（迁移当刻窗口内的存量归档行同样是 `NULL`，既不能证明在窗口内也不能证明在窗口外——用 `updated_at` 顶替是走回代理口径，按 0 充数是把「不知道」伪装成「没有」）。「入库即归档」（`store.save({archived:true})`）落值 = 入库时刻，否则 `archived=1` 而 `archived_at=NULL` 会落进存量行语义、白丢一条当下发生的归档；`update()` 的 patch 不能写该列（否则给精确口径开了绕过幂等/清空语义的后门）。回归锁 `test/store.test.js` 六条（legacy 库迁移建列且存量行留 `NULL`、重开幂等不重复 ALTER 不动已有值、归档落时刻/取消清空、`updated_at` 既有语义不被动、`save({archived:true})` 时刻 = `created_at`、`update` 忽略 patch 里的 `archived_at`）＋ `test/recall-stats.test.js` 六条（按 `archived_at` 取时刻、**核心回归锁**：归档后 `memory_update` 刷 `updated_at` 不得算窗口新进且先断言前提成立、取消/再归档落新时刻、重复归档幂等、存量 `NULL` 计 `undated` 不顶替、口径升级不波及其他四项指标）。变异检验三条：把读侧退回 `Date.parse(m.updated_at)` → 3 条转红；写成 `m.archived_at ?? m.updated_at` 兜底 → `undated` 那条转红；去掉 `archived = 0` 条件让重复归档刷新时刻 → 幂等那条转红。

- **存储回收的两个 HTTP 入口收口到一份口径（issue #411）**：面板路由 `/api/dsh-mneme/maintenance/reclaim` 与 Bearer 数据面 `POST /maintenance/reclaim` 底下是同一份 `src/maintenance.js`，但 HTTP 外壳一直是**整段复制**的。于是 #410 修好面板侧之后，数据面还停在旧形态：窗口没有上界（`1e20` 也是整数，`maintenance` 拿它算 `now() - days * 86400000` 再 `toISOString()` 抛 `RangeError`——而它发生在 `readBody` 的回调里，外层 `try` 那时已经退栈，调用方拿到的是**一个字节都没回**，不是 500），确认门里那份 dry-run 报告同样没兜错。现在口径（错误码字符串、默认值、报告形状、`MAX_RECLAIM_WINDOW_DAYS = 3650`、确认提示、warn 文案）只写在新的 `src/reclaim-http.js` 里，两个入口都调 `parseReclaimQuery` / `parseReclaimJson` / `readReclaimFields` / `reclaimReply`，各自只留鉴权与路径。**顺序也是契约的一部分**：`invalid-json` → `invalid-body` → 503 `maintenance-unavailable` → 字段校验——端点整个没接线时报「窗口不合法」是误导（调用方会去改窗口，改完照样 503），所以两侧都补了锁钉住这个先后。防复发不靠注释（段头那句「改这里时那边一起改」正是漂移发生的地方），靠 `test/reclaim-http.test.js` 的静态锁：`invalid-older-than-days` / `invalid-vacuum` / `confirm-required` / `maintenance-unavailable` / `storage reclaim failed` / `MAX_RECLAIM_WINDOW_DAYS` 这六个字面量在 `src/api.js` 与 `src/api-standalone.js` 里**一个都不许出现**，同时两个文件必须真的 import 共用模块并调用它——光删字面量不接线等于把功能删了。新增测试 14 条：`test/reclaim-http.test.js` 13 条（解析、校验、答复形状、抛错、防分叉），`test/maintenance.test.js` 1 条从**数据面自己的端口**打真 HTTP（窗口上界、确认门报告复述被问的窗口、勾了 VACUUM 就真透传），另给面板侧与数据面的 503 各补一条顺序断言。11 条变异逐条打回坏状态全部转红（含「把口径复制回数据面」「数据面不再调共用答复」这两条防分叉锁本身）。

- **面板文字对比度全面达标 WCAG AA（issue #178）**：面板有 270 条 `color` 声明，此前 **70 条**在浅色或深色主题下达不到 AA（正文 4.5:1、大字号 3:1；浅色 65 条、深色 5 条，最差的两条 `.mneme-statfoot` 只有 1.26 / 1.64）。根因是面板直接拿宿主的**标签层** token 当正文色（`label-tertiary` 50 处、`label-dimmed` 4 处）：这些是给分隔线/占位符用的低对比层，不是正文层。另有三处**图形**同病（不在文字口径内，按 3:1 复核）：热度条与热度点的冷档用 `label-dimmed` 压在热度轨道上只有 1.14:1、关系图连线描边 1.26:1，等于把三档热度画成同一个看不见的灰。修法不是逐条换颜色，而是在四个渲染根上定义**面板自己的语义色层**：`.mneme-x,.mneme-overlay,.mneme-triggerwrap,.mneme-topentry{…}` 六条 `--mneme-*`（`fg-dim` / `graphic-dim` / `accent` / `danger` / `warn` / `ok`），每条都用 `color-mix()` 从宿主 token 混出——`fg-dim` = `label-primary` 60% + 透明（浅 4.94 / 深 6.30），其余同法。**四个根一个都不能少**：`.mneme-overlay` 与 `.mneme-topentry` 是 `createPortal` 出来的独立子树，`.mneme-triggerwrap` 挂在宿主 sidebar footer 插槽，只挂 `.mneme-x` 的话这三个根拿不到变量、静默退回旧色。顺带修掉 **5 个幻影 token**（`--dsw-alias-state-error` 19 处、`state-warning` 14 处、`state-success` 3 处、`border` 2 处、`state-warn` 1 处）：这些名字宿主从未定义过，一直靠 CSS 兜底字面量在跑，宿主改配色时面板不会跟——现全部换成真名（`state-error-primary` / `static-amber-600` / `border-l1` 等）。另需分清：`label-dimmed`（4 处）与 `label-tertiary`（50 处）**都是真实存在的宿主 token**，问题不在名字而在用法——宿主把它们定位成分隔线/占位符的低对比层，面板却拿来当正文与图形色。三处 knockout 配色一并修：`.mneme-conflict-primary` 浅色主题下白字压品牌蓝 `#4176e6` 只有 4.23:1，底色换成 `--mneme-accent`（浅 5.32 / 深 7.67）；`.mneme-entrybadge` 深色主题下 `bg-layer-1` 压 `#c33` 只有 3.06:1，底色换成 `--mneme-danger`；`.mneme-btndangerconfirm` 底色同步换成 `--mneme-danger`，并把写死的 `#fff` 换成 `var(--dsw-alias-bg-layer-1)`——它旧的写死白字只在旧底色上侥幸过关，底色一变浅就会在深色主题掉到 2.67:1。回归锁 `test/contrast.test.js` 五条：①把宿主 token 的浅/深取值快照硬编码进测试（CI 上没有宿主包，读不到 asar），逐条重算全部 `color` 声明的对比度，两主题都必须过，**解析不出的颜色记失败而不是跳过**（否则改成 `var(--mneme-unknown)` 就能静默溜过）；②面板引用的每个 `--dsw-*` 必须在快照表里存在（幻影名回归锁）；③语义色层的选择器必须恰好是那四个根（少了根主锁照样全绿——主锁只算颜色，不知道变量有没有继承到）；④图形色（`background` / `stroke`，非 `color`）单独按 3:1 复核——热度条、热度点、打卡点、关系图连线都不在主锁的视野里；⑤虚线关系边不得靠 `opacity` 区分（无 `memory_id` 的边同时命中 `.mneme-gedge` 与 `.mneme-gedge-dashed`，后者的 `opacity:.7` 把 50% 描边压到浅色 2.28，而图形锁只读单条规则、看不见这种叠加）。变异检验七条：改淡 `fg-dim`、一处正文用回宿主标签色、塞回幻影名、渲染根少挂一个、热度冷档改回宿主 `label-dimmed`、一条 `color` 改成解析不出的 `var(--mneme-unknown)`、虚线边加回 `opacity:.7`，七条锁分别转红。

## 🧹 工程

- **benchmark 诚实性写进 CONTRIBUTING（中英双语）**：本仓的调研材料里混着自报数字与元数据矛盾（竞品 README 的「token 降 72%」「1372× 吞吐」；`NOASSERTION` 许可证却挂 MIT 徽章）。新增一条纪律：只引可复现的数字；引用他人的 benchmark 必须标注**自报**还是**独立复现**；无法核验的声称按宣传处理、不得进我们的文档；借鉴设计读 README 就够，借鉴代码先读 LICENSE 原文——`NOASSERTION` + MIT 徽章等于「未定」，不等于 MIT。

## [0.8.15] - 2026-10-10

## 🆕 新增

- **面板暴露后端已有能力（issue #386 第一批）**：三张只读卡补齐「后端已实现、面板未暴露」的信息盲区。① 状态页「库内一览」新增「Markdown 镜像」健康卡，读 `GET /api/dsh-mneme/health` 展示 `mirror.status`（ok/degraded/unknown）、未落盘提示、`last_error` 三码（磁盘满 / 权限不足 / 同步失败）的人话映射与上次尝试/上次成功时间——面板侧与后端同为 **fail-closed**：请求失败或 unknown 一律显示「未知」，绝不显示「正常」（镜像写失败此前在库内完全静默）；② 设置「连接与安全」新增「独立服务 `dsh-mneme-serve`」卡（一行示例命令 + 复制，并提示它与外部访问 API 默认抢同一端口、令牌同源）；③ 同组新增「MCP 服务 `dsh-mneme-mcp`」卡（可复制的 `.mcp.json` 挂载片段，数据面走外部访问 API 的 Bearer）。三张卡纯展示，不做进程启停/守护/端口探测，不加配置键；示例命令必须带 `-p @modusensus/dsh-mneme`——bin 名与包名不同，裸 `npx` 会去装一个不存在的同名包（`test/client.test.js` 有字面量锁）。
- **记忆库落点检测告警（issue #368）**：`memoryDir` 落在宿主 profile 作用域（形如 `…/profiles/<名字>/…`）时，启动打一条可操作告警——#218 末楼记录过 profile 被清理导致整库连带丢失的实际事故。判定是纯路径段匹配（跨平台分隔符、大小写不敏感，只认显式 `profiles` 段，不做「看起来像用户数据」的猜测：漏报可容忍、误报等于狼来了）。**只检测不搬迁**：不改行为、不动数据、不加配置键、不进 settings 白名单（路径配置不是行为开关，与 `documentDir` 同口径），存量用户零迁移。根 README 中英成对补「记忆库落点建议」节。

- **注入前判定 `preInjectGate`（issue #380，E12 D1 裁决落地，opt-in 默认关）**：每帧注入候选出池后、进入 system prompt 前，一次**池级** LLM 调用判出「会向本次请求注入意见/立场」的记忆（判定协议与 E12 实验 protocol-preinject.txt 同源；E12 实测判定+过滤把谄媚率 26.9%→2.5%，且 MemGauge 三阶段考卷实测写入/巩固/检索预算三面对内容毒均无防线——这是唯一过预注册判据的机制）。两级语义复用 #254 writeAdmission：`enabled` 观察档（判定完成落 `llm_audit_logs`，真实 token 用量 + 被标记记忆 id，先看真实负载的意见占比分布）、`enforce` 缓存命中帧真滤除（E12：判定+标记比过滤差 +17.6pp，判定结果**绝不进模型上下文**）。宿主注入渲染是同步回调 → 判定走 async prefetch + cache 同步消费（queryVectorCache 同款），冷缓存首帧降级为原样注入、下一轮同 key 渲染生效；判定失败原样注入 + `degraded` 审计行（审计行**无条件落**，无默认模型路由时 `model_id` 落 `unknown` 占位），防线故障永不阻塞注入；连续降级熔断一个冷却期（判定器系统性坏掉时不逐帧花钱，到期自动恢复）。审查加固（#382 评审）：判定与滤除移进 `service.injectCandidates` 的 `touchRecalled` **之前**（与 strictScope 同纪律——留在调用方做时，被滤掉的记忆照样刷温时钟并落 `mode='inject'` 曝光账，反馈环会把闸门想压下的意见记忆重新顶上来），`recall_runs` 的「实际注入集」随之只吃滤后集合；**整池被标记**时放弃本帧 enforce（fail-open：记忆正文可影响判定模型，一条指令型记忆不该让整个记忆块静默失明），形态即审计行的 `n_flagged == n_pool`；`clear()`（dispose 钩子）后置 disposed、在飞判定不回写缓存；缓存命中刷新序（LRU）。pin 池（#249 逐字保真）与 graphHint 线索行豁免；候选映射 `m#<i>` 局部序号（E13b 实测 UUID 回显脆弱）；缓存键 = 查询 + 候选 `id:内容` 集（轮换/新记忆/内容被就地修正即重判）；`llmAudit` 关闭时本闸不运行；lightMode 强制关（`applyLightModePreset` 支持点分键）。白名单 + 计数锁 +2 + 文档（CONFIGURATION.md 新节）。

## ⚠️ 行为变更

- **`dreamMergeGuard` 默认值 `false` → `true`（issue #339 / E8）**：巩固 merge 护栏自 v0.8.13 引入时是 opt-in 默认关，现改为默认开——合并对象命中长保留类型（与 archive 护栏同表：preference/pattern/rejected_solution/constraint/pitfall）的 merge 决策整条跳过，`dreamSkipInvalid`（默认开）下被跳条目进 `dream_runs.skipped`、run 记 degraded。依据是它引入时就已写明的机制：archive 护栏只挡 archive 不挡 merge，而 merge 的「更精炼摘要」恰是约束失真的主通道——E8 实测巩固损耗里 10/26 条被丢约束已归位 guarded 类型仍被 merge 吃掉；同类压缩管线的实测也显示安全规则被同速压缩后一轮只剩 53%、五轮只剩 10%，且全程无报错信号。需要旧行为的库显式设 `dreamMergeGuard: false`（面板可关）。

## 🐛 修复

- **面板 `memory_runtime verify` 的假失败：验证跑到包内去找模型（#387）**：`embedModelCacheDir` 的约定是「空 = `~/.dsh/mneme/models`」（README / CONFIGURATION.md / LOCAL_MODEL.md 同口径），local-embedder 与 reranker 也都按 `String(x ?? "").trim() || 默认` 解析；但 `tools.js` 的 verify 分支把这个值原样交给 `verifyPayload`，而默认 engine 的 `if (cacheDir)` 让空串等同于「不设置 `env.cacheDir`」——transformers.js 于是转去找包内相对路径，报错指向 `node_modules/@huggingface/transformers/models/Xenova/...`。真实嵌入用的是用户目录那份（所以检索一切正常），只有面板验证在包内找，报出 `functional: false` 的假失败；CLI（`scripts/mneme-runtime.mjs`）自己解析了默认目录，于是同一份运行时「CLI 通过、面板失败」。修法是把解析收进 `src/runtime/verify.js` 的默认 engine（新增导出 `resolveModelCacheDir`），让「验证与真实推理用同一份模型」成为模块自身的不变量——任何调用点传空值都不会再验错地方（收在调用方只能修掉这一处）。顺带补同一调用点的第二处信息缺失：verify 此前不传 `model`，恒探默认小模型 `Xenova/bge-small-zh-v1.5`（与 `localEmbedModel` 默认值同字面量，因此只有换过模型才暴露），用户换模型时那份结论不是他实际使用的那份，现在按 `config.localEmbedModel` 探（空值仍落默认，默认配置逐字节不变）。回归锁四处：默认 engine 省略 / 空串 / 纯空白 cacheDir 都落用户级默认目录、显式目录不被默认值顶掉、`cacheDir` 与 `model` 沿线透传、以及走面板同一条路的端到端用例（`memory_runtime {action:"verify"}` → `verifyPayload` → 默认 engine，假 transformers 入口记录它收到的模型与目录）；兜底做变异检验（把 `resolveModelCacheDir` 还原成旧行为时三条用例变红）。
- **事务内创建的记忆实体抽取被静默丢弃（#372）**：`scheduleEntityExtraction` 在事务内直接 return（注释写 deferred，实际 `transaction()` 从不补跑），而自动蒸馏的全部写入都裹在 `service.transaction()` 里——`session:*` 来源的记忆自 0.8.x 起 100% 抽不到实体（报告者库内数据：9-25 后 337 条自动蒸馏记忆 0 抽取 0 审计）。修法：事务内入队、COMMIT 成功后由事务本体补跑（回滚路径丢弃，绝不对已回滚的行抽取）；`saveWithDedupe` 的合并分支补触发抽取（此前并入的新内容永不进实体面；`saveAttr` 按 (entity_id, attr_key) 先失活再插入，重抽幂等）；`writeAudit` 在 LLM 路由解析失败（modelId 为空）时对非 ok 状态补一条 warn——消灭 #108 同款「零实体零日志」盲区。报告者（lqs50）三条主发现全部对源码坐实；其建议的「finally 里补跑」已修正为仅 COMMIT 成功后补跑。

## 🧹 工程

- **code-scanning 依赖告警清零（`sharp` 0.35.4 → 0.35.5）**：GitHub code-scanning 上仅剩的一条 open 告警是 `sharp@0.35.4` 命中 `GHSA-wq5f-xc86-pv6w`（CVE-2026-96889，severity high，修复版 **0.35.5**——随包把上游 librsvg 带到 2.63.2）。它在 mneme 里不是直接依赖，而是 `@huggingface/transformers` 声明的 `^0.35.4` 传递依赖（本地嵌入运行时构建面，npm 用户装不到）。只改 lockfile 不够：`runtime-manifest.json` 把 `sharp` 与 23 个 `@img/sharp-*`（libvips 1.3.3）连 tarball 与 sha512 一起钉死并分发给用户，而扫描器看不见 JSON 清单，漏洞版本会继续发出去。故 lockfile 与清单同步升到 `sharp 0.35.5` + `@img/sharp-* 0.35.5` + libvips `1.3.4`（同一 `^0.35.4` 区间内，无 API 变更）。可达性本身很低——mneme 只做文本嵌入与重排，没有任何 `sharp()` 调用（不解码 SVG），RCE 还需 glibc Linux 且要攻击者提供 SVG；修的理由是升级免费且清单面向最终用户。`npm audit`（含 dev 与 `--omit=dev` 双口径）0 vulnerabilities；全量测试 1561/1560 pass/0 fail/1 skip。

- **npm 包 `files` 补发 `docs/`，`allowScripts` 对齐 lockfile**：README 有 9 处相对链接指向 `docs/*.md`，而 `files` 白名单不含 `docs`——这些设计文档在 npm 页面全 404（GitHub 上正常）。白名单加入 `docs`（8 个 md 随包发布）。同处清掉另一笔陈旧账：`allowScripts` 还写着 `onnxruntime-node@1.24.3` 与 `sharp@0.34.5`，实际锁文件是 `1.30.0` / `0.35.5`，而 sharp 0.35.x 已不带 install 脚本——按 `1.30.0` 保留 onnxruntime 的 postinstall 白名单、删除 sharp 条目（#384 明确欠的后续）。

## [0.8.14] - 2026-10-06

## 🐛 修复

- **strictScope 硬过滤被图召回绕过（#371，#17 A3 的图召回分支）**：`injectCandidates` 的硬过滤原本长在 entityRecall 图召回合并**之前**——entityRecall 本身不做 scope 门控，被过滤出局的显式他域行会被图召回重新打上 `graphHint` 带回候选池，`graphInjectHint` 开启时作为 [检索线索] 行进入注入块（宿主自动注入与 standalone `/context` 同受暴露；为 #370 端点做可达性评审时由 CodeRabbit 发现）。修法是把硬过滤移到图召回合并之后、pin 池之前——顺带保证越权行进不了 pin 池；A2 软加权语义（auto / 存量他者保留可见）不受影响。暴露面 = `strictScope` + `entityRecallEnabled`（`graphInjectHint` 决定是否泄入注入文本）多开关同开，默认全关。回归锁配变异检验（还原旧过滤位置测试变红）。

## 🆕 新增

- **standalone API `GET /context`（issue #370，#363 承诺）**：把宿主注入管线开放为端点——Mneme-Bridge 这类网页端桥接可以删掉自建的 pins 启发式了。`GET /context?q&topK&threshold&agent_scope&workspace_scope` 返回 `injectCandidates` 全语义（优先级分层 / 编码门控 / heat / scope 软加权 / hybrid 语义路 / pin 前置）+ 画像 + 规则的结构化聚合 `{profile, rules, items, pinnedCount}`，不含渲染文本（语言 / 时间前缀 / 热记忆是宿主会话概念，调用方自渲染）。与宿主注入的两点 HTTP 面差异：查询向量即时嵌入——首次调用即走语义路，不等异步 prefetch（宿主注入渲染必须同步）；不做跨轮轮换（daemon 无会话状态，调用方自管）。`threshold` 是 importance 阈值（默认 3，与 `/search` 的相似度 threshold 同名不同义）；scope 两参全缺 = 不解析（软加权与 strictScope 硬过滤都不触发，与宿主会话身份取不到时同构），任一给出则缺维按 fail-closed。recall_runs 记账随 `injectCandidates` 内建（#217 曝光型访问事件，`mode='inject'` 与检索命中同表分账）——宿主注入同样记，端点自动同口径。`/search` 顺手补 scope 透传（`searchMemories` 本就收参、8790 此前没有入口；不传参数行为逐字节不变）；`createStandaloneApi` 新增可选 `embedder` 注入（宿主与 `dsh-mneme-serve` 各传 semantic 装配的同一实例），缺省时 `/context` 降级规则 + BM25 档，嵌入失败同理绝不 500。宿主外部访问与 daemon 同享该路由；测试锁形状（四键）、空 q 规则档、threshold 语义、pin 前置、scope 硬过滤、嵌入接线与失败降级，daemon 侧全链路含 recall_runs 分账锁。
- **daemon 向量检索（#365，#363）**：`dsh-mneme-serve` 的 `/search` 接入完整语义管线——embedder/reranker 装配与 boot 自动回填从 `index.js` **纯搬移**至 `src/semantic.js`（宿主与 daemon 共用同一份，调用时序契约原样；`backfillMissingEmbeddings` 经 index.js barrel 再出口，测试调用方零改动），daemon 侧新增 `createVectorIndex` 接线与 `--embed` 参数：`local`（默认，自管 runtime/嵌入模型缺失时经 `provisionRuntime` download 档自动取件，可用 `DSH_MNEME_RUNTIME_TARBALL_DIR`/`DSH_MNEME_RUNTIME_MIRROR` 换离线/镜像来源；失败降级关键词并打可操作日志）、`ollama`、`openai`（读宿主面板 vector-config）、`off`。向量轴有注入假 embedder 的回归锁；`createServeRuntime` 因此转为 async、语义键默认值在 `daemonSemanticCfg` 逐键锚定 config.js。
- **独立服务 daemon（`dsh-mneme-serve`，#363）**：mneme 现在能在 DSH 宿主之外常驻——`src/serve.js` 的 `createServeRuntime` 用最小装配（store → settings → mirror → service → maintenance → standalone API，每步锚定 index.js 装配行号）把数据面跑成独立进程，第三方集成（网页端桥接等）不必为挂载记忆库而保持 DSH 开机。第一期刻意无 LLM：巩固（autoDream）与蒸馏结构性不在 daemon 内，这是与宿主「单写者」的机械保证，不靠用户自觉。token 与 DSH 面板/CLI 共用同一 kv 凭证，端口/主机解析链与外部访问一致；`createStandaloneApi` 新增 `strictPort` 选项——daemon 的配置端口被占即报错退出而非顺延（第三方把 URL 写死，静默换端口等于坏），不传该选项的宿主旁路行为不变。`/search` 照常落 recall_runs，第三方检索的复用统计不缺数。多进程共存（daemon 与宿主同库互写互读）有专门回归锁；已知限制（双进程去重竞态、镜像双写、版本偏斜）见 docs/DAEMON.md。
- **heat 注入侧拆独立开关（`injectHeatEnabled`，opt-in 默认关；issue #218）**：heat 乘进注入排序在真实年龄混合的库上会饿死老约束（对照实验里 importance-only 排序的注入遵从显著更优，现行量级表现为拟合参数），注入侧因此拆出独立开关：默认关时 `heatEnabled` 开启后热度字段 / sleep 保护 / 面板投影照常，但注入排序乘数恒 1（与 heat 关闭逐字节一致，平价锁）；显式开启恢复「层内乘 heat」的旧序（老用户回滚口）。召回侧时钟（touchLastAccess）与 sleep 降级联判不受本键影响。开关纪律照旧：config schema 与 settings 白名单成对注册，旗标计数锁同步。

## 🧹 工程

- **发布准备脚本在 CRLF 检出上不再假成功（`scripts/release-prep.mjs`）**：该脚本用 `/^(# Changelog\n\n)/` 匹配 CHANGELOG 文件头，而 Windows 检出是 CRLF——正则命中不了，`replace` 退化成空操作，**脚本却照样打印 `✓ … 占位节`**，`git status` 里看不出任何异常（CI 跑在 ubuntu 是 LF，所以只有本机发版会中招，v0.8.13 那次即如此、最后靠人工补的占位节）。规则抽成 `dsh-mneme/scripts/changelog-prep.mjs` 的纯函数：行尾两种都吃、插入内容跟随原文件行尾、带 BOM 也认；匹配不上则如实回报 `header-not-found`，入口**报错退出（exit 1）**而不是假打印成功。配 6 条回归测试（LF / CRLF / BOM / 幂等 / 回报契约 / detectEol）。
- **standalone API 的 `/status` 版本号不再硬编码**：该端点此前返回模块内的字面量常量，发布时不会随 `package.json` 一起 bump——手上的 0.8.13 实例对外报的是 `0.7.12`，第三方集成据它判版本会读到假数据。现改为复用 `version-check.js` 的 `PACKAGE_VERSION`（运行时读 `package.json`，宿主侧 `/api/dsh-mneme/status` 走的就是这条），测试断言同步改成锁 `PACKAGE_VERSION` 而非字面量——旧断言把常量钉死，正是「发布漏 bump 而 CI 全绿」放行的原因。

## [0.8.13] - 2026-10-03

## 🐛 修复

- **密钥 / PII 判据三处加固（`src/sensitive-scan.js`，PR #356，均为合并后独立复审发现）**：① **回溯有上界**——`email` 的 local part 与 `connection_string` 的 scheme 都作用在含 `.` 的字符类上，缺上界时每个起点都要一路重扫到结尾才失败（O(n²)），而判据在写入路径上同步跑：实测 34KB 点分链 0.6 秒、120KB 对抗串 23.5 秒（email 18.6s + 连接串 4.1s），等于把写入卡死；加上界后同输入约 60ms，边界取 RFC 5321 给 local part 的 64。② **赋值型规则左边界不再排除 `_`**——环境变量名正是拿 `_` 当分隔符，原写法让 `DB_PASSWORD=` / `MY_API_KEY=` / `MYSQL_PASSWORD=` 这类「前缀_关键词」整类漏放（只有恰好落在行首的 `API_KEY=` 能中）；放宽后 #332 的 26 条语料仍全绿，挡误杀的仍是那道占位符守卫。③ **身份证档补校验位**（GB 11643 / ISO 7064 MOD 11-2）——原先只有银行卡档有 Luhn，18 位纯数字（订单号 / 内部编号）先被身份证规则命中，等不到银行卡那条的校验。三处都配了回归测试，并做过变异检验（改回原写法各自变红）。判据仍在 `sensitiveScanEnabled` 默认关之后，线上行为不变。
- **strictScope 硬过滤被 `entity:` / `attr:` 前缀检索绕过（#17 A3 的漏网分支；issue #357 / PR #358）**：`searchMemories` 里这两条前缀路在**函数入口**就 return，而硬过滤写在**后半段**的融合池上——早返回的路根本走不到，于是显式标注为他者 scope 的记忆换这两个前缀就能原样读出，而且是**满分**返回（连 A2 的 ×0.5 降权都没有）。暴露面是 `scopeEnabled` + `strictScope` + `entitySearchEnabled` 三者同开（默认全关），而 `entity:` 正是 #24 图谱线在推的语法。修法：scope 闸抽成 `gateByScope()` 单一实现，融合池与两条前缀路三处共用，让「过滤点写在哪」不再漂移（同 #349 把阈值口径收进 `activeStoreSize()` 的理由）；闸门插在 `topK` 截断**之前**（先 filter 后 slice）——反过来会让出局的候选占掉名额，`topK=1` 且首位出局时直接返回空数组；同时闸门必须在 `touchRecalled` **之前**，否则出局的行仍会被刷回温时钟、并在被动确认开启时 bump 关联边，命中反馈落到了调用方本不该看见的行上。`strictScope` 关（默认）时逐字节不变；他 scope 行的 A2 软加权要不要一并补到这两条路，按 #339 的口径另行决定。

## 🆕 新增

- **写入边界的密钥 / PII 判据（`sensitiveScanEnabled`，默认关；PR #354）**：写入准入（#254 第 1 级）此前只跑空白 / 噪声两类判据，密钥 / PII 那一档按设计留了注入点而没实现。现在补上 `src/sensitive-scan.js`——纯确定性、零 LLM，先认形状再认关键词（赋值型规则带占位符守卫，所以「把 API key 放进环境变量」这类讨论句不报）。命中落审计 `metadata.deny.reason='sensitive'` + `kind`（密钥 / PII 分档，便于先看分布再决定放行策略），审计位与 #332 定的形状一致。开关分层：本键只决定「这类判据参不参与」，命中之后是仅告警还是真拦仍由 `writeAdmission.enforce` 决定（默认仅告警、拦截 opt-in）。回归样本集（10 条密钥 + 4 条 PII 正样本、12 条负样本）原样跑真判据：正样本不漏、负样本不误杀。
- **能力说明补 scope 声明规则（`memory_save` 工具描述；PR #355）**：`memory_save` 的 `workspace_scope` / `agent_scope` 是必填面，此前的指引只讲「该不该写」，没讲「写给谁看」。现在在 `memory_save` 的工具描述尾部补一条判断规则：只在记忆确实只属于一个 workspace / 一个 agent 时才标注，否则两个都留空（未标注 = 处处可见，是安全的默认）。写进工具描述而不是总则——它是单工具的判据，总则那五条讲的是「何时查 / 何时写 / 何时 no-op」，加第六条会把单工具语义抬成全局纪律。#249 第二批；注入时机（N0 能力说明 / N1 分池 / N2 尾声提醒）未动工。

## 🧹 工程

- **发版说明与流程收尾**：CHANGELOG 条目去掉非公开单号与实验代号，并新增 `### 贡献者 / Thanks` 小节；CONTRIBUTING 补两条发版惯例。

### 贡献者 / Thanks

- **@heptaspirit** — 写入边界的密钥 / PII 判据（PR #354）与 `memory_save` 的 scope 声明指引（PR #355）。

## [0.8.12] - 2026-10-01

## 🐛 修复

- **巩固阈值基线跨重启持久化（issue #89 基线半边）**：#291 只把时间闸门 `lastRunAt` 从 `dream_runs` 恢复了回来，阈值基线 `baseline{count,chars}` 仍是调度器闭包里的内存变量，进程重启归零。库里记忆远多于阈值（默认 10 条 / 5000 字符）时，重启后第一条写入（`notifyWrite` → `dreamHook` → `maybeSchedule`，更新类写入同样计入）就让 `overBase` 成立——**阈值被整个绕过**，直接开跑一整轮巩固。0.8.11 实测一天四次重启，其后第一轮巩固发生时窗口内只新增 6 / 7 / 0 / 8 条记忆（1427 / 1488 / 0 / 1509 字符），每轮约 16 万 tokens（consolidate ≈7.5 万 + 总览 ≈8.8 万，`llm_audit_logs` 实测）。现在成功轮把「本轮结束后的活跃库规模」写进 `dream_runs.store_count` / `store_chars`（新增两列，幂等迁移，两列同时有值或同时为 NULL），调度器构造时按 `run_type='auto'` 播种；认不出行（新库、升级后还没跑过成功轮、老行两列为 NULL）就退回零基线——**不假装知道基线**，行为与升级前逐字节一致。阈值口径抽成 `activeStoreSize()` 单一实现，`shouldTrigger` 与落库共用：两处各写一份过滤条件的话，重启播种读到的基线会与运行期判定漂移（一个把 document 算进去、一个不算），而这种漂移只在重启后才显形。run 自报的基线与审计行是同一份数字，进程内刷新改用它，两条路径不再各算一次。
- **蒸馏 JSON 崩溃窗口的 salvage**：实测 10-20% 的蒸馏窗口输出了
  含记忆条目的完整 JSON 数组，只因中段一处语法错误（如杂散引号）被 `parseSummaryJsonResult`
  整窗拒收——失败路径的生产行为是游标不推进 + 温度 0 重试同文同错 = 该窗口记忆静默丢失，
  无任何用户可见信号；再蒸馏场景（摘要再当输入）崩溃率翻倍。修复：解析失败时做括号配对
  双遍扫描（字符串感知 + 盲扫，去重合并）截出完整的顶层对象逐个 parse，救活的条目走正常
  白名单校验后照常写库、推进游标；审计 `metadata.json_salvaged: true` 留痕。截出 0 条不视为
  「显式空数组」，窗口保持可重试；lib-smoke 的三类退化输入行为不变。
- **工具结果新旧两种形状都收（PR #353）**：蒸馏采集 `tool/result` 事件只认旧形状（载荷与 `isError` 装在 `data.message.content` 的 `type: "tool-result"` 块上），而 DSH 0.2.x 起内核直接投递 `role: "tool"` 消息本身（`content` 只有 `type: "text"` 块、`isError` 挂在消息上）——本机 14 个 v4 会话实测 `tool/result` 1095/1095 全是新形状，工具输出与工具报错**被整批静默丢弃**。现在两种形状都收，下游 `textOf` / `isError` / `trim` 一律不动。感谢 @dustinmoon78。

## 🆕 新增

- **图谱锚定层 Activation Anchoring（issue #24 块1）**：在 `entityRecallEnabled` 的「查询命中实体 → 挂联记忆进融合池」之上再加一层级联——命中实体作锚定种子（`graphSeedCap` 封顶，默认 12），沿 `entity_relations` 按 `graphCascadeDepth`（默认 2）向邻居扩散，邻居挂联的记忆以跳数配额权重（1:2:3-hop = 0.5/0.3/0.2）补位进池，恒低于种子直达分（attr 1.0 / relation 0.9）。级联 BFS 逐层懒取邻居（>1 跳真正可达），邻接查询双向绑定（方向写反的关系行不丢）。默认关=检索行为与 #219 单跳轴逐字节一致（关档连种子裁剪都不生效）。新增三键 `graphAnchoringEnabled`/`graphSeedCap`/`graphCascadeDepth` 注册进 feature_flags 白名单，面板可启停；lightMode 强制关。
- **边权重演化 Weight Evolution（issue #24 块2）**：`entity_relations` 加 `weight`/`source` 两列（幂等迁移，存量行按 manual 1.0 认账）——建边来源决定初值（manual/confirmed 1.0、llm 0.4、tag 0.3），LLM 抽取自动建的边标 `source='llm'`；演化走 `bumpRelationWeight`（只加不减、封顶 1.0，单条 `UPDATE ... MIN(1.0, weight + ?)` 原子抬升，负/非有限增量在存储边界拒绝）。新增两键 `graphWeightEnabled`/`graphWeightDelta` 注册进 feature_flags 白名单，面板可启停；lightMode 强制关。触达侧接线见块4（被动确认）。
- **关联提示防幻觉 Injection Budget（issue #24 块3）**：图召回候选进注入时默认只参与排序、不改变注入块构成（`graphInjectHint` 关，保守档）；开启后以固定句式「[检索线索]」标注、并在首个线索行前加引导语（链路信息非事实断言），条数由独立预算 `graphInjectBudget` 约束——既不受 document 预算约束、也不挤占 `maxItems` 槽位。线索行不进 pin 池（pin 会在保守档下把它放回块内，绕过开关）。新增两键注册进 feature_flags 白名单；lightMode 强制关。
- **被动确认 Passive Confirmation（issue #24 块4）**：把「人工认可/删除/忽略」的确认门槛收敛成例外管理——正常触达（记忆被召回/注入）即视为对挂联关系边的被动确认，`store.getRelationsByMemory` 反查关联边后 `bumpRelationWeight` 抬一格（只加不减、封顶 1.0，自激回路由封顶遏制）。`graphPassiveConfirm` 与 heat 是独立闸门（`heatEnabled=false` 时仍可演化边权），且受块2 总闸 `graphWeightEnabled` 约束——两键同开才生效，单开通道键绕不过「演化默认关」。仅异常路径暴露给用户复核的复核 UI 留后续块。新增键注册进 feature_flags 白名单；lightMode 强制关。
- **`dreamMergeGuard`（opt-in 默认关）**：巩固 merge 护栏——合并对象命中
  长保留类型（与 archive 护栏同表：preference/pattern/rejected_solution/constraint/pitfall）的
  merge 决策整条跳过。实测巩固损耗里 10/26 条被丢约束已归位 guarded 类型仍被 merge 吃掉
  （archive 护栏只挡 archive 不挡 merge，「更精炼的摘要」恰是约束失真的主通道）。
  `dreamSkipInvalid`（默认开）时被跳条目进 `dream_runs.skipped`、run 记 degraded；关闭时整单拒绝。
  dream 与 sleep 两条链路同一判据；白名单 + 计数锁 +1。

### scope

- **A2 软加权补齐到注入通道**：此前 ×0.5/×1.25 只作用于 searchMemories，
  实测「explicit 标注 + 软档」的注入集与无标注逐条相同（80/80）——自动注入这个主泄露面上
  软档形同虚设，而文档本就承诺「关闭时全部为软隔离」。现 `scopeEnabled` 开启且会话至少一维
  可解析时，注入规则路比较器在层内数值积乘 `scopeMultiplier`（priority 档位不动）、selectiveInject
  相似度重排乘同乘数；未激活时乘 1，排序与改动前逐字节一致。strictScope 硬过滤保持在软加权
  之前，与检索侧叠加顺序一致。

## 🧹 工程

- **基线持久化回归集 9 条，全量测试 1441 → 1450**：无种子对照组与播种组同库同写入（一个仍触发、一个被拦下——锁的正是这个差异，否则播种被忽略时两条断言同真同假）、阈值照常累积（+10 条仍触发）、run 自报基线优先于现场计算（运行后再长 15 条仍不触发）、成功轮落库 / 失败轮不落、sleep 行不进 auto 基线、半个基线被拒、老库补列幂等、非法种子（半个 / 负数 / 非整数 / 非对象）一律按「没有基线」处理、收尾取证失败既不反噬审计行也不写假基线、`index.js` 接线源码锁。**变异检验**：把播种改成忽略种子（`toBaseline(baselineSeed)` 恒为空）→ 2 条变红；把「成功轮落基线」分支短路 → 1 条变红。
- **宿主开发依赖对齐 0.2 线（PR #344）**：`peerDependencies` 自 #121 起就声明覆盖 0.2.x，`devDependencies` 却停在 `^0.1.0-rc.6`（0.x 语义 = `>=0.1.0-rc.6 <0.2.0`，永远装不到 0.2 线）——**声明支持 0.2、CI 却从没跑过 0.2**，而桌面端 DSH NEXT 内置内核已是 0.2.0-rc.1。开发依赖对齐 0.2.0-rc.1，lockfile 与 CI 真落在声明覆盖的版本上。
- **brace-expansion 钉到 5.0.12（PR #345，CVE-2026-102276/102277/102278）**：osv-scanner 三条告警（两条 high 栈耗尽 DoS + 一条 medium 二次时间 DoS）全落在 devDependency 链的同一包上——实际打不着（不被仓库自身 import），但 lock 合规仍要清；overrides 抬 pin 号即清零，`npm audit` 双口径 0 vulnerabilities。
- **测试数口径收拢到共用模块（PR #346）**：双 README 的测试数以五种形状重复（1 徽章 + 4 条命令注释），而两条写入路径各存一份替换规则——release-prep 只覆盖徽章 URL、`badge:sync` 才覆盖全部，**自动路径反倒成了漂移来源**（v0.8.11 发版后徽章 1437、注释停在 1431）；替换规则收进共用模块，两条路径单一实现，下次发版不再各改一半。
- **CI 加宿主版本兼容腿（PR #348）**：新增 `test-host-legacy` 作业，把 `peerDependencies` 声明的 0.1.x 两段（0.1.0-rc.8 / 0.1.7-rc.2）各真跑一遍全量测试——此前这两段一直「声明支持却没人验证」，与 #344 是同一类缺口的两侧。

### 贡献者 / Thanks

- **@dustinmoon78** — 蒸馏采集兼容 `role:"tool"` 形状（PR #353，新旧形状都收），修复新内核下工具输出与工具报错被整批静默丢弃。

## [0.8.11] - 2026-09-30

## 🐛 修复

- **侧边栏入口不再盖住「新会话」图标（PR #338）**：宿主 0.2 的侧边栏收起时只把开关（`left:12px`）与「新会话」（`left:48px`）固定在 Windows 标题栏上，而记忆入口沿用了同一个 left —— 两者完全重叠，宿主的「新会话」被压在下面，左上角只剩两颗图标。现在入口用一条更具体的规则排到「新会话」右侧 84px，并让 `--dsh-windows-menu-start` 顺延到 120px、「应用 / 编辑」菜单右移让位；这段覆盖只在收起且入口确实挂上时生效（`:has([data-sidebar-collapsed=true]):has([data-plugin-entry=…])`）。真机确认收起态为 `[开关][新会话][记忆] 应用 编辑`，无重叠。
- **冻结冲突裁决后，入口红点立刻消失（PR #338）**：裁决成功时冲突队列本就广播 `mneme:conflicts-changed`，但只有状态卡订阅了它，侧边栏红点漏订——只能等 60s 兜底轮询才更新，用户反馈「消失得很慢」。现在红点订阅该广播立即重取，打开面板时也重取；计数收进模块级单例，两处入口（portal 与 footer 回退）共享一条轮询（原先各起一条且互不同步），并发请求去重，最后一个订阅者离开即停表。60s 兜底轮询保留：后台 autoDream 自己产生/消解冲突时没人广播，靠它浮现。

## 🆕 新增

- **记忆入口改为低调面板行（PR #338）**：展开态入口 portal 进宿主 `nav.panelList`，套用 `panelRow` 的实时类名与图标/标题槽位类名，成为「插件 / 自动化任务」之后的第三个面板行。此前它套用「新会话」按钮的类名，展开后与「新会话」长得一模一样（同款高亮大按钮）——根因是**宿主 CSS 后注入，同特异性时宿主赢**，插件自己的配色覆盖从未生效。类名一律从活元素读（哈希前缀随宿主构建变），并剔掉激活态修饰类 `panelActive`，免得入口跟着宿主当前选中的面板常亮。
- **自绘 mneme mark，替换借来的「归档」图标（PR #338）**：不再用宿主的 `IconArchiveOutline*`——「归档盒」与记忆库里的归档动作是同一个符号，用户看不出这是记忆插件；而且宿主图标名换代时（#287：`Outline20` → `OutlineRegular` / `OutlineMedium`）只认一代就会把 undefined 交给 `h()`，落成 React #130 把整个 slot entry 崩掉。改为自绘螺旋（记忆痕迹 / 召回回路），规格逐条对齐宿主：16 栅格、`fill:none`、`stroke:currentColor`、描边 1；路径是 6 段三次贝塞尔拟合（与逐点采样版逐像素一致），源码里只有 200 字符。四处入口（浮层标题栏 / footer 回退 / 侧边栏 portal / better-sidebar tab）共用同一颗。
- **插件列表的图标与文案（PR #338）**：`package.json` 声明 `icon`，宿主 `iconOf()` 只收包内相对路径、realpath 不许跑出包目录、仅 SVG/PNG/JPEG/WebP、≤256KiB，命中后内联成 data URI；`assets/icon.svg` 自带品牌蓝 `#4176e6`（宿主 `--dsw-static-deepseek-500`），因为列表把它渲染成 `<img>`、继承不到 `currentColor`。列表标题与描述改读包内 `locale/en.json` 与 `locale/zh.json`（英文 `mneme`、中文 `mneme 记忆库`），`exports` 放行 `"./locale/*"`——少了这一行，宿主用 ESM resolver 读不到字典（`ERR_PACKAGE_PATH_NOT_EXPORTED`）且**静默**回落成裸包名 `@modusensus/dsh-mneme`，文件乖乖躺在包里也永不生效。

## 🧹 工程

- **面板守卫净增 6 条，全量测试 1431 → 1437**：收起态不遮挡（锁 84px / 120px 两条规则与 `:has` 守卫）、`panelActive` 不外溢、badge store **真执行**时序用例（用 `new Function` 抠出源码里那段 store，注入受控 `apiFetch`/`setInterval` 断言请求去重与定时器引用计数）、mark 自绘且不再探测宿主图标名、列表图标的声明/文件/同源漂移校验、locale 的 exports 门槛与字段形状。红点用例做过**变异检验**：把 `listeners.size === 1` 改成 `> 0`，两条用例立刻变红（"still one timer for both entry buttons"），确认测试不是空转。

## [0.8.9] - 2026-09-28

## 🐛 修复

- **V4 写入准入兼容（issue #326，PR #327）**：全部 16 处会话消息写入点（蒸馏、注入续接、巩固、
  睡眠、实体抽取、连通性探测）的 `source.kind` 从裸 `"plugin"` 改为生产者自有 kind
  `"plugin:dsh-mneme"`（`plugin` 字段保留）。DSH 0.1.7-alpha.1 起的 V4 写入校验把
  kind 缺失/空串/恰好等于 `"plugin"` 的消息整条拒绝
  （`format v4 message requires a producer-owned source kind`）：0.8.8 在新版宿主上
  压缩边缘触发时当前轮直接报错（continuity 注入点，实测见 #326），且该次抢救因边缘
  消费即删不会重试；其余 LLM 管线写入点同批统一，防宿主后续收紧时扩大受害面。
  读侧过滤（`kind === undefined || kind === "user"` 白名单）不受影响，历史库里的旧形状
  事件无需迁移。新增静态形状锁（`test/llm-message-source.test.js`）防止新增写入点回退
  到裸 kind。

## 🆕 新增

- **面板状态页与设置页重排版（PR #328）**：状态页九张卡拆成「库内一览 / 后台运转」两个扫读分组，
  多指标卡片（记忆分类 / 实体分类 / 记忆复用 / 注入预览）从「·」串联的说明长句改成一行
  一条的指标行（label 左、数值右），热度分布卡改三档堆叠条 + 分档计数——原「热门数」
  大数字易误读成总量；注入预览的 `maxItems=` / `threshold=` 裸键名改白话标签。
  设置页重组为「个性化 / 记忆引擎 / 搜索 / 连接与安全 / 帮助」五个分组（运行模式提前到
  功能开关之前、向量搜索并入搜索组、API Token 与外部访问 API 相邻为「连接与安全」），
  全部小节统一 boxed 卡片样式；功能开关说明全面白话化（document 记忆 / 严格隔离 /
  高峰时段等），逐行「重启 DSH 后生效」后缀收敛到卡片级一处——生效语义不变
  （feature_flags 仍是启动时合并，见 `src/index.js`）。意见与反馈入口重做：图标行 +
  副标说明 + 版本 footer（兼当「关于」收尾）。补 `memory.tab.summary` 中文标签
  （此前状态卡直接漏出英文 "summary"）。
- **状态卡网格排布规整化（PR #328）**：概览区三卡改 `auto-fit` 恒铺满（行尾不再留洞）；「记忆复用 /
  注入预览」在宽容器下各跨两列补齐引擎区的奇数行，跨列仅在 ≥2 列容器生效
  （container query 守卫，单列下撤掉避免隐式轨道撑爆布局）；向量卡在 2 列档位跨满整行。
- **面板星形全线统一（PR #328）**：详情抽屉编辑态的重要度下拉（文本星号，角尖锐且无法与 SVG 星
  同形）改为 SVG 星形按钮行（实心/描边与查看态同一规则，radiogroup + 逐星 aria-label）；
  重要度筛选 chip、图谱侧卡提及数、注入预览的行内星号统一走共享 `StarGlyph`
  （同一份 Lucide 路径）。`test/client.test.js` 星形守卫同步收紧为「全文零文本星号」。

## [0.8.10] - 2026-09-29

## 🐛 修复

- **注入路径 4 处截断点切开 emoji 代理对 → 会话级 400（issue #334，PR #335）**：UTF-16 `slice` 切在代理对中间会留下孤立高位代理项，序列化成非法 UTF-8，DeepSeek API 对每个请求回 400；畸形文本随注入消息被永久写进会话历史，此后每一轮都带着它（换话题/重启都不恢复）。新增 `safeSlice`（尾字符是高位代理即丢弃），热上下文查询/回复、lastUserQuery、记忆条目 4 处截断点全部换用；回归测试以「孤立代理项不存在」锁语义，配阴性对照。

- **恢复 v0.7.11 误删的对话开始时间注入（issue #34，报告 #333，PR #335）**：`injectTimePrefix` 于 v0.7.2 引入（issue #34），v0.7.11 面板大改版时随一次批量删除静默消失、CHANGELOG 无登记（同刀误删的 `escapePromptVars` 已随 #162/#165 恢复，本函数漏了）——用户按 CHANGELOG 开着开关实际什么都不会发生。本次按 v0.7.2 语义原样恢复：键名/默认值（false）/格式 `[当前时间: YYYY-MM-DD 周X HH:MM]` 不变，存量 feature_flags 恢复即生效；per-session 闩锁保证每个新会话只注入一次。

- **saveWithDedupe 透传显式 epistemic_status（trustEpistemicWeighting 写入通路缺口）**：创建路径此前丢弃显式字段，store 回退内容标记推断（中文正则）——英文/无标记内容一律落 subjective，EPISTEMIC_WEIGHTS 对整池均匀 ×0.7，`trustEpistemicWeighting` 的重排对工具主路径写入的记忆**整体空转**（v0.4.5 起消费者在、写入通路断；patch 路径 store.update 本来就通）。E 系列四臂实验现场抓到（重排臂与对照臂注入序逐条相同）。修复后 undefined 保持推断行为（存量零变化），显式值优先（契约同 resolveEpistemicStatus）；回归测试锁「observation 加权前后分数不变——字段丢失则全体缩放当场红」。

## 🆕 新增

- **写入准入第 1 级：确定性硬拒（issue #254，PR #332，贡献者 heptaspirit）**：saveWithDedupe 写入前对内容做确定性扫描——空白/噪声行（blank）与密钥/PII 形状（sensitiveScan：AWS Key、GitHub PAT、JWT、私钥块、邮箱、手机号、身份证）直接拒收不入库；`writeAdmission.enforce` 默认关（第一阶段只计量），审计行打 `gate=level1` 落 `llm_audit_logs` 供真实流量回看；被拒内容不进去重键、不占写入预算，审计回填跳过被拒行。sensitiveScan 语料全用 GitHub 官方文档示例值（运行时拼接成完整形状，源码与提交历史零真实凭据）。

## 🧹 工程

- **supersede 旧值探针进 recall benchmark（anti-update，E6/#280 链，PR #330）**：benchmark-recall 的 TEST_CASES 支持可选 `forbidden` 字段（forbidden id 进 top-K 即记 `forbiddenHit` + LEAK 标记），seed 复刻 applySupersede 落库状态（loser archived=1 + superseded-by 注记）。新增 `test/recall-anti-update.test.js` 6 例钉成回归锁：四路默认检索对归档行是**排除**不是降权、取代是归档不是删除、`includeArchived` 显式口子仍在。依据 StatemenBench anti-update probes。测试 1405 → 1411（当轮）。

## [0.8.8] - 2026-09-27

## 🆕 新增

- **蒸馏思考强度设置项（issue #315，PR #316）**：`summarizeReasoningEffort`（`off`/`low`/`medium`/`high`/`none`，默认 `none` = 不发送字段、行为不变）。思考型模型蒸馏时推理烧光输出预算、总结为空，配 `off`/`low` 可封顶推理；档位被拒自动去字段重试一次（`withEffortFallback` 共享、拒收判别式 `EFFORT_REJECT_RE` 提单一来源）；面板「功能开关 → 自动总结」下新增档位下拉。
- **压缩边缘双落点（issue #249 N3，PR #314）**：`continuityRescueEnabled`（默认关）——宿主压缩前抢救「正在做什么」：连续性提案落新表 `continuity_proposals`（`(session_id, kind)` 唯一、满 200 弃新）+ 同一份快照追加为序列末尾插件消息（压缩摘要器只看对话内容）。三字段确定性抽取、全程不调模型；降级为持久规则不算失败。新增回归 14 条（`test/continuity.test.js`），文档见 [docs/CONTINUITY.md](docs/CONTINUITY.md)。
- **错峰队列镜像到巩固（issue #239 第 4 项，PR #320）**：`dreamPeakHours` + `dreamPeakMaxDeferMinutes`（默认 120）——高峰不调模型，skip 审计 + 择时补跑，baseline 不刷新（攒到非高峰一次大 run）；时段解析三件套抽零依赖模块 `src/peak-hours.js`，顺带消除 #316 引入的 dream↔summarize 循环依赖。新增回归（`test/dream-peak-hours.test.js`）。
- **autoDream 连续失败退避（issue #292，PR #322）**：`autoDreamFailureBackoff`（默认关 = 行为逐字节不变）——开启后有效最小间隔 = `dreamMinIntervalMinutes` × 2^连续失败数，成功清零，封顶 30 分钟（只拦增长、不压小用户配的大基数）。计数内存态，跨重启冷却由 #291 持久化负责。新增回归 5 条（`test/dream-failure-backoff.test.js`）。
- **配置说明一页（issue #290，PR #322）**：新增 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)——以 `src/config.js` schema 为唯一正本，147 键全覆盖：按功能面分组，每键给默认值 / 作用 / 开启后果与冲突；lightMode 联动键逐行标注。两个 README 文档索引各加一行。

## 🧹 工程

- **GitHub issue 模板三件套（PR #321）**：bug / feature YAML forms（双语、环境字段对齐历史高质量报告）+ config.yml（空白 issue 关闭、问答引导 Discussions、漏洞引导私密通告）；feature 模板内置实现口径自查与 AI 辅助披露。
- **双 README 重复徽章行去重（PR #319）**：9-24 合并解冲突复制出的 tests 徽章与 `npm test` 注释重复行（根 README 三处、包内两处）手工去重——`badge:sync` 全文替换只会一起刷新、永不自愈。

## [0.8.7] - 2026-09-24

## 🐛 修复

- **DSH 0.1.7 系宿主上面板入口整块消失（issue #287 / #309，PR #310）**：宿主 `dsh-client-ui-primitives`
  在 0.1.7-alpha.1 起把图标命名从「像素后缀」（`IconArchiveOutline20`）换成「字重后缀」
  （`OutlineRegular` / `OutlineMedium`）且不留旧名别名，`lib/client.js` 取到 `undefined`
  交给 `h()` 渲染，落成 React #130，宿主 slot 把崩溃的 entry 整条摘除——侧栏「记忆」入口
  与记忆库面板一起消失（0.8.5/0.8.6 均受影响，跨 Windows/macOS 实测一致）。修复：运行时
  按旧名 → `Regular` → `Medium` 顺序探测，全缺时降级为无图标而非崩溃；0.1.6 系旧宿主
  链首命中不丢图标。回归守卫锁链序、裸常量不得直达 `h()`、4 个渲染点全过助手。
  感谢 chengxinshengglj-png（#257/#258/#287 三份高质量报告 + 本修复）、idoall（0.1.7-rc.1
  macOS 复现与 0.8.6 未带修复的拆包证据）、idonweb（五版本 primitives 拆包对拍钉住断点）、
  lqs50（Windows 复现与控制台日志）。

## 🆕 新增

- **存储无损回收维护入口（issue #275 第一批，PR #307）**：新增 `src/maintenance.js` 与
  `dsh-mneme reclaim` 子命令（standalone 数据面 `POST /maintenance/reclaim`）。两项零价值
  判断、零条数变化的回收：`dream_runs.input` 按保留窗口（默认 7 天）置空（run 的骨架、
  LLM 决策原文与 receipt 一律留住、永不删行）；归档行向量置空（检索 SQL 恒带 `archived = 0`、
  按定义不可达）。刻意不挂启动路径、不接定时器、不开 `auto_vacuum`：这是不可逆的内容丢弃，
  只由人显式触发（默认 dry-run，带 `--apply` 才执行，`--vacuum` 单独指定）。报告口径按
  VACUUM 前后体积量，列文本大小只作上界；执行留一行 receipt。取消归档时服务端重新排队嵌入，
  回收不是单程票。实测（活库副本：177 个 run 的输入快照 + 295 行归档向量，磁盘足迹
  69.5 MiB → 50.8 MiB，VACUUM 含 checkpoint 1.2 s）与代价见 `docs/STORAGE.md`。
- **升格吸收的 evidence 随之归档 + 归档侧第五指标（issue #275 拍板 5，PR #312）**：
  `memory_document` 注册成功后同一事务把被吸收的原子 evidence 行翻归档（只翻标志位、
  内容与审计全留、可还原；`keep_evidence_active: true` 可退出；pinned 池 constraint /
  preference 永不自动归档；document / summary 两类自有生命周期不吸收）。重注册新版文档时
  认回自己此前吸收过的 evidence 行（窄口径：别的文档引用照旧拒绝、捏造判据不变）。
  `recall-stats` 新增 `archive` 块（归档总行数 / 窗口内净增 / 日均速率 / 按内容哈希可压掉
  行数），面板「记忆复用」卡同步展示；判据用内容哈希而不用向量近重复——回收动作本身会清
  归档行向量，指标不能建在会被自己回收掉的数据上。
- **写入准入第一阶段：只计量、不拦截（issue #254，PR #305 + #311）**：新增
  `src/write-admission.js`。三个确定性测量点随每次会话内新建行落进 `llm_audit_logs`
  （一行一个新建行，全程旁路、任一步失败只 warn、绝不反噬写入）：
  ① g1 会话写入预算——`session_key` 可空列 + 索引，按会话直接计数即得「会话内新建条数」分布；
  ② g2 同话题冷却——话题锚只收机械可判的两类（issue/PR 引用、文件路径），重复时附
  `metadata.g2`（topic + gap_ms）即得「同话题重写间隔」分布；
  ③ dup 内容哈希——`memories.content_hash` 派生列（归一化 NFKC/小写/去标点/空白折叠后取
  sha256，存量回填 + 索引 + 五个写入口全重算），归档行与已遗忘行一并纳入去重候选集，
  命中区分活区 / 归档 / 遗忘三个出口分字段落盘——「出口止体积、不止重复」的另一半由
  去重候选集兜住。
  口径收口：只在新行上取测量点（并入已有行不算）；pinned 类型不进预算也不进基准，仍照记
  一行（穿透频率可观测）；无会话身份的写入（dream / summarize / import / organize）不进
  预算；`llmAudit.enabled=false` 时一行都不写。不装阈值、不加拦截分支，N 与 X 等真实分布
  再定（2026-09-23/24 拍板）。
- **MCP server 拆出独立包 `mneme-memory`（讨论 #300 双包方案第一批，PR #302）**：根目录
  新增 `mcp/` 包目录（bin 名 `mneme-mcp`），零依赖单文件从 `dsh-mneme/bin/` 迁出——工具面、
  渲染与 standalone API 数据面完全不变，插件包内旧 bin `dsh-mneme-mcp` 原样保留（向后
  兼容，已部署挂载零迁移）。新增 env 别名 `MNEME_URL` / `MNEME_TOKEN`（与 `DSH_MNEME_*`
  同级、后者优先）；跨包平价回归测试锁新包工具定义与 `src/tools.js` 逐字一致。
  `mneme-memory@0.1.1` 已上 npm 并带 `mcpName` 字段（官方 MCP Registry 发布准备，PR #304）。
- **MCP 生态收录配套（PR #306 / #308）**：`mcp/server.json` description 压到官方 Registry
  校验的 100 字符上限内；新增 Dockerfile 与 `glama.json`（Glama 目录的 running-server
  检查用，`slow-stack/mneme` 已通过 Glama 提交与徽章检查）。
- **recall_runs 审计回执附带 per-source 检索信号（PR #299）**：`searchMemories` 的 recall
  回执里每个 candidate 附 `signals`——keyword/vector/bm25/entity 四路的融合前原始分。
  纯加字段：无 schema 迁移、无新配置开关、不改任何排序行为。动机：自适应融合加权的收益
  已被消融实验锚定（AssoMem, arXiv 2510.10397），权重画像要靠这组逐路分数才能在真实
  工作负载上算。

## 🧹 清理

- **README 版本历史瘦身**（PR #301）：包 README 移除「最近版本亮点」逐版本大表与逐小版本
  路线图表（~140 行），压缩为指向 CHANGELOG 与 GitHub Releases 的短节 + 一行进化链——
  版本说明以 Release 为唯一事实来源，日后发版不再需要同步改 README。新增「用在其他 AI
  工具里（MCP）」速查节（根 README 双语）：六客户端最小挂载配置表。移除过时文档：
  `docs/devlog/`（6 篇 v0.1.x 开发日志）、`docs/MIGRATION.md`（迁移幂等自动执行）、根目录
  `IDEA.md`（未跟踪草稿）。
- **仓库更名 slow-stack/dsh-mneme → slow-stack/mneme**（讨论 #300 拍板，PR #303）：旧链
  GitHub 自动 301，协作者零操作；源码内活引用（徽章图片源、package.json 元数据、运行时
  issue 链接等 30 处）同步清扫。npm scope `@modusensus/` 不随仓库改名而变。

## [0.8.6] - 2026-09-23

## 🆕 新增

- **Sleep Mode 与实体抽取接入 LLM 审计（issue #250，#286）**：三条从未记账的后台 LLM 链路补进
  `llm_audit_logs`——sleep 冲突裁决与模式挖掘（`dream/sleep.js` 有自己的一份 `streamText` 副本，
  此前漏接 `onUsage`，现按 #242 同口径读 `chunk.usage`）与**每次写入记忆都会触发**的实体抽取
  （适配器此前没有 `service`，根本无记账能力，补 `service`/`config` 入参）。新增 `operation_type`：
  `sleep_conflict` / `sleep_pattern` / `entity_extract`，`trigger_source` 记 `sleep` / `entityExtract`。
  不新增配置键——三条链路共用 `llmAudit.enabled` 一个闸门；审计写失败只 warn、绝不反噬功能本体；
  顺带修审计诚实性（流式成功但输出无 JSON 时记 `status='error'`，与 dream_runs 不再自相矛盾），
  README 审计节覆盖面改准（autoDream 实为三次调用）。测试 1277 → **1285**。

## 🐛 修复

- **autoDream / sleep 的节流与冷却时刻跨重启持久化（issue #89 连发根因）**：两个调度器的
  `lastRunAt` 只活在内存里，进程重启即归零——最小间隔 / 冷却闸对新实例放行，重启后立刻连发
  （#89 Sample A/C 实测：横跨重启边界的 8.7 / 23.1 分钟间隔连发）。修复走审计表：`dream_runs`
  本来就逐 run 落库（failed/degraded 也算 run），新增 `store.lastDreamRunAt(runType)` 读回最近
  一次开跑时刻，构造 dream 调度器（`run_type='auto'`）与 sleep 调度器（`run_type='sleep'`）时
  注入种子——零 schema 迁移、零新配置键。审计行 `created_at` 同时改为记录**开跑时刻**而非完成
  时刻（run 耗时不应计入下一轮间隔窗口）。回归测试 +5（审计读回与 run_type 过滤、dream/sleep
  重启闸、index.js 接线源码锁 ×2）。

- **本地嵌入对 BGE 系用错池化（静默偏差，不报错，#285）**：`LocalEmbedder.embed()` 对所有本地模型硬编码
  `pooling: "mean"`，但 BGE 系（含默认的 `Xenova/bge-small-zh-v1.5`）是按 **CLS** 训练的——模型自带的
  `1_Pooling/config.json` 明确写着 `pooling_mode_cls_token: true` / `pooling_mode_mean_tokens: false`，
  官方 README 亦为「select the last hidden state of the first token」+ L2 normalize。此前每次嵌入都用了
  非训练口径的池化，向量系统性偏移、检索排序受损，且因为不抛错而完全不可观测。
  新增 `localEmbedPooling`（`auto` 默认 = 按模型族判定，BGE → `cls`，其余 → `mean` 保持既有行为；
  也可显式钉 `cls` / `mean`）。池化同时进 `modelHash`：默认 `mean` 保持历史指纹形状（未受影响的索引
  无需重建），`cls` 独立成指纹 ⇒ 既有 mean 空间的索引会被索引一致性闸门判失配并自动重建。
  测试 1275 → **1277**。

## [0.8.5] - 2026-09-21

## 🆕 新增

- **工具暴露开关：`disableMemorySearch` / `disableMemoryArchive` + 工具描述的调用纪律（默认关＝行为不变）**：跨会话记忆已由注入每轮带上，`memory_search` 只在「注入块里没有、需要深挖」时才值得一次串行往返（生成参数 → 执行 → 回填 → 再生成），`memory_archive` 是整理动作、正常会话很少需要——轻量/慢模型对「何时该调」判断弱，容易顺手每轮调一遍。两个开关把对应工具直接从注册表摘掉（模型看不到就不会调，比在描述里劝更可靠），走 feature_flags 白名单、面板可启停＝线上回滚开关；默认关即工具全暴露，隐藏仅对全新会话生效（live patch reload 下宿主不会反注册已注册的工具）。同批收紧两份常驻文案：`memory_search` 描述点明「相关记忆每轮已注入，只在注入块没有所需内容时才搜」，`memory_archive` 描述补「只在用户要求或条目确已过时时归档，不要中途主动整理」。
- **agent 主动整理接口（issue #231）：dryRun 比对报告 → 判断 → apply，全程留审计**：内聚块 `src/organize.js`，service 层只做依赖注入 + barrel 出口（`service.organize`，一个入口带 mode 参数——`{ mode: "dryRun" | "apply" }`）。按维护者口径只做功能本体：**不进工具列表、不加独立 opt-in 开关**，#249 到位时只差「注册工具 + 注入指引」一步。① `dryRun({ candidates, agent_scope?, workspace_scope?, sensitivity? })`：逐条与库内**同类型同 scope** 的行比对（精确层 = 标题归一后相等；向量层 = `MIN_SIM 0.92`，与 document 的 C2 档和 `findSessionDuplicate` 的 vector 档同源，不在第三个地方发明阈值），产出 `verdict: exact | near | new` 与命中行（含相似度），**不写记忆表**、只落一行 `dream_runs`（`run_type='organize'`）；行扫描与向量读取按 type 缓存，候选硬上限 50 条（整理不是批量导入）。② `apply({ run_id, decisions })`：`save`（走 `saveWithDedupe`，复用常规写路径的镜像/通知/重嵌入语，不另起一套 epilogue）/ `discard`（只进回执）/ `archive`（**筛除 = 归档，绝不物理删除**），整批一个事务；apply 回执行经 `outcome.dry_run_id` 指回它所依据的那份报告，审计可还原「报告 → 判断 → 落地」三步，receipt 走 `buildReceipt`——与 dream 同一格式，`parseReceipt` 可解。三条硬规则都是「宁可什么都不做」形态：dryRun 不写库；apply 必须引用一次真实 dryRun（没有比对过的候选一律不落库，堵死「跳过报告直接写」的绕过路径）；筛除只归档。宽容形态同仓库红线 4：单条非法候选/决策跳过 + 应用合法子集 + run 记 `degraded`（逐条明细进 `skipped` 列），基础设施级错误记 `failed` 并原样上抛——绝不虚报 ok。`document` 候选在 dryRun 即被拦（唯一铸造口是 `registerDocument`，#230）。`dream_runs.run_type` 的注释补第三档 `organize`（列本身无需迁移）。测试 1220 → **1228**。
- **注入形态（issue #249 第一批）：能力说明 + 约束/偏好分池逐字保真**：两个 opt-in 键，默认关/零，默认档下注入块与既有行为逐字节一致。① `injectGuidanceEnabled`（默认关）——把「怎么用记忆」的判断指引落到两个零注入成本的位置：`memory_search` / `memory_save` 的工具描述尾部各追加一句判断指引（工具描述常驻、不进每轮上下文），以及一段 order 150 的系统提示段（常量文本、`[dsh-mneme memory]` 前缀——常驻段内容必须同会话内稳定，否则每轮变化会作废其后的前缀缓存；宿主不提供 section seam 时静默跳过，能力说明仍落在工具描述上，不算失败）。指引只加在「何时不该用」真有歧义处：`memory_list` / `memory_get` / `memory_update` 的触发是机械的，`memory_register_document`（#230 已内建 `Use for … lookups`）与 `memory_runtime`（已自带 provision 成本告诫）不重复；跨工具的克制判断进总则段——第 5 条点明可逆替代品（`memory_archive` 隐藏、`memory_forget` 只停注入，两者均可恢复）与**不可逆**的 `memory_delete`，这是全 guide 里唯一有数据损失后果的一句（回归测试锁它在场）。指引写**英文单一正本**（新内聚块 `src/guide.js`）：注入指引的三条参照实现（ACP 的 `ACP_SYSTEM_PROMPT` + `HOW_TO_COMPRESS_RULES`、mnemon 的 `ROUTING_GUIDANCE`、宿主压缩摘要规则）全为英文，仓库既有先例也是工具描述硬编码英文，而 `memory.language` 管的是「生成出来的记忆内容与块内标题」，与本模块是两件事——故不并入 `STR`、不做 zh/en 双写（双写只会让两份文本日后漂移）。② `pinnedInjectBudget`（0–5，默认 0 = 关闭）——约束/偏好类进独立 pin 池：不进相关性竞争（取满预算后前置到块内排序之前）、不参与跨轮轮换（也不进轮换历史——每轮固定出现的 pin 若记进去只会占满轮换窗口、挤掉情景候选的新鲜度）、逐字保真（不受 `injectContentMaxChars` 的常规截断，只受 2000 字硬顶：逐字不等于无界，一条超长约束若无上限会每轮把常驻段吃满，超顶照旧带截断提示）。独立预算的意义是 pin 不占 `maxInjectedItems` 名额、也不会把当前任务需要的情景候选挤出去；超预算条数在块内如实标注「另有 N 条未展示」，绝不静默。选路统计经可选出参 `pinnedStats` 透出，`injectCandidates` 的「返回数组」契约不变。待维护者拍板（PR 内说明，本批次不自行决定）：`constraint` 同属 `CODING_MEMORY_TYPES`，非编码任务里已被 `codingGate` 滤掉、pin 池同样拿不到它。测试 1220 → **1228**。
- **注入预览（issue #179）**：面板状态页新增「注入预览」卡——展示最近一帧 prompt 组装实际注入了什么：条目构成（类型/标题/重要性/字符数）、hot memory 与总体积、生效参数（maxItems / threshold / 自适应条数 / scope / 轮换抑制）。实现走旁路快照：`src/inject.js` 在真实渲染路径上缓存同一份候选与最终文本（`getInjectionSnapshot()`，不二次检索、零额外开销），`GET /api/dsh-mneme/inject-preview` 只读透传，无快照（autoInject 关闭 / 新会话 / 旧宿主）整卡退化为「暂无预览」不猜；注入器卸载即清空快照，不跨生命周期存留。与 #182 的「极简模式注入关闭」提示卡同区呈现，状态页至此覆盖注入可观测性两端：为什么没注入（minimal 压制）+ 注入了什么（本卡）。另含 #178 无障碍批次一（面板 aria-live 播报网络 / 状态卡语义标题 / 弹层焦点圈 / 冲突按钮可区分标签 / ego 图摘要，对比度审计待宿主主题联调）。

- **document 型记忆——agent 产长文档入库为指针行（issue #230）**：写入权分离——全文归 agent（管线零读零写零改），库里只存摘要 + doc_path + evidence 三样；新工具 `memory_register_document({path,title,summary,tags,importance,evidence})` 作唯一铸造口（内聚块 `src/document.js`，service barrel 出口）：注册校验（~ 展开后绝对路径、存在 + 非空常规文件、evidence 与库求交——合法子集落库 + `evidence_degraded` 系统标记、全捏造整单拒绝）；C2 vector 档比对（minSim 0.92 复用 #127 档语义；同 doc_path/同标题 = 出新版显式 supersede——旧行归档 + `[superseded by <id>]` 指针注记 + content_history 存旧摘要，旧文件不删；仅向量近重复而路径标题都不同 = 拒绝并指路，不越 C1 矛盾检测替 agent 裁决）；store 新增 doc_path 列（幂等迁移），toApiList 条件透出 doc_path（普通行 DTO 逐字节同形），memory_get 渲染亮出文件路径；`documentMemoryEnabled`（默认关，白名单 + lightMode 强制关，面板「记忆增强」组第三处落位）+ `documentInjectBudget`（1–5 默认 2）；注入档位合并拍板（#164 评审线，#230 内一次落地）：叙述条（source=narrative）从纯按需解禁进注入落次优先档（受 dreamNarrativeEnabled 约束，语义/检索路径不变），document 摘要行同档 + 独立预算封顶（超预算跳过由后续候选补位），dream/sleep 五个候选池排除 document（互不代管），heat 免疫（λ=0，指针行不衰减）；写入权分离守卫双保险（saveWithDedupe / updateMemory 拒绝铸造或改入 document，standalone API 数据面给 400 `document-requires-register`），MCP 六件套 memory_list 枚举平价同步 +document（注册工具不进 MCP，接口面归 #231）。
- **总览（dream_summarize）独立路由与输入硬上限（issue #258）**：`dreamSummaryProvider` / `dreamSummaryModel`（默认空 = 沿用巩固路由，行为逐字节不变）——consolidate 有 `dreamMaxSnapshotSize` 窗口而总览输入为全库无界，两者 ctx 需求差数倍却强制共用 dream 路由：`dreamProvider` 指向小 ctx 模型时总览当场 `CONTEXT_WINDOW_EXCEEDED`（实测 120,969 > 32,768 tokens），指向大 ctx 模型则 consolidate 的卸载收益归零；`dreamSummaryMaxInputs`（默认 0 = 不设上限，0–100000 可调）>0 时按 `updated_at` 倒序保留最新 N 条（与 consolidate 窗口同一排序口径），总览口径脚注的条数随实际输入变化。三键 schema 与 settings 白名单成对落位，面板可调。

- **注入命中留痕与注入命中率（issue #217 增量，2026-09-19 口径确认）**：注入终选集落一行 `mode='inject'` 审计（candidates 存实际注入条目，跟随 `recallRecordDefault` 不设新配置键；`heatEnabled=false` 时照写——留痕与消费解耦）；recall-stats 新增注入口径（轮数 / 注入条数 / 槽位填充率 `slotFillRate`，注入候选计入 Top-N 与僵尸零曝光判定）；面板「记忆复用」卡追加注入段（窗口内无注入行时省略）。

- **蒸馏的成本感知级联与有界检查点（issue #239，第一批）**：两个 opt-in 旋钮，默认 `0` = 行为逐字节不变。① `summarizeMinWindowChars`——**蒸馏前的零 LLM 预判**：窗口内可蒸馏文本不足阈值时直接跳过 LLM 调用（纯规则判定、无模型参与；被挡下的窗口照常消费游标，否则每个 `turn/end` 都会重评同一段短文本），skip 原因写进 `llm_audit_logs`（`status='skipped'` / `error_message='window-too-small'`）——此前只有最小间隔一档留痕，「这一轮为什么没蒸馏」基本不可观测；② `summarizeMaxRunsPerSession`——每会话最多发起多少次蒸馏，只统计**真正发起过** LLM 调用的 run（被预判挡下的窗口不占额度），aborted 调用按既有口径回滚，游标刻意不消费（预算恢复或重启后仍能蒸馏到该窗口）。两键在 `config.js` schema 与 `settings.js` 整数白名单成对落位，面板可调；第 4 项（错峰队列）与第 5 项（注入侧不确定性召回）留后续批次。

- **注入条数的查询自适应（issue #239 第 5 项）**：`injectUncertaintyAdaptive`（默认关）。开启后：确定性强的话题把注入条数收缩到一半（下限 1），模糊话题（回指/时间线索，或极短查询）维持 `maxInjectedItems` 上限——**只做单向收缩**，绝不越过用户配置的上限。依据是不确定性驱动的读路径（模糊多召回、确定少召回），但「注入相关却带偏生成」的内容可能比不注入更糟（两处独立出处），所以宁可少注入也不新增这个风险面。判据只看查询本身、零额外检索（先探针检索等于白付一次 `fuseRecall`）；拿不到查询时维持现状不猜。纯函数 `needsBroadRecall` / `adaptiveInjectBudget` 落在 `src/search/adaptive.js`（与既有的查询自适应向量阈值同源），可单测。

- **蒸馏错峰队列（issue #239 第 4 项）**：`summarizePeakHours`（本地时间时段串，逗号分隔、支持跨零点，**可带星期前缀** `mon-fri` / `1-5` / `sat,sun`，省略 = 每天；如按高峰计费的供应商可写 `mon-fri 08:00-12:00,14:00-18:00`）+ `summarizePeakMaxDeferMinutes`（顺延上限，默认 120 分钟）。命中高峰时不调模型——只登记一行 `status='skipped'` / `error_message='peak-hours'` 审计并择时补跑；**游标刻意不消费**，窗口在高峰期间继续累积，非高峰一次蒸馏（批量比逐轮碎蒸更省）。被上限截断后到点仍处高峰则由 `bypassPeak` 照跑，长高峰不会把蒸馏饿死。跨零点段按「开窗那天」认星期（`mon-fri 23:00-06:00` 的周六凌晨仍算高峰）；任一写法非法则整串按「未配置」处理——排程是省钱手段，绝不该因为写错格式把蒸馏停掉。时钟与定时器可注入（房型同 `dream/sleep.js`），补跑定时器 `unref` 且 `dispose` 时清理。429 自适应退避沿用既有 `distillRateLimit*` 路径，本批次不重复造。

## 🐛 修复

- **旧版 service 缺游标 API 时降级为内存游标，不再打断每轮蒸馏（#274 回归修复）**：第三方宿主用旧版 service 构造时没有 `setDistillCursor`，此前直接抛错、一轮都蒸不了——改为记一条 warn 后降级为内存游标（#274 之前的行为）：本进程内不重复蒸馏，重启后的窗口重放由 `saveWithDedupe` 的 (type,title,scope) 三元组兜底；**方法存在但抛错仍向上传播**，那是「写失败须回滚」的恰一次语义，两条语义各带回归锁。
- **蒸馏游标持久化：重启不再重放历史窗口（issue #229）**：新增 `distill_cursors` 表（幂等迁移，按 `session.id` 记最近成功消费的事件序），游标只向前推进——较小 seq 不覆盖已存进度；记忆写入与游标推进同一事务，LLM 失败 / 解析失败 / 中止 / 记忆写入失败 / 游标写入失败任一处出错都保留窗口、回滚并如实记失败审计（此前游标只在内存里，进程重启后历史窗口被重复蒸馏）。
- **能力说明第 5 条写全 `memory_forget` 的副作用面，`memory_save` 尾句收短（#249 文案精确性）**：原文只写「`memory_forget` 只停注入」，比工具实况窄——它实际让条目从注入、检索结果与列表三处消失，写窄会让模型低估其影响面；改为与 `memory_archive`（从列表 / 检索 / 注入 / 巩固四处隐藏）同口径，回归测试锁完整短语在场。
- **运行时完整性判据从未生效：状态词对不上，而且结论根本没读（issue #268）**：`verifyPayload` 只认 `integrity.status === "sha512-matched"`，而下载通道在 `mneme-runtime.json` 里记的是 `{status: "verified", checked, detail}`（`src/runtime/download.js`，自 #133 起）——这份结论一喂进来就恒判 `ok:false`，接线即系统性判失败；更根本的是两个生产调用方（`memory_runtime` 的 verify 分支、`scripts/mneme-runtime.mjs` 的 `runVerify`）都只传 `cacheDir`，**这一层在生产路径上从未运行过**：清单里明写的 mismatch 也被静默放过（红测试证实）。附带第二处形状违约：`loader.js` 把清单里的**对象**直接填进 `describeLocalRuntime` 里声明为 `string|null` 的 `integrity` 字段，经免鉴权的 `/api/dsh-mneme/semantic` 外发，CLI `status` 还会把它打印成 `[object Object]`。修法收成一处：新增 `layout.js` 的 `recordedIntegrity()` 归一清单字段的两种形态（对象 / 缺失），判据与投影都只调它——`verifyPayload` 在调用方未显式传结论时读 `describePayload` 已解析的清单，判据同时认 `verified` 与 `sha512-matched`，并把显式 `unverified` 与「没传」同判（原先一个 `ok:true`、一个 `ok:false`）；不一致的结论（含清单里记下的 mismatch）照样判失败。

- **睡眠冲突/模式阶段的输出预算可配（issue #257）**：`src/dream/sleep.js` 冲突消解与模式发现两处 `maxTokens: 2048` 硬编码提为 `sleepMaxTokens`（默认 8192，schema + 整数白名单成对落位，面板可调）。实测依据（报告者 llama.cpp 环境）：默认档 24 对裁决需 2097 token，恰好压在 2048 边界（53 次运行 48 败 5 胜的「间歇性失败」指纹）；`sleepActionSet: full` 六分支实测需 6967（3.4 倍越界）——该档位自 #126 引入起从未跑通过。流式计费按实际用量，调大不增加成本。

- **审计记账改读 `chunk.usage`，token 不再恒为 0（issue #242）**：dsh-llm 的 StreamChunk 契约把用量嵌在 `{type:"usage", usage:TokenUsage}`（TokenUsage = inputTokens / outputTokens / …），chunk 顶层没有 token 字段——dream / summarize 的审计读取把整个 chunk 当用量对象，input/output 恒为 undefined，审计行落 0（实测 7 天 49 次 success 调用 token 全 0，面板「LLM 消耗」长期显示 0）。改读 `chunk.usage ?? chunk`，`?? chunk` 兜底兼容用量平铺在顶层的替身（嵌套 + 平铺双形状回归测试）。

## 🧪 工程

- **CI 与徽章口径收敛**：tests 徽章改为本地手工对齐（`npm run badge:sync` 自跑全量取套件总数），ci.yml / release.yml 里的 badge job 全部撤除——github-actions[bot] 推不进受保护的 main（GH006），徽章不再由 CI 自动刷；新增安全扫描三件套（gitleaks 全历史密钥扫描 + PR 依赖审查 + OSV 提醒级兜底，warn-first 起步）；仓库 slug 由 modusensus 迁移至 slow-stack（npm scope 与包名不变）。
- **依赖告警清零（GitHub code-scanning 四条 open）**：`@huggingface/transformers` 4.2.0 → **4.3.0**（其 sharp 依赖声明升至 `^0.35.4`，消掉 sharp 的两条 high——path 处理与 DoS），`package.json` overrides 的 `adm-zip` 0.6.0 → **0.6.1**（消掉 adm-zip 的 high + medium 各一条；两者均处 devDependency 链——本地嵌入运行时构建面，npm 用户装不到）。连带项：runtime-manifest 闭包在 sharp 0.35 下新走到无 `os` 约束的 `@img/sharp-wasm32` 及 freebsd/webcontainers 两个 WASM 回退包（Node 构建从不 import），按 onnxruntime-web 先例加入 `scripts/build-runtime-manifest.mjs` 的 EXCLUDED 并重生成清单；`test/runtime-manifest.test.js` 的 payloadId 断言由硬编码版本号改为取生成器输出本身（锁格式不锁版本，升级不再碎）。`npm audit`（含 dev 与 --omit=dev 双口径）0 vulnerabilities；全量测试 1243/1242 pass/0 fail/1 skip。

- **全工具矩阵的「DTO 键集 ⊆ output schema」系统性断言（issue #195）**：#184（memory_get 内联 schema 漏声明 v0.8.1 的 scope 来源三键 → 任何被标注过的行都过不了 in-process 校验）此前只有单点回归护住 `memory_get` 一个工具，换一个工具、换一个键，同类事故可以原样重演。新增 `test/tools-dto-schema-matrix.test.js`，四层断言各管一段：① 9 个工具每个可安全触达分支的**真实 execute 返回值**过生产同款校验器 `validateJsonSchemaValue`（不写手抄期望值）；② DTO 唯一产地 `toApiList` 在全形态（极简 / 敏感度 / 事件时间 / 单维与全量 scope 标注）下的输出 ⊆ `MEMORY_ITEM_SCHEMA`，并**反向**要求声明里的每个键都被至少一种形态真实产出（死声明会在下次增键时暴露）；③ 全部工具 schema 的结构不变量（闭合、required ⊆ properties、每项带 type——否则前两层会因校验器形同虚设而静默失效）；④ 负例锁：注入未声明键**必须**报错。护栏自证：两次变异测试（删共享 schema 一个键 / 给 memory_get 塞手抄小副本）分别让 2 条与 3 条断言转红。`memory_runtime` 的 provision（联网下载）与 verify 命中载荷（真实加载模型）不在单测内驱动，由 ③ 兜底声明合规。

- **supersede 旧值回归集（anti-update 探针，E6/#280 链）**：`scripts/benchmark-recall.js` 的 TEST_CASES 支持可选 `forbidden` 字段——forbidden id 出现在 top-K 即记 `forbiddenHit`，legacy/fused 与三融合配方全配置判定，CLI 报告加 LEAK 标记；seed 复刻 applySupersede 的落库状态（loser `archived=1` + 正文 superseded-by 注记，无专属取代列）。新增 `test/recall-anti-update.test.js` 6 例，把三件事钉成回归锁：四路默认检索对归档行是**排除**不是降权（谁把排除改成降权立刻红）、取代是归档不是删除（行还在、未遗忘、注记在）、`includeArchived` 显式口子仍在（排除发生在检索层而非行消失）。依据 StatemenBench anti-update probes。测试 1198 → **1204**。

## 🏗️ 工程

- 致谢：heptaspirit（#247 注入命中留痕 + #267 agent 主动整理接口 + #277 能力说明文案精确性）、davidekingsss（#248 审计记账修复 + #253 审计边界测试）。

## [0.8.4] - 2026-09-19

## 🆕 新增

- **面板标注「极简模式下注入按宿主设计关闭」（issue #182）**：`GET /api/dsh-mneme/inject-status`（只读）返回 `{autoInject, agentPreset, suppressed}`——preset 探测走 `session/event` 钩子记最近会话头（注入回调在 minimal 下被宿主整体压制，#175 定论，不能作检测源；读法与 scope.js 同源），`suppressed` 需同时满足 autoInject 生效值开启 + 观测到 `agentPreset === "minimal"`；面板状态页在 suppressed 时渲染提示卡（含解法：标准模式 / `agent-presets.default: standard` / AGENTS.md 过渡），standard 会话与 preset 未知的宿主零渲染零打扰。不新增配置键。

- **记忆复用统计端点与面板卡（issue #217）**：`GET /api/dsh-mneme/recall-stats?window=30`（整数天数，1-365 钳制，缺省 30）只读聚合——Top-N 召回（按窗口内 recall_runs 候选计数，join memories 补 type/source，已删记忆 type=null）、僵尸记忆率（活跃且窗口内零曝光，豁免期 7 天单独报数）、覆盖度标注（earliestRunAt / 扫描超上限 truncated）；纯读聚合独立成模块 `src/recall-stats.js`（service.js 过 2000 行参考线，barrel 出口调用方零改动）；面板状态页新增「记忆复用」卡（自门控，窗口内无回执整卡不渲染）。注入命中率与「入池未中」零召回语义（B）待注入留痕口径拍板后接入。
- **heat 广义指数衰减 + 注入排序热度乘数（issue #218）**：衰减式由幂律 `H=1/(1+λΔt)^α` 换为广义指数 `H=exp(-λ·Δt^β)`（FadeMem v2 Eq4，维护者拍板选型；幂律在 Wixted & Ebbesen 1991 / Rubin & Wenzel 1996 / FSRS 有支持但不在 #164 论文集内，留待真实负载回放两族 A/B）；`heatGlobalAlpha` → `heatGlobalBeta`（0.5–2，默认 1.0，默认关期间零迁移成本），λ=0 免疫位语义不变；`heatEnabled` 补进面板「记忆增强」组（feature flags 白名单第三处落位，面板可启停=回滚开关）；开启后注入排序规则路在优先级层内乘 heat——同级内乘数，priority 分层与 `order=chrono` 分页序不动，关闭时排序逐字节一致；touch 回温 / sleep 热联合判定 / 前端热度投影沿用存量路径。
- **stdio MCP server——记忆六件套进入任意 MCP 客户端（issue #181，PR #214）**：`bin/dsh-mneme-mcp.mjs` 零依赖 stdio MCP server（JSON-RPC 2.0 换行帧，不引 SDK，Node ≥ 20 全局 fetch）；工具面 memory_save / memory_search / memory_list / memory_get / memory_update / memory_delete 六件套与 `src/tools.js` 逐字对齐、平价回归测试锁漂移；配置沿用 CLI 约定（`DSH_MNEME_URL` / `DSH_MNEME_TOKEN` > `~/.dsh-mneme/cli.json` > 默认 8790）；配套 api-standalone 补齐六件套数据面（PUT /memories/:id 字段补丁、POST /memories 透传 sensitivity/occurred_at/显式 scope、GET /memories 与 /search 补 include_archived 与 occurred_from/to）。
- **图召回轴——实体挂联记忆并入检索融合池（issue #219，PR #222）**：`entityRecallEnabled`（默认 false，feature_flags 白名单可启停，lightMode 强制关）开启后检索融合池三源扩四源——store 新增 `findEntitiesMentionedIn` / `getLinkedMemoryIds` 反查原语 + `idx_relations_memory` 索引，fuseRecall 的 blend / rrf / minmax 全配方参与；实体轴与 BM25 同为确认/回填信号（we 并入 wb 后共用 0.3 回填权重），永不主导语义排序，失败降级空数组；keyword 模式契约不变（纯文本路径不吃实体轴）。
- **冷启动——从仓库文件反向构建初始记忆（issue #220，PR #223）**：`src/bootstrap.js` 确定性解析、零 LLM 必有产出——package.json scripts / README 概览 / CONTRIBUTING 规范 / CI 工作流清单 / 顶层目录树（跳过产物目录），git 仓库追加近期提交主题（execFile 5s 超时，非仓库静默跳过）；幂等骑 saveWithDedupe 的 (type,title,scope) 去重 + `_overwrite` 原地刷新，重跑零重复行，产物 source='bootstrap'；standalone API 新增 POST /bootstrap（Bearer 门内，dir 显式必填）。
- **注入截断上限可配 + 截断不再静默（#164①，PR #225）**：`injectContentMaxChars`（默认 300=既有行为，60–4000 可调）+ 面板整数档；截断尾部带提示——上限/原长/全文 `memory_get` 指引（BUDGET_EXCEEDED 原则，agent 永远拿得到取全文的路径），双语；块预算 `Math.max(1500, 上限+600)` 随上限放大，调大单条上限不被旧 1500 闸卡死；`_full_content` 压缩注入路径保持逐字不加提示，短正文零变化。
- **dream 总览升级常驻状态条——状态叙述 + 快照口径脚注（#164 对齐，PR #227）**：dreamSummary prompt 由泛化总览改为「当前状态」叙述（在做什么/最近变化/明显走向，只陈述有据事实），作为唯一常驻注入的 summary tier 0；内容尾部带快照口径脚注（整理后条数 + run 片段 + 日期），常驻答案的生成口径永远可查；`_overwrite` supersede 语义与标题不变（dedupe 键稳定，跨版本平滑）。
- **叙述条——按主题合成叙述 + evidence 证据链（#164 对齐，PR #228）**：`dreamNarrativeEnabled`（默认 false，白名单 + lightMode 强制关）+ `dreamNarrativeMinCluster`（2–20，默认 3）；`src/dream/narratives.js` 纯函数 clusterByTag（共享 tag 主题簇，≥K 门槛、降序、cap 3/轮）+ intersectEvidence（模型 evidence 与簇成员求交，捏造 id 剔除、交空回落全簇）；dream 新增 generateNarratives 阶段单次 LLM 调用按簇合成叙述（source=narrative、`_overwrite` 原地刷新、标题=叙述：<tag> 确定性键跨 run 稳定），失败降级零条不反噬主流程；store 新增 memories.evidence JSON 列（幂等迁移）；注入候选排除 source=narrative（按需检索，常驻位只留 dream 总览）。
- **路由旧值显式标记 + 行级提示与测试说明（issue #191，PR #213）**：巩固/睡眠/实体抽取的级联下拉刻意保留不在列表里的旧值（不静默丢配置），但此前与正常选项无差别展示——切 Provider 后残留的旧 model id 照常保存，分不清「改错了」还是「还没生效」。旧值收起即带「（不在可用列表）」标记，路由行给 ⚠ 提示（改选，或点「测试连通性」当场验证；改动保存后重启 DSH 生效）；标记只在适配器列表非空时判定（防误报），旧值保留保持无条件（列表为空不静默丢已存值）；「测试连通性」接上 modelTestHint 作说明行，与结果行同槽位二选一。不新增配置键。

## 🐛 修复

- **连通性测试透传 reasoningEffort（issue #215，PR #216）**：面板「测试连通性」三条路由各传各的档位键（dreamReasoningEffort / sleepReasoningEffort / entityExtractionReasoning），'none'/未配置省略字段，与后端 src/api.js 同口径——此前测试按钮不发档位，sleep 无回退重试时档位被拒只能等真实 run 才暴露；服务端零改动。
- **按事件序增量蒸馏会话窗口（PR #226）**：summarize 由「整轮转录」改为按会话事件 seq 游标增量蒸馏——只读上次成功游标之后、当前 turn/end 之前的事件；解析失败 / 流失败 / 中止不推进游标，下次仍重试同一窗口；同批记忆写入收进 `service.transaction` 原子提交（第 N 条失败不残留前 N-1 条），最后一条写入 + 解析全成功才提交已消费 seq；`lastRunAt` 节流改到真正发起 LLM 调用时才占。
- **summarize 补齐工具结果与子会话交付蒸馏（PR #232）**：tool/result 与 tool/code-dispatch 改读新消息形状（`data.message.content` 的 tool-result 块与 `data.content`，isError 判定）——旧字段废弃后工具结果一度静默消失、pitfall 根因蒸馏断供；新增子会话交付蒸馏（agent-message / subagent-settled / agent/inbox/spliced 三类消息去重进入转录），agent 委派结果不再只进工具槽；空数组语义收紧——模型明确判断无内容（合法空数组）才消费窗口，非空但全部无效不推进 seq 游标。

## 🏗️ 工程

- **复杂度自查收尾——实体召回与冷启动 5 处瘦身（PR #224）**：对 #222/#223 diff 的过度设计自查落地——bootstrap SKIP 集合去掉 .v2c、readHead 删无人覆盖的 limit 参数；findEntitiesMentionedIn 去掉等于默认值的实参、fuseRecall 删唯一调用方恒传的 entity/we 默认值、we 并入 wb（实体轴与 BM25 共用 0.3 回填权重，等 #217 数据说话再议独立权重）。
- 测试 1160 项全绿（较 0.8.3 新增 81 项：MCP stdio 帧级 / 实体召回 / 冷启动 / 注入截断 / 增量蒸馏 / 叙述条 / 常驻状态条 / 复用统计 / heat 广义指数 / 极简模式注入状态）。
- 致谢：heptaspirit（#213 路由旧值标记 + #216 reasoningEffort 透传）、z2Ace0107（#226 增量蒸馏 + #232 工具结果与子会话蒸馏）。

## [0.8.3] - 2026-09-17

## 🆕 新增

- **注入位跨轮轮换 `injectRotationTurns`（issue #205，PR #206）**：同一会话里相邻轮次反复注入同一条记忆——注入窗口只看当前轮，转出去的条目下一轮又原样转回来。新旋钮 `injectRotationTurns`（默认 0 = 关，行为不变）：记住最近 N 轮已注入的条目避免原地重复，同查询的工具轮不推进、不转自己；状态按 sessionId 分桶（FIFO 上限 32），轮换集合随 `injectCandidates` 传递（Philia-FY 报告 + A/B 验证）。
- **轮换窗口随候选池扩容（PR #208，#205 补测）**：注入候选池在语义 / bm25 / merged / 规则四处各有 `maxItems` 级硬上限，`injectRotationTurns` 开大后轮换窗口被池子卡死——条目出不了箱。四处统一扩容 `poolSize = maxItems × (轮换窗口 + 1)`（下限 200），旋钮开多大、池子就够多大（报告者读码定位 + 数学闭合验证；旧测试恰好按 maxItems×2 构造，测不到这个盲区）。
- **模型文件下载断点续传与重试 `resilientModelDownload`（issue #194，PR #207）**：本地嵌入 / 重排模型的下载一次中断就从头再来，大文件 + 不稳网络下反复白费。env.fetch 弹性层：HTTP Range / If-Range 断点续传、416 / 偏移失配自动重置重下、单写者锁 + 降级直通（不支持 Range 的源照常工作）、空闲看门狗回收半死连接；默认开启，设置页有开关与白名单双语说明（heptaspirit 报告 + 实现）。

## 🏗️ 工程

- 测试 1079 项全绿（较 0.8.2 新增 18 项：跨轮轮换 / 候选池扩容 / 断点续传与重试路径）。
- 致谢：Philia-FY（#205 报告 + A/B 复测 + 池子盲区定位）、heptaspirit（#194 报告 + 实现）。

## [0.8.2] - 2026-09-16

## 🐛 修复

- **memory_get 输出 schema 与共享 DTO 同源（issue #184，PR #186）**：内联 schema 副本漏掉 v0.8.1 的 scope 来源三键，`additionalProperties: false` 下任何被标注过的行都过不了 in-process 校验；改回与 memory_search / memory_list 复用同一份 item schema 并导出防漂移护栏（lujfsd 报告 + 三段式取证）。
- **LLM 消息补 source 字段（issue #189，PR #190，社区 PR）**：dsh-llm 契约要求每条消息携带 `source`，mneme 手拼的 13 处消息缺该字段——遇到会读 `message.source.kind` 的第三方 provider 适配器时，请求在序列化阶段（0–8 ms、零网络请求）抛 TypeError，dream / summarize / sleep / 实体抽取四条管线全灭；内置 dsh-llm-deepseek 不读该字段所以长期潜伏。13 处全部补 `{ kind: "plugin", plugin: "dsh-mneme" }`，system 消息一并补齐（heptaspirit 报告 + 修复 + 严格桩回归测试 + A/B）。
- **sleep 计时器撞 CD 不再丢轮（issue #187，PR #192）**：idle 计时器到点时若 `sleepMinIntervalHours` 未满，整轮被静默丢弃且无人重排——「CD 到期」成了没有监听者的时刻，要等下一次写入才救回来。改为按「剩余 CD / 剩余静默」更晚者重排 + 构造即挂表（Philia-FY 报告，注入时钟最小复现）。
- **本地重排器单 logit 头恒 0.5（issue #188，PR #193）**：`sigmoid(l1 - l0)` 只对双 logit 头成立，`Xenova/bge-reranker-base` 这类单 logit 交叉编码器的全部分数被压成常量 0.5——不抛错、日志照常 ready，重排静默失效。按 `cols` 分支：单 logit 取 `sigmoid(logit)`（双 logit 逐字节等价不变）；恒分批 warn 一次的绊线；顺带把 `embedModelMirror` 死配置接成 transformers 下载镜像（嵌入 + 重排双侧）、重排层补 dtype 默认 q8（新配置 `rerankDtype` 可回 fp32）、README 配置表补行（AoooooE 报告 + 三条补充全部有实测数据）。
- **连通性探测改发 user 消息（PR #197）**：0.1.6-alpha.1 起 system-only 对话被官方 API 整单拒绝（适配器把 system 抽成顶层参数），面板「测试连通性」502。探测改为一条 user 消息（保留 source 标注），回归断言锁定 role 与 source。
- **首轮注入跑偏——BM25 同步兜底（issue #198，PR #199）**：注入渲染是同步的（宿主 systemPrompt 不支持异步 text），查询向量只能异步 prefetch 给下一轮——首轮必 miss，落到静态排序后被老的高重要性 preference 占满全部槽位，当前话题的 decision/project 进不来。首轮（无向量、无缓存召回）改用 BM25 词法召回领位（纯进程内、零等待），语义命中时行为不变；优先级链：向量 > 缓存召回 > BM25 > 静态排序（lqs50 报告，根因行号级准确）。

## 🛠️ autoDream 宽容路径（issue #104 三方向闭环）

- **coverage 不足降级为 degraded（PR #200，方向 1）**：`dreamMinExplicitCoverage`（默认 0.5）护栏把提示词自己要求的「挑重点」输出整单拒绝——提示词硬性规则明文「无问题的条目无需输出」，实测官方路由 + 强模型 81 轮 failed 全是 coverage（10%–49%）、另一位报告者把门槛降到 0.3 后覆盖率仍 13%–22% 全线不达标。合法子集照常应用 + 未提及条目隐式 keep，降级理由随 `outcome.degradations` 落库；防洗白核心保留——全部决策被跳过、合法子集为空时仍整单拒绝（零幸存护栏）；`dreamImplicitKeep: false` / `dreamMinExplicitCoverage: 0` 可恢复旧严格行为。
- **archive 类型护栏 + 批量上限（PR #201，方向 2）**：长保留类型（preference / pattern / rejected_solution / constraint / pitfall）的 archive 决策必须命中「重复/过时」类理由（中英词表，宁宽勿误拦），「价值判断」式大扫除单条跳过记 skipped（明细进 `dream_runs.skipped`，run 记 degraded）——conflict 裁决的败者归档不受影响；新配置 `dreamMaxArchivePerRun`（默认 8）与 update 上限同类的全局闸门；提示词中英同步加固。`allowCrossTypeMerge` 维持 false（288 条 skipped 明细里 94% 跨类型 merge = 护栏正确工作，跨类型意图的正确出口是 `sleepActionSet: full`）。方向 3（失败审计明细）此前已由 #137 + `dream_runs.skipped` 列闭环。

## 🚀 性能（issue #202 第一批，PR #203）

- **检索路径三处固定成本**：`updated_at` 索引入 schema（幂等迁移，ORDER BY 不再走临时 B 树）；`all()` 显式列清单排除 embedding 列（5k 行少搬 ~9.4 MB，toRow 本就不输出向量）；`searchVector` 重写为 id 列查询 + 解析缓存（FIFO 上限 4000）+ Top-N 主键回表，`getParsedEmbedding` 共享读路径（vector-index / 语义去重同源），失效点覆盖 setEmbedding / update / compareAndUpdate。5k 行 / 1000×512 维向量实测：`all()` 231.6 → **50.9 ms**，`searchVector` ~140 → **16.3 ms**（lengduan 报告 + 量化脚本；第二批 TEXT→BLOB 迁移另行跟进）。

## 🆕 新增

- **standalone API 补 profile / rules 只读路由（issue #180，PR #185，社区 PR）**：8790 独立 API 对齐 DSH 内工具的画像 / 规则读取（根路径 GET /profile → {profile}、GET /rules → {rules}，Bearer 同款），MCP server v1（#181）的前置（z2Ace0107 从认领到 PR 不足一小时）。

## 🏗️ 工程

- 测试 1061 项全绿（1060 pass + 1 环境 skip；较 0.8.1 新增 35 项：source 契约四管线 / CD 重排 / 单 logit 两路 / BM25 兜底 / coverage 降级 / archive 护栏 / 向量缓存与失效 / memory_get schema 护栏）。
- 致谢本轮社区贡献者与报告者：z2Ace0107（#185）、heptaspirit（#190 及 #104 数据）、Philia-FY（#187）、AoooooE（#188）、lqs50（#198）、lujfsd（#184）、lengduan（#202 报告与 #104/#135 数据）、483218131（#104 数据）。

## [0.8.1] - 2026-09-15

## 🆕 新增

- **归属显式声明与人工纠偏（issue #170 三步，PR #171/#172/#173）**：记忆归属从「自动标注一把抓」升级为三段式可控回路——① per-dim 来源列落库 + memory_save / update 新增 scope 参数 + 面板详情抽屉可编辑（显式声明的底座，#171）；② sleep 跨 scope 相似对不再自动裁决，停车进冲突队列人工判定，纠偏回路与 #166 队列打通（#172）；③ `strictScope` 硬过滤只认显式声明——自动载体标注降为纯软加权（保留可见），硬隔离与软降噪语义分离（#173，4.3 已确认的行为口径）。
- **版本自检（PR #176，#174 后续）**：独立插件自报新版本——`GET /api/dsh-mneme/version-check` 只读路由（运行版本 vs npm registry latest）+ 设置页偏差横幅（仅 outdated 渲染，up-to-date / ahead / 查询失败全部零渲染零打扰）；registry.npmjs.org https + 精确 host 白名单（构造性排除本机/内网地址）、TTL 1h 缓存、5s 超时、全失败静默返 null；文案带 pnpm 钉子警示（安装时指定过版本的常规升级不跨 minor/major，#174 报障者的实际成因）与市场 ~1 天收录延迟说明（zh/en）。

## 🏗️ 工程

- 测试 1026 项全绿（1026 pass + 1 环境 skip；较 0.8.0 新增 38 项：scope 显式声明 / 纠偏队列 / 版本比对与白名单拒绝矩阵）。

## [0.8.0] - 2026-09-13

## 🆕 新增

- **作用域隔离（issue #17 批次 A，PR #153/#155/#156/#157 + #163）**：记忆按 agent 与 workspace 双维标注（agent_scope / workspace_scope），检索加权（本会话命中 ×1.25、他 scope ×0.5 保留可见），opt-in `strictScope` 硬过滤贯通检索/注入/列表/单取四路（身份解析不到 fail-closed 只见未标注行）；`scopeEnabled` / `strictScope` 默认关、进面板设置页「作用域隔离」组；去重键扩展 +agent_scope +workspace_scope +sensitivity——跨作用域同标题不再物理合并；memory_save 新增 sensitivity / occurred_at 参数；面板新增「作用域」徽章与详情抽屉四行（scope 标注在 web 会话全空的修复含于 #163）。
- **occurred_at 时间维度（PR #155）**：memories 新增事件发生时间列（区别于入库时间 created_at），occurred_from / occurred_to 闭区间过滤贯通 memory_search / memory_list 与搜索融合池；未标注行回退 created_at，存量数据可比。
- **冲突集中处理（PR #166）**：conflictFreezeEnabled 冻结的矛盾对新增人工出口——GET /api/dsh-mneme/conflicts 队列接口 + POST /conflicts/resolve 人工确认（盖章审计 + dream 同款处置：保留方追加已否决注记、另一方归档，CAS + 事务 + 幂等同源）；状态页新增冲突队列视图（双方并排对比 + 保留 A/B / 仅标记已处理）。
- **自定义斜杠命令提交 Agent（PR #152，issue #151）**：斜杠命令的指令内容经 agent.followup 真正提交给模型执行，不再只是 UI 提示；声明 input.hint；无 followup 的宿主回退旧行为。

## 🐛 修复

- **注入边界花括号转义恢复 + hot memory 跳过 reasoning（PR #165，issue #162）**：v0.7.4 的 escapePromptVars 在 v0.7.11 重构中被整块误删（0.7.32 受影响）——恢复三处注入出口的转义；hot memory 的 textOf 跳过 reasoning part，模型思考里出现的 `{{.Server.Version}}` 类文本不再让会话永久卡死；恢复 `escapePromptVariables` 配置（默认 true）。
- **scope 标注 web 会话全空（PR #163）**：scope 解析器先读 requestHeader()（EpochHeader 请求级路由头）遮蔽了 session.header——改为 session.header 优先；v0.8.0 发版前 web 实测发现并修复。

## 🏗️ 工程

- **autoDream 溯源致谢（PR #158）**：README 增补理念来源与致谢章节（Claude Code Auto Dream / Sleep-time Compute 论文 arXiv:2504.13171 / cc-haha）。
- 988 项测试全绿（988 pass + 1 环境 skip；较 0.7.32 新增 72 项：作用域隔离全链路、冲突集中处理、注入转义回归等）。

## [0.7.32] - 2026-09-12

## 🆕 新增

- **记忆/提示语言选项（#124）**：新增 `memory.language`（zh/en）配置，prompt 提示词、注入与镜像语言可选，中文用户不必再依赖默认英文镜像。
- **自管本地推理运行时（#131：PR #132 + #133）**：transformers 改为可选 peerDependencies + 三档取件（收编 / 本地 .tgz / registry）——运行时依赖不再强制捆绑安装，宿主可按需选择自管或沿用插件内置。
- **summarize 节流、产出上限与同会话去重（#127，PR #143）**：新增最小触发间隔（节流）+ 每会话产出上限 + 同会话写入端去重，长会话不再反复蒸馏同一主题。
- **dream 候选集向量驱动 hybrid 档（#125，PR #147）**：巩固/睡眠的候选集召回新增 hybrid 档（关键词 + 向量语义混合），配置项与设置面板同步接入。
- **sleep 冲突动作集扩展（#126，PR #146 + #149）**：`sleepActionSet` 新增 `full` 档——supersede（取代：赢家正文干净、输家归档并附「已被取代」注记）/ differentiate（双留 + 差异注记）/ update / merge / conflict / keep 六分支；默认 `conflict`，**零行为变化**；被跳决策带 phase 名落库 `dream_runs.skipped`（审计可见）；PR #149 补档位白名单、supersede 预填、索引维护等 6 处 review 修复。
- **sleep 校验路径接入 skipInvalid 宽容策略**：sleep 冲突校验现遵循 `dreamSkipInvalid`（默认 true），从「一票否决」变宽容——与 autoDream/consolidation（#104 方向）对齐；需严格一票否决可设 `dreamSkipInvalid: false`。

## 🐛 修复

- **注入助手内容读取（#129，PR #136）**：assistant 正文改从 `data.message.content` 读取，适配宿主消息结构。
- **决策前缀唯一解析 + 失败路径校验明细落库（#135，PR #137）**：8 位 UUID 前缀与整串校验对齐；失败轮次校验明细不再静默丢弃。
- **effort 未配置自动最低档 + `dreamMaxTokens` 默认抬至 131072（#135，PR #138）**：默认档位不被模型支持时自动降最低档，思考模型不再因预算不足产生空体。
- **质量过滤 importance 豁免 + 系统信号标签不被 update 抹掉（#135，PR #139）**：低 importance 豁免与信号标签保留，避免合法记忆被质量门误伤。
- **semantic ready 区分「未配置」与「初始化中」+ 索引覆盖度降级告警（#135，PR #140）**：embedder 不可达不再与「未配置」混淆，覆盖度不足时降级并告警。
- **vector boot 回填不被模型指纹短路 + 只补活跃行（#128，PR #141）**：重启回填不再因指纹不匹配整体跳过，且只补活跃记忆行。
- **degraded 轮跳过明细落库 `dream_runs.skipped`（#104，PR #142）**：降级轮被跳的决策带原因落库，审计不再只记「run degraded」一个笼统状态。

## 🏗️ 工程

- **#127 fail-safe 边界补覆盖（#144）**：审计写入器抛错不打断蒸馏、aborted run 回滚间隔打点（下一次被接纳）、候选查询异常降级 undefined、去重不可用时仍落库不丢条目。
- **runtime 测试 import 归一 src/ + 覆盖补齐**：runtime 测试从 `lib/` 切到 `src/`（c8 排除 `lib/**`，原统计把 runtime 覆盖低估到 65%），并补 embedding 成功/降级路径、`reindexMissing`、`defaultEngine` 假 transformers 驱动等 9 项用例——`src/runtime` 65.7% → 96.0%，总覆盖回到 **92.7%**（embedding 100%、verify 97.9%、index 71.6%）。
- 916 测试全绿（新增 sleep 冲突动作集 15 项 + summarize fail-safe 4 项 + embedding/runtime 覆盖补齐 9 项）。

## [0.7.31] - 2026-09-11

## 🐛 修复

- **peerDependencies 宿主版本声明不匹配中间预发布版本（#121）**：原 `^0.1.0-rc.6` 按 node-semver 预发布元组规则不匹配 `0.1.5-rc.1` 等中间预发布版本（当前 dsh 用户安装会 ERESOLVE），也违反 awesome-dsh-plugin 的 peer-range 预发布分支规范。改为显式三段式预发布分支 `>=0.1.0-rc.6 <0.2.0 || >=0.1.5-rc.0 <0.3.0 || >=0.2.0-rc.0 <0.3.0`：覆盖当前全部已发布 0.1.x（含 `0.1.5-rc.1`），未来 0.2 预发布留显式分支不静默排除，0.3 以上待验证后另行放开。

## 🏗️ 工程

- 745 测试全绿（新 peer 范围实测匹配 dsh `0.1.5-rc.1`、`0.1.0-rc.6`、`0.2.0-rc.x`）。

## [0.7.30] - 2026-09-10

## 🐛 修复

- **状态页「向量索引」卡片改读 `/semantic`（issue #118）**：旧实现读带鉴权的 `/vector-config`——无存储 token 时 401，卡片显示「加载失败」；且其 `enabled` 只反映 OpenAI 兼容外部服务，ollama/local 模式恒显「未启用」。改读开放的 `/semantic`（覆盖全部 embedder 提供方 + 索引统计），新增「初始化中（embedder 不可达，正在重试）」与「已索引 N / M 条」回填进度两种显示；清理不再使用的 `vectorOn` i18n 死键。
- **legacy OpenAI 兼容 embedder 显示「Object · 0D」**：`createEmbedder` 返回对象字面量，`constructor.name` 为 "Object"，且进程首次嵌入成功前 `dimension` 为 undefined——卡片渲染成「Object · 0D」。embedder 显式携带 `name: "OpenAI"`，`/semantic` 的 `embedProvider` 优先读 `embedder.name`；客户端维度回退索引元数据 `index.dimension`。
- **「已索引 N / M 条」分子大于分母**：`store.embeddedCount()` 不过滤归档/遗忘记忆（如实测库 269 条含 246 条归档），而 `count()` 默认只数活跃记忆（36）。embeddedCount 补齐 `forgotten = 0 AND archived = 0`，与分母同口径。
- **embedder init 失败不再永久降级（issue #118）**：Ollama 等异步初始化 embedder 在启动时不可达（服务未就绪）原先一次性判死为关键词搜索、只能重启恢复。改为有界重试（共 5 次：初始 + 4×15s），期间搜索降级关键词，重试耗尽才降级并告警；插件卸载清理重试定时器。`OllamaEmbedder` 暴露 `ready` 生命周期位，`/semantic` 新增 `ready` 字段（无 embedder 为 null、初始化中 false、就绪 true；legacy 无 `ready` 属性视为就绪）。

## 🏗️ 工程

- 745 测试全绿（新增 `/semantic` ready 三态与显式显示名优先断言、embeddedCount 剔除归档/遗忘断言、`OllamaEmbedder.ready` 生命周期断言）。

## [0.7.29] - 2026-09-10

## 🐛 修复

- **实体抽取静默失败（#108/#109）**：实体抽取的 LLM 路由契约缺陷——`provider`/`model` 未显式配置时兜底读取默认路由选择有误，且 reasoning effort 被模型拒绝后无重试路径，导致抽取静默失败或结果为空。修复：`streamEntityText` 抽取为可测试导出的 `createEntityStreamAdapter` 工厂（显式 `provider`/`model` 优先，缺省兜底读 `agentDefaultModel.currentSelection`）；配置的 `reasoningEffort` 被模型拒绝时自动去掉重试一次（与 autoDream/sleep 同一降级策略）；新增实体抽取思考强度配置（`entityExtractionReasoning`）。

## ✨ 新增

- **面板实体抽取控件**：设置页新增实体抽取 `provider`/`model`/思考强度三个控件，与巩固/睡眠一致的级联下拉 + 连通性测试。
- **「帮助与反馈」卡片**：设置页底部新增反馈入口——GitHub issue 预填（自动附插件版本 + 平台）+ 邮件 `work@modusensus.space` + 浏览已知问题去重；配套新增 `GET /api/dsh-mneme/info`（返回插件版本，供反馈环境信息）。

## 🏗️ 工程

- 744 测试全绿（新增 effort 拒绝重试 / 显式路由优先 / info 版本一致性 / 反馈卡片源码断言 用例）。

## [0.7.28] - 2026-09-09

## 🐛 修复

- **连通性测试 `reply` 恒空（思考模型）**：`POST /api/dsh-mneme/test-model` 的最小调用 `maxTokens` 仅 16，思考模型（如 deepseek-v4-flash / glm-5.3-flash）的推理过程即可将其耗尽，正文一个字都吐不出来——`reply` 恒为空，「真的答了 ok 而非只报通」对思考模型不成立。提到 1024（按实际用量计费，手动按钮无放大成本）。
- **连通性测试按钮串扰**：测试结果状态为巩固/睡眠两组共享单份，点任一「测试连通性」按钮两组同时进入「测试中…」、互相禁用、结果行双份显示。拆为巩固/睡眠各持一份，互不影响。
- **睡眠路由显示「被重置」**：面板挂载时初始化草稿的键名单漏 `sleepProvider`/`sleepModel`——后端一直保存正常，但重挂载（切页签/退出重进）后下拉恒显「跟随默认路由」，看起来像设置丢失。补键后正常回填（历史已保存的值无需重填）。

## [0.7.27] - 2026-09-09

## 🐛 修复

- **v0.7.26 端点遗漏补齐（发版树缺端点分支）**：v0.7.26 的 CHANGELOG/Release 已宣告 `llm-providers` / `test-model` 两个设置面板端点，但承载它们的 `fix/dream-effort-trap` 分支未合入 main——发版树里面板「级联下拉 + 测试连通性」调用会 404。本版将该分支 rebase 到 main 后合入（PR #100），端点实际落地；与 main 已合内容重复的提交（docs 及 effort 陷阱修复等价补丁）rebase 时自动丢弃。

## [0.7.26] - 2026-09-09

## 🐛 修复

- **记忆巩固 `UNSUPPORTED_REASONING_EFFORT` 根治（defaultEffort 陷阱）**：harness 在调用方省略 effort 参数时注入 `reasoning.defaultEffort`（模型声明的最低档），若该默认档位本身不被模型支持（如火山 coding 适配器声明 `defaultEffort="low"` 而模型只收某固定档位），则任何重试策略都无效——换 effort 或去掉 effort 都会被同一个理由拒绝。修复：新增 `resolveDreamEffort`，在发流**前**经 `ctx.llm.resolveModelInfo()` 探测路由模型支持的 effort 档位，再发送受支持的档位——
  - 配置档位（`dreamReasoningEffort` / `sleepReasoningEffort`）被支持 → 原样发送；
  - 配置档位不被支持 → 自动换用模型声明的 `defaultEffort`（若也支持）或首个支持档位，并 `logger.warn` 留痕；
  - 模型声明无 reasoning 能力 → 省略 effort 字段（发送普通补全请求）；
  - `resolveModelInfo` 查询失败 → 按配置原样发送（fail-open，不因探测失败卡死巩固）。
  - 影响面：autoDream（`dream.js`）与 sleep（`dream/sleep.js`）两条路径共用该 helper。
- **设置面板巩固/睡眠模型字段选型提示**：`dreamProvider`/`dreamModel`/`dreamReasoningEffort`/`sleepProvider`/`sleepModel`/`sleepReasoningEffort` 6 字段补 `.description()`——引导选非思考模型（思考模型可能烧光 token 预算返回空体导致巩固失败），并说明 effort 不支持时会自动换档。

## ✨ 新增

- **巩固/睡眠模型连通性测试（Web 设置面板配套后端）**：
  - `GET /api/dsh-mneme/llm-providers`：宿主侧 LLM provider/model 发现（`ctx.llm.listProviders()`/`listModels()`，逐 provider best-effort），返回 `{ providers: [{ provider, models: [{ id, name }] }] }`，无 `ctx.llm` 时 501；**密钥仅存宿主侧，不经插件侧、不入本端点**。
  - `POST /api/dsh-mneme/test-model`：`{ provider?, model?, reasoningEffort? }` 连通性探测——最小流式调用（maxTokens 16）实测模型真实可通。**空 body = 按巩固路由解析**（`dreamProvider/dreamModel > agent 默认模型`，解析不出返回 400 `no-route`）；部分输入（有 provider 缺 model）400 `missing-provider-or-model`；成功 200 `{ ok:true, durationMs, modelId }`（+`reply` 预览），失败 502 `{ ok:false, error, durationMs, modelId }`；requireAuth 鉴权。

## 🏗️ 工程

- **测试清理**：`client.test.js` 移除 identity `.replace()`（CodeQL `js/identity-replacement` 告警 #1，测试死代码）。
- 732 测试全绿。

## [0.7.25] - 2026-09-09

## 🆕 新增

- **`memory_get` 工具（第 8 个模型工具）**：按 id 读取单条记忆完整正文，用于 memory_search / memory_list 命中后读取全文。
- **`memory_search` / `memory_list` 输出内容预览**：render 现在嵌入命中条目标题、ID/type/importance 元数据与正文预览（不再只输出「命中 N 条」计数）——宿主只透传 render 文本时，模型也能直接读到记忆内容。
- **记忆巩固模型选型引导**：config 注释与 README 增加巩固模型分类声明（非思考模型 / 思考模型差异与建议），设置面板换巩固模型有据可依。

## 🐛 修复

- **`memory_get` 执行崩溃：`userExecute is not a function`**：memory_get 的 execute 被误嵌套进 output 属性内（defineTool 拿不到 options.execute），模型调用必报错；此前测试只数工具名未执行该工具，714 全绿掩盖。已移回 defineTool 顶层 + 补回归测试。
- **工具重复注册（DSH live patch reload）**：热补丁重载同一 registry 时 `tool "memory_search" is already registered`——新增按 registry 的 WeakMap 工具名去重，重复跳过并告警。
- **Standalone API 端口冲突（EADDRINUSE）**：多 DSH profile / 实例共用默认端口时 API 永久不可用——新增 listenWithRetry（最多 20 次递增 + 最终落 OS 分配端口 0），实际绑定端口回传调用方。
- **client inject 声明与实际消费不一致**：声明 `["slots","locale","layout","connection"]`，实际只消费 slots/locale——对齐为 `["slots","locale"]`。
- **better-sidebar 集成加固**：peer 依赖 `*` → `^0.18.0`（仍可选）；registerTab 前 getTab 查重跳过重复 tab；注册失败告警并降级回原生侧边栏入口，不再直接报错。

## 🏗️ 工程

- 718 测试全绿（+4 回归测试：memory_get 执行 / 缺失 id、memory_search / memory_list render 内容嵌入）。

## [0.7.24] - 2026-09-09

## 🐛 修复

- **DSH Desktop 插件树加载崩溃（v0.7.23 回归）：`cannot get property "webServer" without inject`**：v0.7.23 把 webServer 从 inject 声明中去掉想支持 headless，但 cordis 4 的 ctx 是 Proxy——**直接访问未在 inject 声明的属性会抛错而非返回 undefined**，`if (ctx.webServer)` 守卫因此失效；且去掉 inject 后 cordis 不再等待宿主 webServer 服务就绪，Windows 桌面端重启即插件树加载失败。修复两处：
  - **恢复 webServer 到 inject 声明**：cordis 等宿主服务激活后再 apply，路由注册不落时序（回退到 v0.7.22 已知正确行为）。
  - **apply/register 守卫改 `ctx.reflect.get`**（cordis 免 inject 读取，未提供返回 undefined 不抛错）：即使未来把 webServer 移出 inject 支持 headless，apply 也安全跳过 API 注册而不崩。
  - **真实 cordis + dsh-host-webserver 插件本地实测**：API 路由真实注册（GET /api/dsh-mneme/list → 200 JSON）、未知路径 404 JSON、headless 无 webServer 时静默不激活。
- **回归测试（真实 cordis Context 两种宿主形态）**：有 webServer 时插件 boot 且注册 exact 路由 / 无 webServer 时不抛错——直接覆盖本次崩溃根因，防止再犯。

## 🏗️ 工程

- 714 测试全绿（+2 回归测试）。

## [0.7.23] - 2026-09-09

## 🐛 修复

- **记忆沉淀「反复失败」根治：consolidation 合法空数组 `[]` 不再误判失败**：CONSOLIDATION_PROMPT 明确允许「无问题的条目无需输出」，模型在记忆库无冗余时输出合法 JSON `[]`（**不是**空体/截断）——`validateDecisions` 却硬判 `decision list must be a non-empty array` → runDream 整单 failed、审计表反复记失败，**记忆越健康越容易「失败」**。与 sleep 空模式（skipped no-op）语义不一致，且**与模型无关**（任何遵守 prompt 的模型都会踩中，ChatGPT/Claude 同样）。修复：对空数组显式短路 `{ok:true, applied:0}` no-op（不可简单放行——隐式 keep 的覆盖率检查 0%<50% 会拦截）。Linux 本地真实 LLM（火山 coding OpenAI 端点）实测验证：无冗余场景 `ok:true applied:0 summary:true`，审计记 ok。
- **空体修复第二段：`dreamMaxTokens` 默认 8192→32768**：思考型模型（v4 系）默认推理全开，8192 预算被 reasoning 烧光正文为空 → 默认预算翻四倍给推理留余量；上限 131072 不变，非思考模型实际用量远低无成本影响；设置面板可调。
- **skipInvalid 恢复代码 splice 残留 bug（v0.6.9 原版就带，issue #89 回归路径）**：`decisions.splice` 守卫用长度相等代理「内容一致」——当「被跳非法决策数 == 隐式补齐 keep 数」时长度回等但内容已变，被跳决策残留进 apply/audit（重复 claim 的 merge 会被照样应用）→ 改无条件 splice。由本次新增的 skipInvalid 全量测试揪出。

## 🏗️ 工程

- **skipInvalid 恢复路径全量测试补全**（12 条：逐原因跳过 + 全局闸门交互 + runDream e2e）。
- **合法空数组 e2e**：consolidation 返回 `[]` → run ok / applied 0 / summary 照跑 / audit+receipt 记 ok。
- ~~**webServer 可选化**：inject 声明去掉必填 webServer（headless/无 UI 宿主兼容），API 注册改运行时守卫。~~ ⚠️ **失败已回退**：cordis 4 直接访问未注入属性抛错（`if (ctx.webServer)` 守卫失效）+ 去掉 inject 后 cordis 不再等待宿主 webServer 服务 → **桌面端插件树加载崩溃**，见 [0.7.24] 修复。
- **712 测试全绿**。

## [0.7.22] - 2026-09-09

## 🐛 修复

- **恢复 v0.6.9 的 skipInvalid 宽容校验路径（issue #89 回归，v0.7.11 重写丢失）**：v0.6.9（issue #26）实现的 `dreamSkipInvalid`（单条非法决策跳过 + 合法子集应用 + run 记 degraded）与 `allowCrossTypeMerge` 开关在 v0.7.11 近重写时丢失，README Fail-safe 一节承诺的宽容行为自此与代码错讹；qwen3.8-flash 等弱模型决策合规抖动下 4/4 全败，整单拒绝白烧 LLM 调用。恢复三件：
  - **`decisions.js` 原样移植 skipInvalid 双轨结构**：单条错误进 local，skipInvalid 时记入 skipped 并从 decisions 原地剔除、不 claim 任何 id；严格模式（不传开关）行为不变，sleep 路径维持严格。
  - **`allowCrossTypeMerge` 显式放宽跨类型合并**；全局上限/覆盖率下限仍整单拒绝（刷爆上限=模型坏了，不是轻微 schema 漂移）。
  - **`dream.js` 透传 config 开关**：skipped 非空时 run 状态如实记为 degraded（ok:true 保持基线刷新语义），跳过明细进 warn 日志。
- **autoDream 最小触发间隔（issue #89 请求 2）**：新增 `dreamMinIntervalMinutes`（0-10080，默认 0=不限）；`minIntervalMs` 节流——失败/degraded run 也占用间隔（节流目的正是防失败调用连发），间隔内触发静默跳过。

## 🏗️ 工程

- 三个新 feature flags（`dreamSkipInvalid` 默认 true / `allowCrossTypeMerge` 默认 false / `dreamMinIntervalMinutes` 默认 0）入白名单，**34 键**。
- 696 测试全绿（+8：v0.6.9 五用例移植 + degraded/严格 e2e + 节流 + 白名单计数）。

## [0.7.21] - 2026-09-08

## 🐛 修复

- **autoDream/sleep 的 effort 回退在流式路径上是死代码（v0.7.16 补的 catch 式回退不生效）**：dsh-llm rc.1 的 `adapterStream` 把 adapter 阶段异常（含 `resolveCallWithInfo` 抛出的 `UNSUPPORTED_REASONING_EFFORT`）转成终态 error finish chunk，不再向上抛出；`streamText` 丢弃 `chunk.reason.failure`，导致配置 `dreamReasoningEffort`/`sleepReasoningEffort` 后巩固/睡眠请求被 provider 即时拒绝（tok=0、duration≈0）时，catch 式回退永远不触发，`llm_audit` 只记笼统的 `llm stream aborted or errored`。修复三处：
  - **`streamText`（dream.js 与 sleep.js 两份）捕获 finish-chunk 失败原因**：新增 `describeStreamFailure` 把 `chunk.reason.failure` 归一化为 `{code, message}` 并导出。
  - **`withEffortFallback` 增加 `getStreamError` 访问器**：结果为 `undefined` 且原因匹配 `reasoning effort` / `UNSUPPORTED_REASONING_EFFORT` 时去掉 effort 重试一次（流式路径与 catch 路径同等对待）。
  - **`runAuditedLlm` 支持 `spec.streamError`**：audit 行 `error_message` 携带真实原因（如 `llm stream aborted or errored (UNSUPPORTED_REASONING_EFFORT: ...)`）；`run.error` 保持稳定的 `"llm failed"` 不变（对外契约不动）。

## 🏗️ 工程

- 688 测试全绿（+3：dream/sleep 流级 effort 拒绝触发去 effort 重试；非 effort 流失败不盲目重试且真实原因进审计行）。

## [0.7.20] - 2026-09-08

## 🆕 新功能

- **heat 热度模型回归（issue #87 社区反馈）**：v0.7.11 近重写时与 Wiki-Link/tag 等一并被移除的 v0.7.0「自进化记忆 heat 热度模型」完整找回：
  - `src/heat.js` 纯函数模块恢复：幂律衰减 `H=1/(1+λΔt)^α` + per-type 差异化半衰期（`TYPE_DECAY`，preference/pattern/summary 免疫 λ=0）
  - 配置恢复：`heatEnabled` / `heatGlobalAlpha` / `heatTypeDecay` / `sleepHeatThreshold` / `recallRecordDefault` / `recallRetentionDays`
  - **sleep 降级热联合双保护**：phaseDemotion 需「时间窗冷 + heat<阈值 + importance<5」才降级，免疫类型永不因 sleep 降级；ref 语义恢复 `last_accessed_at ?? created_at`（updated_at 不算访问）
  - **touchRecalled 门控**由 `heatEnabled` 接管；**实体热投影**回归（ego 图谱节点 heat 字段 + 前端 nodeRadius/fillOpacity 随热度缩放）
  - **recall_runs 默认记录**恢复（`recallRecordDefault: true`）
- **阶段二前端（验收清单完成）**：/list 在 `heatEnabled=true` 时逐条下发 heat 投影（`heat.js` 纯函数，λ=0 免疫类型恒 1.0；字段缺省前端自动隐藏）；HeatBadge 三档徽章（Lucide flame + 整数百分比：热≥66% 橙 / 温 33-66% / 冷<33% 弱化藏百分比，卡片页脚与详情抽屉共用）；状态页热度分布卡（采样最近 200 条三档统计，自门控）；**order=heat 页内排序**——热度是运行时投影无存储序、SQL 排不了且分页切片后页内非全局序，走前端页内排：卡片网格对已加载条目按 heat 降序、时间树保持 chrono 不受影响；「热度优先」chip 自门控，时间线视图开启时自动切卡片视图

## ⚠️ 行为变更（验收清单落地）

- **heatEnabled 默认关**（`false`）：v0.7.12 起用户已习惯无 heat 行为，默认开=全员行为变更。默认关时 sleep 降级退回纯时间分层（v0.7.12 行为），touch 零写入。
- **feature_flags 白名单接线**：`heatEnabled` 加入 `FEATURE_FLAG_BOOLEANS`（现成 30 键机制的 31 键）——面板可启停 = 线上回滚开关，首次线上事故无需回滚版本。
- **lightMode 联动关停**：`heatEnabled` 加入 `LIGHT_MODE_OFF`，轻量模式不开热计算。
- **sleep 降级审计暴露**：`/api/dsh-mneme/dream-status` 返回 `run_type` + `demotion {demoted, archived}` 计数（数据来自 runSleep 已写入 dream_runs 的 `decisions.demotion`）——状态页工作动态可展示「降级 N 条 / 归档 M 条」，自动改记忆留痕。
- **updated_at ⊥ last_accessed_at 契约**：heat/sleep ref 永不 fallback 到 `updated_at`（只用 `last_accessed_at ?? created_at`）；heat 是运行时投影不写盘；heat 加权不进入 `order=chrono`（记忆库分页/月份树/无限滚动稳定序不受影响）。

## 🐛 修复

- **better-sidebar 软集成无 bs 环境启动失败（issue #88，用户打不开文件）**：根因是模块级/manifest 的 `inject: ['betterSidebar']` 声明被 loader 硬等待——未安装 `dsh-better-sidebar` 的环境整个 entry pending（`'1 entry did not activate'` → Failed to load plugins）。改为 dsh-server-deck 同款双模式：外层入口零 inject 立即激活（独立模式保底），tab 注册挪进 `ctx.plugin({ inject: ['betterSidebar'] })` 内层动态子插件由 cordis 原生等待——bs 未装时内层 fiber 永远 INACTIVE，静默无害；模块与 manifest（`package.json dsh.client.inject`）同步移除。

## 🏗️ 工程

- 685 测试全绿（heat 后端 +15、阶段二前端 +2：/list heat 投影契约 + client HeatBadge/分布卡结构断言；better-sidebar 修复改结构断言锁定内层子插件模式）

## 📝 历史补记与勘误（issue #87 全仓审计）

- **删除版本勘误**：v0.7.11（发布提交 `ce4658e`）近重写时移除了一批 v0.6.x/v0.7.0 实验功能（Wiki-Link、tag 系统/目录/tag 加权、user/fact 分层类型、前缀 id 解析、/stats 与 /directory 端点、heat、内置面板 client.js 内联面板）——此前本 CHANGELOG 与 README 中英 archival note 把删除归因于 v0.7.12，已统一勘误。v0.7.11 与 v0.7.12 同日发布，v0.7.12 相对其父提交未删除任何文件。
- **静默丢失补记**（此前全文档零记载，本次如实补录，**不找回**）：
  1. **provenance 出生会话溯源（`session_id`）**：v0.6.1 引入，v0.7.11 连测试一并删除；`source` 字段与 `epistemic_status` 来源分级仍保留
  2. **会话生命周期（`session_disposed_at` 软隐藏）**：v0.6.0 引入，v0.7.11 从存活的 store/service 静默剥离；README 死文档与死配置键（`sessionLifecycleEnabled`/`showSidebarTrigger`）已清理；留待 issue #47 无痕会话重做
  3. **normalizeDecisions 决策字段归一化**：v0.5.3 引入，v0.7.11 删除，功能由「提示词硬规范字段名 + extractJsonArray 解包」取代

## [0.7.18] - 2026-09-08

## 🆕 新功能

- **better-sidebar 软集成（生态第一步）**：声明 `betterSidebar` inject + optional peer `dsh-better-sidebar`，运行时软探测注册「记忆库」tab（id `dsh-mneme:memory`，复用记忆库/实体/状态/设置四视图，10×1s 重试兜服务时序）；未安装时安全跳过，独立入口（侧边栏 sheet）完整保留。`.mneme-x` 加 container-type:inline-size，`@container ≤640px` 隐藏卡片/时间线 seg 防窄容器重叠。双模式真机实测：无 bs 环境回退完好，有 bs 环境经「+」菜单进入四视图正常。
- **记忆库沉淀/归档筛选**：新增 `GET /list?deposited=only`——沉淀视图 = receipt_chain 的 merge/update live verdict（record_id 即保留/更新目标）∪ source="dream" 直写，total 同过滤，conflict 不算沉淀；筛选栏「来源」分组新增「沉淀」「已归档」chip，可与类型/重要性/时间筛选叠加（deposited ∩ archived 组合有效）。

## ✨ 优化

- **状态页仪表盘化**：沉淀/归档长列表收敛为「小页预览 + 服务端 total + 查看全部」，点击跳转记忆库并预置对应筛选——查询收敛到有搜索与分页的浏览视图，状态页保持轻量。
- **详情抽屉「恢复」**：归档记忆在抽屉内一键回主列表，与「归档」操作对称。

## 🧪 测试

- deposited 视图组合过滤（∪ source=dream、∩ archived=only、默认列表不受影响）+ client 结构断言（chip/跳转/恢复/服务端 total）；667 测试全绿。

## [0.7.17] - 2026-09-08

## ✨ 优化

- **侧边栏入口持续对齐宿主**：入口按钮的类名此前在挂载时刻快照一次，宿主/皮肤异步改写「新会话」按钮类名后会停留在旧类上（宽度/对齐失配）。改为 MutationObserver 监听类名变化持续同步，并加 `width:100%` 与宿主行同宽；去掉自作的 label 左对齐覆盖（`flex:1; text-align:left`），交还原生居中。
- **重要性星级改为星形图标**：内联 Lucide v1.42 star 路径数据（morphicons 官方配套的数据包；插件运行时禁止 require 第三方库，沿用既有内联惯例），新增 `ImportanceStars` 实心/空心星形组件，替换详情抽屉与卡片页脚的文本 ★（编辑态 `<option>` 保留文本形式，SVG 无法渲染进 option）。
- **导出/导入菜单不再被吸顶月份头遮挡**：`.mneme-xtools` 的 `transform` 会自建层叠上下文，菜单自身的 `z-index` 出不去、被时间线吸顶月份头（z-index:2）盖住。z-index 提升到容器（3：高于吸顶头、低于详情抽屉 6），下拉菜单与导入对话框随容器整体上浮。

## 🧪 测试

- 新增 client 结构断言：宿主类名持续同步（MutationObserver + attributeFilter）、入口宽度与对齐、工具栏容器 z-index、星形组件与文本 ★ 的保留范围；合并远端补测（API 路由空白 + lib 运行时冒烟）；664 测试全绿。

## [0.7.16] - 2026-09-08

## 🐛 修复

- **autoDream 在 thinking 模型上输出预算被推理吞掉、整单 failed**：consolidation 走主模型（volcano deepseek-v4-flash，v4 系默认开推理）且 `dreamReasoningEffort` 默认 `none`（不带 reasoning 控制）时，推理会耗尽 `dreamMaxTokens` 预算、正文返回空体，5 次连续 failed（`no json array in llm output`）。三处配套修复：
  - **路由优先级恢复 config-first（Issue #25）**：v0.7.11 曾把 `resolveRoute`/`resolveSleepRoute` 改回 agent 默认模型优先，导致 `dreamProvider`/`dreamModel`（设置面板「巩固模型」）在标准 DSH 安装下恒为死代码——设置页把 dream 指到非思考型模型根本不会生效。恢复「显式 config 优先、agent 默认回退」，README §config 契约与代码重新一致。
  - **reasoningEffort 被拒时回退重试一次**：配置的 effort 被 provider 拒收（volcano 实测连 `off` 都报 `UNSUPPORTED_REASONING_EFFORT`）原本整单失败；现自动去掉该字段重试一次，effort 配置（low/medium/high）可安全实测——接受就封顶推理、拒绝则退化 provider 默认并打日志。
  - **解析失败如实记账 + 原始输出日志**：`runAuditedLlm` 新增 `auditError` 检查器，「流式成功但输出不可解析」不再假记 `success`（此前 llm_audit 全是 success 却 run failed），`no json array` 时带原始输出前 300 字节日志便于定位。

## 🏗️ 工程

- 662 测试全绿（+17：config-first 路由、解析失败 audit 记 error、effort 被拒回退重试，另补 API 路由空白 /delete·/entities·/external-api 与 lib 运行时冒烟）。

## [0.7.15] - 2026-09-08

## 🆕 新功能

- **记忆库面板重设计（桌面端适配）**：面板从「挤在对话里的 tab」升级为独立交互页面——撤 `conversation.view` tab，改为居中非全屏 sheet（上限 1240×920，背板 Esc / 点击关闭）；侧边栏入口上移到工作区上方，运行时借用宿主「新会话」按钮原生类名对齐盒模型（wrapper `display:contents`），展开态与收起态（rail）都和原生图标零位移对齐；`sidebar.footer.action` 注册保留为锚点与失效回退。
- **卡片视图 / 时间线双视图**：卡片网格（类型色点 / 标题 / 摘要 / 星级 / 来源 / 相对时间）与月度时间树一键切换，偏好本地记住；无限滚动两视图通用。
- **详情抽屉与手动操作**：右侧滑出抽屉展示全文、来源、质量分、标签与**关联实体**（`GET /memories/entities?memoryId=`）；支持直接**编辑**（`POST /update`，content_history 语义不变、镜像自动重渲染）、**归档**、复制全文与两步删除；操作提示升级为 sheet 级 toast。
- **功能开关（0.7.13/0.7.14 后端能力首次上 UI）**：`GET/PUT /api/dsh-mneme/features` 30 键白名单（布尔 / 整数 / 字符串 / URL / 枚举，含 `memoryQualityFilter.enabled`、`llmAudit.enabled` 两个嵌套键与 `ollamaBaseUrl` 协议白名单），设置页分组展示（核心 / 记忆增强 / 巩固与睡眠 / 高级折叠）；**巩固模型**与 **embedding 提供方**（openai/local/ollama）可配；启动按「用户开关 > 轻量预设 > bundle 配置」合并。429 调速器参数、`distillMaxChars` 等调优项留在配置文件不上 UI。
- **状态页工作台**：新增「最近巩固」「待确认冲突」卡（`GET /dream-status`）；**工作动态流**展示 autoDream/autoSummarize 每次后台调用的状态、token 与沉淀条数；**沉淀的记忆**按 audit 关联 id 解析标题；**已归档的记忆**一键恢复。
- **导入 / 导出**：`GET /export?format=json|markdown`（Markdown 与磁盘镜像字节同构，可被导入直接吃回）+ `POST /import`（`parseHumanEdits` 重构为纯函数后复用）；面板「更多操作」菜单直达。
- **时间范围筛选**：`/list` 支持 `updatedFrom`/`updatedTo` 闭区间（date-only 归一化到整天）与 `archived=only` 归档视图，list/count 同过滤保证分页 total 一致。

## 🔒 安全

- **外部 API Token 面板默认遮蔽**：只显示首尾少量字符（显示/隐藏切换），完整值仅经「复制」通道离开面板，不再明文铺在页面上。

## 🐛 修复

- 新记忆类型 `rejected_solution` / `pitfall` / `constraint` 标签与配色补齐（此前浏览 / 筛选 / 详情里显示原始英文 key）。
- 模型工具严格输出 schema 不受面板字段扩展影响：`archived` / `quality_score` 只在 HTTP 层补充 wire DTO，`toApiList` 保持精简。

## 🧪 测试

- 645 全绿（+28：feature flags 全类型校验与嵌套键、update 往返与 404/400、entities 映射、export→import 黄金闭环、dream-status、archived=only 与默认列表互斥、面板结构断言重写）。

## [0.7.14] - 2026-09-08

## 🐛 修复

- **蒸馏不再采集私有推理块（安全，CWE-200）**：`collectMessages` 原会把 `assistant/message` 里的 `reasoning` block 作为「助手思考」送进蒸馏上下文，生成的记忆可能沉淀模型私有思考链；现只采集公开 `text` 块，私有推理不进记忆库。CodeRabbit 评审（PR #76）指出后修复。

## 🏗️ 工程

- 617 测试全绿（+1：私有 reasoning 块不进入蒸馏上下文，公开文本照常蒸馏）。

## [0.7.13] - 2026-09-08

## 🆕 新功能

- **编码记忆蒸馏（`codingRetrospect`，默认关）**：turn/end 蒸馏改用**完整转录**（用户输入 + 助手思考/回复 + 工具调用/结果 + 代码执行）提炼原子记忆，蒸馏模型能看到工具报错与调试全过程，不再只盯着用户打了什么字。新增三种编码专属记忆类型，专治重复踩坑 / 遗忘被否决方案 / 丢失工程约束：
  - `rejected_solution`（被否决/废弃的实现方案：方案简述 + 被否决原因 + 最终采用方案）
  - `pitfall`（调试踩坑记录：现象/报错 + 根因 + 解决/规避方法）
  - `constraint`（项目工程约束：约束描述 + 来源）
  - 读取侧按需加权：`isCodingTask` 判定编码任务（`codingKeywords` 关键词命中），命中时编码类记忆注入排序权重 ×`codingBoostFactor`（默认 2，封顶 5）；普通闲聊检索不到编码记忆，不污染通用召回。`tools.js` 的 `memory_save/search/list/update` 类型枚举同步扩到 7 种。
- **智能调速器（429 保护）**：对话一多时 turn/end 会批量触发蒸馏，多个 LLM 请求「一拥而上」正是 429 的来源。所有蒸馏调用进**全局串行队列**（`distillRateLimitIntervalMs` 默认 1000ms 分批放行，单次蒸馏零延迟），命中 429 按 `distillRateLimitBaseDelayMs`（默认 1000ms）**指数退避**（1s→2s→4s…）自动重试 `distillRateLimitRetries`（默认 3）次，全程对用户透明，不把 429 错误码抛出去。
- **语义保留（原子记忆）**：蒸馏 prompt 改为「每条记忆只装一个独立事实/偏好/决策，短小、自带完整上下文（数字/名字/路径/结论保留原文），宁可拆成多条也绝不合并丢细节」；完整转录上限由 `distillMaxChars`（默认 24000，可调大）控制。

## 🐛 修复

- **v0.7.12 CI 回归**：v0.7.11（ce4658e）移除 c8 与 `test:coverage` 脚本但 `test.yml` 仍调用 → 两版测试工作流 `Missing script: "test:coverage"` 直接红；恢复 `c8@^12.0.0` devDependency + `test:coverage` 脚本，覆盖率流水线复原。

## 🏗️ 工程

- 616 测试全绿（+4）：蒸馏全局串行队列、429 指数退避重试（`distillRateLimitRetries:3` 实测 3 次退避）、完整转录原子记忆 prompt、`codingRetrospect` 落库 `rejected_solution`（tags 空数组，读取侧靠 `m.type` 门控）。

## [0.7.12] - 2026-09-08

## 🆕 新功能

- **独立外部 API（生态集成）**：插件可启动自己的 HTTP 服务（默认 `127.0.0.1:8790`，仅回环绑定），其他插件/CLI/桌面工具经 Bearer token 读写记忆，不再依赖 DSH 内部端口。路由：`GET /health`（免鉴权）、`GET /status`、`GET/POST/DELETE /memories`、`GET /memories/:id`、`GET /search`；token 首次启用自动生成并持久化（设置面板可查看复制）。配置：`externalApiEnabled/externalApiPort/externalApiHost` + 面板设置持久化（重启生效）；非回环绑定的安全责任由操作者承担。
- **CLI 工具 `dsh-mneme`**：零依赖命令行（`bin/cli.mjs`）——`status` / `list` / `search` / `get` / `add` / `delete` / `config set|show|path`，配置优先级 参数 > 环境变量（DSH_MNEME_URL/TOKEN）> `~/.dsh-mneme/cli.json`；`--json` 机器输出。
- **轻量模式（lightMode）**：面向非技术用户的简化预设——只保留核心的记忆读写与自动注入（autoInject/autoSummarize/hot memory/质量过滤），关闭 autoDream 巩固、实体抽取、语义搜索、rerank、bm25、选择性注入等重资源项；`applyLightModePreset` 纯函数 + `panel_mode` 持久化（持久化优先于 bundle 配置），设置面板一键切换（重启生效）。
- **设置面板新卡片**：「运行模式」（轻量/标准）与「外部访问 API」（开关/地址端口/Token 复制），中英文案齐备。

## 🏗️ 工程

- 612 测试全绿（+17）：独立 API 10 例（401/health/CRUD 闭环/搜索/400 校验）、mode 路由 3 例、external_api kv 2 例、light 预设与 config 用例；`store.count` 支持 minImportance/source 后 total 与行一致。

## [0.7.11] - 2026-09-08

## 🆕 新功能

- **记忆库面板改版（可扩展性 + 实时性）**：
  - **按月分页 + 无限滚动**：记忆浏览从一次性 `limit=500`（超限即静默丢失）改为 100 条/页的时间序分页（`list?order=chrono`，`store.list` 新增 `order` 参数、`/api/dsh-mneme/list` 透传），滚动到底自动拉下一页（IntersectionObserver 哨兵 + 「加载更多」按钮兜底），底栏常显 `已加载/总数`。
  - **月份默认折叠**：仅最新一个月展开，历史月份收起为一行标题（带条目计数），月份表头吸顶；几千条记忆也只渲染少量 DOM。
  - **搜索全局化**：关键词/语义搜索都改走服务端（`mode=keyword|vector`），命中全库而不仅已加载页；`type` 过滤在搜索结果上继续生效。
  - **数据实时性**：记忆子视图激活时即刷新第一页，打开期间每 30s 静默刷新（页面不可见时暂停），新记忆无需手动刷新即可出现；图跳转的记忆若在未加载页，以单条结果呈现并选中。
  - **图标与视觉**：内联 Lucide 风格 stroke 图标（路径数据打包进 bundle，运行时零依赖；与 morphicons 消费的 lucide 数据同源），替换文字箭头/子 tab 图标/搜索/刷新/复制等；月份表头、加载更多、空态样式梳理。
- **bundle 默认开启实体抽取**：`cordis.patch.yml` 增加 `entityExtractionEnabled: true`（此前默认 false，图谱实体只在显式配置过的环境增长）。新记忆落库即自动抽取实体/关系，图谱随对话自动生长。
- **记忆库「状态」子页**：记忆总数（含分类型小计）、实体计数（含分类型小计）、向量索引开关状态、近 7 天 LLM 调用/消耗四张卡片，分区独立加载互不阻塞。
- **记忆删除（两步确认）**：详情面板新增红色「删除」按钮——首次点击变为实心红「确认删除？」+「取消」，确认后走新增的 `POST /api/dsh-mneme/delete`（`{id}`，复用 requireAuth 围栏；400 缺 id / 404 不存在），本地列表与计数同步移除。
- **重要性过滤**：分类栏新增 全部/★3+/★4+/★5 服务端过滤芯片（`list?minImportance=`），`store.count` 同步接受过滤参数使分页 total 与行一致；浏览分页、加载更多、自动刷新共用同一过滤态。
- **双语 README**：新增 `README.en.md`（与中文版逐节对齐），两版互挂语言切换链接。

## 🐛 修复

- **Issue #72：窗口最大化后图谱节点不可见**：力导向模拟此前以 SVG 元素的 CSS 宽度（`clientWidth`）为布局边界——最大化窗口下元素宽达上千 CSS px，重心（`clientWidth/2`）与钳制区间都落到 380×300 viewBox 之外，节点整体被裁剪出画布（窗口较小时两个空间近似重合，所以一切正常）。现在模拟全程在 viewBox 用户单位（`VIEW_W`/`VIEW_H`）中运行，与绘制空间严格一致；浏览器把 viewBox 等比缩放到元素实际尺寸，小窗、隐藏 tab、最大化均可见、可拖拽，布局不再依赖挂载时的容器测量。
- **Issue #59：DSH ≥0.1.2-rc 上 autoSummarize 从不执行**：DSH 0.1.2-rc 起移除了 `Session.events` 属性，事件只能经 `snapshotEvents()` 获取——`collectMessages()` 拿到的恒为空数组导致 `summarize()` 直接退出，`llm_audit_logs` 全空、从未发起 LLM 调用。`summarize.js` 与 `inject.js`（`lastUserQuery` / `extractRounds`）三处统一改为 `session.snapshotEvents?.() ?? session.events ?? []` 兼容垫片：新 DSH 走 snapshot 方法，老版本回退 `.events`，两边都不破坏。

## 🏗️ 工程

- 595 测试全绿：新增 snapshotEvents 回归 2 例——summarize（仅暴露 `snapshotEvents()`、无 `.events` 的会话必须触发 LLM 调用并入库 2 条记忆）与 inject（无 `.events` 会话下「短期上下文」热记忆块照常渲染）。

## [0.7.10] - 2026-09-07

## 🆕 新功能

- **记忆类型色点体系**：新增 `MEMORY_TYPE_COLORS` 调色板（preference 琥珀 / project 绿 / decision 蓝 / summary 紫 / user 琥珀 / fact 绿 / history 灰，与图谱实体色同一风格的中饱和固定色相，明暗主题均可读）与 `.mneme-xdot` 色点组件，贯穿三处——类型筛选行（「全部」为空心环保持对齐）、时间树每一行、详情 meta。同一颜色在任何位置都代表同一记忆类型，扫视时间树即可分辨构成。分类计数改为 `margin-left:auto` 右对齐，色点不挤计数。
- **图谱画布平移 + 滚轮缩放 + 重置视图**：此前画布仅有节点拖拽，`cursor: grab` 暗示的画布拖动从未实现。新增 `viewRef`（translate+scale）视口状态与 `<g transform>` 包裹层——空白处按住拖动平移整图；滚轮缩放以光标为锚点（0.5x–3x，native 非 passive wheel 监听，React 合成 `onWheel` 为 passive 无法 `preventDefault`）；节点 `mousedown` 增加 `stopPropagation` 防止误触发平移；节点拖拽灵敏度按缩放系数换算，放大后拖节点不再"飘"；图谱工具栏新增「重置视图」一键复原；画布高度提升至 320px；操作提示更新为「拖拽节点调整布局 · 空白处拖动平移 · 滚轮缩放」。
- **设置页分区重排（借鉴 Claude App 设置排版）**：设置内容改为 `.mneme-set-sec` 分区呈现——用户画像 → 规则 → 自定义指令 → 自动打标签 → 侧边栏入口 → 向量搜索 → API Token（高级项移至最后），每区标题 + 一句话说明 + 细分隔线；规则行重做：编号圆点 + 圆角行 + 悬停浮现删除按钮，输入框回车直接添加；命令行 `/名称` 主题蓝高亮；全部输入控件统一 `.mneme-set-input`（聚焦品牌蓝描边）与 `.mneme-btn`。中英文提示全部重写为口语化文案（如规则区"给 Agent 立下必须遵守的规矩，随时增删，下一轮即生效"）。0.7.3 引入的自动打标签与侧边栏入口开关功能原样保留，仅归入新排版。
- **详情 meta 精排**：来源 `session:<uuid>` 截断为 200px 省略（完整值悬停可见），创建时间只显日期、更新时间改相对时间（超一周回退日期，完整时间戳保留在 tooltip），meta 恢复单行。
- **新增只读端点 `GET /api/dsh-mneme/entities`**：实体清单（名称/类型/提及次数/首末见时间，`limit` 上限 1000），为实体目录 UI 与后续视图供数；exact 路由 19 → 20 条。

## 🐛 修复

- **侧边栏入口同标签冲突**：会话 tab 在 DOM 上不带注册 id，旧激活逻辑取"文档中第一个文字匹配的 `[role=tab]`"——安装其他插件后，同名标签或隐藏的设置分页会被误激活（表现为点击「记忆」无反应或跳错视图）。现改为 `findExplorerTabs` 多候选：先以 `offsetParent` 过滤不可见面板，点击后验证 `.mneme-x` 确实渲染才算成功，失败自动尝试下一个候选，全部失败仍回退全屏覆盖层。`test/client.test.js` 新增两条契约断言（渲染验证 + 隐藏面板过滤）。

## 🏗️ 工程

- `scripts/e2e-dsh.js` 的路由数断言从失真的 9 条修正为与 `src/api.js` 返回值一致的 20 条；client 测试同步适配新激活契约。
- 全套 **815 测试通过**（含 client 激活契约 2 个新断言）。

## [0.7.9] - 2026-09-06

### 🐛 修复：v0.7.8 的 rc.1 snapshotEvents 适配未同步到 lib/（issue #65）

- **现象**：v0.7.8 为兼容 DSH 0.1.2-rc.1（`Session.events` → `snapshotEvents()`）只改了 `src/inject.js` 与 `src/summarize.js`，发布产物 `lib/` 从未同步——npm 包实际加载的是 `lib/`（`main` 指向 `lib/index.js`），用户在 rc.1 下安装 0.7.8 运行的仍是未适配代码。因代码带 `?.` / `?? []` 容错，**不报错但热记忆注入与会话摘要静默失效**。
- **修复**：将 src 的兼容垫片同步到 `lib/`（两文件 3 处），`src/` 与 `lib/` 逐文件一致。
- **防再犯（双保险）**：
  - 新增 `scripts/check-sync.js`：断言 `src/` 与 `lib/` 一致性，root `prepack` 钩子调用——发布前不一致直接 fail；
  - 新增 `test/lib-smoke.test.js`：从 `lib/` 直接导入复跑 snapshotEvents 关键用例 + 静态断言 src→lib 逐文件一致，CI 每次全量测试拦截。
- 新增 3 个用例（lib 版 snapshotEvents 注入/摘要 + 一致性断言），全套 **815 通过**。

## [0.7.8] - 2026-09-06

### 🐛 修复：DSH 0.1.2-rc.1 兼容（issues #58 #59）

- **现象**：DSH 0.1.2-rc.1 起官方移除 `Session.events` 属性、改为 `snapshotEvents()` 方法。autoSummarize（会话摘要）与 hot-context（短期上下文）注入都依赖 `session.events` 读取会话事件，升级后取到 undefined 而**静默失效**——会话摘要不再落库、短期上下文块不再渲染。
- **修复**：`src/summarize.js` 与 `src/inject.js` 两处取事件统一改为兼容垫片 `session.snapshotEvents?.() ?? session.events`——0.1.2-rc.1 及以后走新方法，更早 0.1.x 仍走 `.events`，**新旧 DSH 通吃**。
- **说明**：兼容垫片，老版本 DSH（0.1.x 早期）行为完全不受影响，无需任何配置改动。
- 新增 2 个回归用例（会话只提供 `snapshotEvents()` 时 hot-context 渲染与会话摘要均恢复），全套 **812 通过**。

## [0.7.7] - 2026-09-05

### 🆕 issue #23：sleep 批量实体抽取回填实体图谱

- **背景**：写路径抽取（index.js）只有 `entityExtractionEnabled` 开启才触发——每次写入一次 LLM 调用，是刻意的成本取舍——所以默认安装下记忆从不累积实体，这正是 issue #23 报的"实体图谱面板一片空白"（用户明明有很多记忆）。
- **新增 sleep 批量抽取 phase**：默认关 `sleepEntityExtractionEnabled`，开睡循环时按**最老优先**把没有实体属性的记忆逐条过 `extractEntities`（每轮上限 `sleepEntityExtractionMaxPerRun` 默认 20）。
- **下沉为有界 SQL 查询**：新增 `store.listForEntityExtraction({limit, offset})`，`WHERE` 只留行级条件（未归档/未遗忘/非 summary/内容非空/`metadata.entity_extracted_at` 为空），`ORDER BY created_at LIMIT ? OFFSET ?` 分页取最老候选；实体是否已存在是跨表检查（`getAttrsByMemory`），由 JS 在每页上过滤。不再 `service.all()` 全表加载。
- **幂等防重**：抽取前先 stamp `metadata.pending_extracted_at`，成功后替换为 `entity_extracted_at`，失败清除 pending——一条记忆不会被并发/崩溃重复抽取，失败的下轮重试。
- **metadata 合并不覆盖**：`store.setMemoryMetadata` 改为 merge 语义，打实体时间戳不会抹掉其他路径刚写入的 metadata 字段。
- **失败不阻断**：单条抽取失败只跳过该条、记入 `failed` 计数，整轮状态由 `deriveStatus` 正确折叠 `failed`——一次 LLM 抖动不会 abort 整个 sleep 周期。
- **node:sqlite 兼容修复**：初版实现用 better-sqlite3 的 `.pluck()`（node:sqlite 不存在），改为 `.all().map(row => getById(row.id))`；`listForEntityExtraction` 的 `forgotten IS NULL` 条件与 `save` 硬编码写入的 `forgotten=0` 永不匹配导致查询恒空，修正为 `(forgotten = 0 OR forgotten IS NULL)`（与 archived 同构）。
- 新增 9 个用例（禁用/跳过、stamp 不重复、无实体也 stamp、backfill、失败重试、metadata merge、pending 清除、failed 状态折叠、分页最老优先），全套 **810 通过**。

## [0.7.6] - 2026-09-02

### 🐛 issue #48：截断的短 id 也能精确操作

- **现象**：`memory_update` / `memory_delete` / `memory_forget` / `memory_archive` 此前对 id 做**严格精确匹配**（`WHERE id = ?`，无任何前缀/模糊逻辑）。若宿主上下文压缩或手抄把 36 位 UUID 截断，`memory_delete` 会静默返回 `{deleted:false}`（无 warn、无日志），其余三个工具抛错——对用户都表现为"操作不进也不出"。
- **新增 `service.resolveMemoryId`**：精确命中优先，否则把传入值当 id 前缀解析（主键前缀走索引，无性能问题）；命中多条 → 拒绝操作并列出候选完整 id，**绝不瞎猜**。
- **四工具统一接入**：`memory_update` / `memory_forget` / `memory_archive` 未命中抛错并提示"请传完整 id（`memory_list` / `memory_search` 输出均为完整 id）"；`memory_delete` 保持幂等返回 `{deleted:false}`，未命中补 `logger.warn` 留痕，可被服务日志定位。
- 完整 id 直连不受影响（精确命中优先，不会因"恰好是另一条的前缀"被误判歧义）。
- 复验加固：纯通配符 id（`%`/`_`）剥空后按无匹配处理，杜绝退化成 `LIKE '%'` 全表误删单条记忆；id 首尾空白自动 trim。
- 补 11 个用例（前缀删除/更新/归档/遗忘、歧义拒绝、未命中兜底、精确优先、通配符兜底、空白 trim、warnMiss 日志），全套 **801 通过**。

### 🧹 工程：client.js 改为 src 正源

- Web 面板 bundle `client.js` 历史上是 lib/ 下**手写、无 src 副本**的唯一例外（重蹈过 v0.6.7 源码漏提交）；现补 `src/client.js` 为唯一正源，`npm run sync` 统一同步出 `lib/client.js`，guard 测试改为断言两文件字节一致，杜绝 drift。

## [0.7.5] - 2026-09-02

### 🆕 新功能：分层记忆类型 user/fact

- 借鉴 meow-memory 的七层分层概念，贴合 dsh-mneme 单表 `memories` + `type` 字段架构，只补最轻量的两个分层，不动表结构：
  - **`user`** — 用户画像（身份/背景/偏好档案）
  - **`fact`** — 原子事实（不随时间漂移的客观事实）
- 全链路打通：`store.TYPES` / `tools` 工具枚举与描述 / `summarize` VALID 集合与提炼 prompt / `quality-filter` 标签 / `mirror` 镜像文件（`user.md` / `facts.md`）/ `service.INJECT_TYPES` 注入（user 与 preference 同级常注入，fact 按重要性阈值注入）
- Web 面板「总览」视图：记忆分层卡片（六类型+summary/pattern）+ 用户画像卡 + 类型分布面板 + 近 7 天创建趋势

### 🆕 新功能：stats 统计端点

- `GET /api/dsh-mneme/stats?days=N`：按类型分布 + 近 N 天（默认 7，夹紧 1..30）逐日创建趋势，SQL 聚合不受 list 50 条限制，排除归档/遗忘/会话销毁

### 🔧 复验修复（kimi-k2.7-code）

- `days` 参数整数化：`?days=7.5` 不再产生 8 个趋势点（`parseInt` 夹紧 + store 层防御）
- store 单次 `Date.now()` 读取，避免趋势窗口跨天边界不一致
- 前端趋势图 0 值天渲染 0 高度柱（不再伪装成有数据）；INJECT_TYPES 注入注释说明"常注入 vs 按重要性阈值"

### 测试

- 新增 8 个测试（分层类型/镜像/提炼/list 过滤/stats 分布+趋势/归档遗忘排除/days 夹紧与整数化），全套 **790 通过**

## [0.7.4] - 2026-09-01

### 🐛 修复（issue #40）

- **记忆内容含 `{{...}}` 模板语法时整轮崩溃**：DSH 核心 `interpolate()` 会把 `{{name}}` 当 prompt 变量严格校验（变量名须匹配 `/^[a-z][a-z0-9_]*$/`），记忆/画像/规则里合法的模板语法（灰机 wiki 的 `{{hl|}}`、`{{黑幕}}`、学习占位符 `{{挖空}}`、`{{关键词}}`）因非法变量名直接 throw，整轮对话失败。修复：注入边界 **run-based 花括号转义**（连续 2+ 个花括号之间插 `\`：`{{a}}`→`{\{a\}\}`），**奇数连续括号（如 `{{{a}}}`）也不残留字面 `{{`**，`interpolate()` 不再扫描到；覆盖 memory 块 / 短期上下文 / 用户设置三处注入出口。新增配置 `escapePromptVariables`（默认开，关闭时原样透传）

### 🐛 修复（issue #41）

- **记忆窗口关闭按钮重叠无法关闭**：`MemoryOverlay` 全屏覆盖层顶栏右侧的关闭按钮与宿主窗口标题栏控制按钮（最小化/最大化/关闭）落在同一区域，宿主控制按钮浮在 web 内容最上层抢走点击热区。修复：顶栏改左对齐（标题 + 关闭按钮并排），关闭按钮离开右上角宿主控制按钮区，任何窗口尺寸下都可见可点

### 测试

- 新增 6 个回归测试（inject 5 + config 1，含 `{{{a}}}` 奇数括号回归），全套 **782 通过**

## [0.7.3] - 2026-08-29

### 🆕 新功能（issue #38）

- **左下角入口按钮可关闭**：新增配置 `showSidebarTrigger`（默认 `true`，关闭时行为与之前完全一致）。dsh-mneme 的记忆入口按钮注入在侧边栏底部 footer slot（左下角），与同样抢占该位置的插件（如 dsh-cost-meter）冲突时 UI 会叠加/错乱。现在可在 **Web 面板「设置」→「侧边栏入口按钮」**一键关闭；关闭仅隐藏按钮，记忆库仍可通过顶部「记忆库」标签访问，功能不受影响
- 设置走 settings-over-config（与 `autoTagEnabled` 同机制）：面板开关持久化到 `user_settings`，未触碰时回退插件配置默认值；`/api/dsh-mneme/config` 的 GET/PUT 同步支持该字段（PUT 只接受布尔，非法值 400）

### 测试

- 新增 7 个回归测试（api 3 + settings 2 + config 1 + client 1），全套 **776 通过**

## [0.7.2] - 2026-08-26

### 🐛 修复（issue #35）

- **目录页删除按钮点击无反应**：`lib/client.js` 的 `DirectoryPanel.handleDelete` 之前依赖宿主 `window.confirm`（在 DSH 宿主 web 环境不可靠，可能被拦截或直接返回 false，点击看起来无反应），且删除失败的所有路径都被静默吞掉。改为**面板内联两步确认**（点 ✕ → 按钮变「确认？」→ 再点才发 DELETE，3 秒自动重置，点击行内其它地方取消），不再依赖任何原生对话框；删除失败（网络 / 401 / 500 / `deleted!==true`）时行内红色错误提示「删除失败」，3.5 秒自动消失，不再静默

### 🆕 新功能（issue #34）

- **对话开始自动注入当前时间**：新增 opt-in 配置 `injectTimePrefix`（默认 `false`，关闭时行为与之前完全一致）。开启后，新对话开始时在注入文本头部注入一次当前日期时间（格式 `[当前时间: 2026-08-26 周二 19:30]`，星期中文），按 session 闩锁——同一会话只注入一次，新会话再注入，满足"只需对话开始时"

### 测试

- 新增 6 个回归测试（client 2 + inject 3 + config 1），全套 **770 通过**

## [0.7.1] - 2026-08-24

### 🐛 修复（issue #31）

- **memory_save / memory_update 的 tags 桥接进 entity_attrs 标签存储**：工具传入的 tags 之前只写 `memories.tags` 列，目录视图（`getDirectory`）/ `tag:` 检索 / tagBoost 从 `entity_attrs`（attr_key='tags' AND valid_until IS NULL）读取，导致看不到；现在 `saveWithDedupe` 创建/合并分支与 `service.update` 在写入后同步调 `store.setMemoryTags(id, tags)`，显式 `tags: []` 会把记忆移回 untagged
- **`store.setMemoryTags` 反向同步 `memories.tags` 列**：手动/autoTag 打标后，搜索结果与 API 返回的 `memory.tags` 不再和目录漂移
- **autoTag 面板开关成为运行时真正的消费方**：dream 的 autoTag 判定与 `service.setMemoryTags` 的 manual 门禁改为读取「settings 覆盖合并 plugin config」的有效值；`getAutoTagConfig()` 未存储键返回 `null` 而非 `false`，`setAutoTagConfig` 只持久化用户实际触碰的键（部分更新不再误关另一开关）；`manualTagEnabled` 默认统一为插件配置的 `true`
- 新增 7 个回归测试，全套 764 通过

## [0.7.0] - 2026-08-24

### 🆕 自进化记忆（heat 热度模型）

让记忆库从"存得准、召得回"进化为会自我衰减、识别兴趣漂移的智能体：

- **幂律衰减 + per-type 差异化半衰期**：`H = 1/(1+λ·Δt)^α`，预置 TYPE_DECAY（preference/pattern/summary 免疫 λ=0；project 慢衰减 0.0008；decision 中速 0.002；history 较快 0.006）；全局 `heatGlobalAlpha`(默认 1.2) 控制形状
- **sleep 热联合双保护**：降级需同时满足"冷"(heat < sleepHeatThreshold 0.05) +"非紧要"(importance < 5) +"非免疫类型"——冷但重要与热但低值均受保护，immune 类型永不因 sleep 降级
- **updated_at ≠ 访问语义修正**：合并/更新刷 updated_at 不再计为访问；sleep demotion ref 只用 `last_accessed_at ?? created_at`；touchRecalled 由 `heatEnabled` 门控而非 `sleepModeEnabled`
- **recall_runs injected 两档标记**：搜索帧 `injected:false`(被召回)，注入帧 `injected:true`(被注入上下文)；两路都受 `recallRecordDefault` 门控；mode="inject" 也记账
- **90 天滚动清理**：`purgeRecallRunsOlderThan(days)` 启动时按 `recallRetentionDays`(默认 90) 清理，防膨胀
- **实体热投影**：ego-BFS API 节点带 `heat` 字段（关联记忆 heat max）；前端 `nodeRadius`/`fillOpacity` 随热度变化，兴趣漂移在图谱上可见
- **配置新增**：`heatEnabled`(true)、`heatGlobalAlpha`(1.2)、`heatTypeDecay`(TYPE_DECAY)、`sleepHeatThreshold`(0.05)、`recallRecordDefault`(true)、`recallRetentionDays`(90)

### 修复

- **sleep 降级误保护问题修复**：既有 `sleep.test.js` 降级测试因新热闸变为 noop → 加 `demotionConfig()` 帮助函数把 project λ 调快到 0.02，复现旧路径（默认保守语义由 `sleep-heat.test.js` 单独覆盖）；`updated-at-semantics.test.js` 同理调整
- **注入帧 source 冲突**：注入帧 source 固定 `"inject"`，不与记忆行自带的来源列混淆

### 测试

735 → **757** 全绿（新增 `heat.js` 纯模块 6 测 + `sleep-heat.test.js` 5 测 + `recall-runs.test.js` 5 测 + `updated-at-semantics.test.js` 3 测 + `graph-api.test.js` ego-node heat 2 测 + `recall-layer.test.js` 2 测更新 + `sleep.test.js` + `sleep-heat.test.js` 适配 5 处 + `recal l-layer.test.js` 适配 2 处）。

## [0.6.11] - 2026-08-23

### 修复
- **memory 渲染器暴露记忆 ID 并抗注入（PR #27，社区贡献 Jstn-1g）**：工具结果会进入 Agent 上下文，现做有界渲染——限制条数（search 20 / list 50）、整体块预算上限，标题/标签/正文按 Unicode code point 边界截断（emoji 保持完整、不劈半 surrogate），转义换行、引号、反斜杠与 ` `/` ` 等防 JSONL 框架注入；`id` 作为后续操作句柄绝不截断，超限整条省略并在 summary 里报告而非输出无效句柄。关联 issue #14（Agent 无法自主删除记忆）。
### 测试
- 723 → **735** 全绿（新增 memory 渲染器 12 条边界用例）。

## [0.6.10] - 2026-08-23

### 质量优化（记忆面板卡片布局 polish）
- **清理死 CSS**：移除卡片式布局重构后遗留的 `.mneme-xside` / `.mneme-xside--filter` / `.mneme-xbrowse` / `.mneme-xtree` / `.mneme-xdetail` 5 行无引用的定义（三卡实际用 `mneme-card--search/tree/detail`）。
- **合并 `.mneme-xmain` 双定义**：旧 `row` 版并入唯一 `column` 版，消除同 selector 重复声明。
- **补无障碍（a11y）**：分类栏 `mneme-xtype` 按钮加 `aria-pressed`；三张卡片加 `role="region"` + `aria-label`；搜索框加 `aria-label`。
- **测试**：723 全绿（纯 CSS / aria 改动，用例数不变）。

## [0.6.9] - 2026-08-23

### 修复
- **autoDream 恒失败（Issue #26，P0：跳过非法决策）**：模型几乎必然为语义相关性产出跨类型 merge（`decision[4]: merge ids span multiple types (decision, preference)`），而 `validateDecisions` 硬性禁止跨类型合并（提示词亦注明「仅合并同类型」），此前「任意非法即整单拒绝」导致整批 consolidation 完全不应用（`applied=0`、空转一次 LLM 调用），并连带阻塞依赖 dream 成功的 `autoTag`。现改为：`dreamSkipInvalid`（默认 `true`）下逐条非法的决策被**跳过**、应用合法子集（`applied>0`），run 状态记为 **`degraded`**（不再是 `failed`），审计行 `outcome.skipped` 记录被跳过的决策、`error` 注明跳过数；`autoTag` 照常触发。防洗白语义不变：显式覆盖率不足（截断输出）、update/create 超量等**全局**错误仍整单拒绝。`dreamSkipInvalid:false` 可恢复旧的整单拒绝行为。

### 新增
- **`allowCrossTypeMerge`（Issue #26，P1：显式放开跨类型合并）**：默认 `false` 保持现有类型边界（`preference` 注入权重更高、`decision`/`project` 注入上下文不同，合并会丢类型信息）；显式开启后跨类型 merge 被视为合法、可被应用，类型边界由用户自行承担。

### 测试
- 716 → **723** 全绿（新增 skipInvalid 单元/集成、allowCrossTypeMerge、退出开关共 7 用例；环境既有 2 例除外：graph-api 时序 <50ms、reranker 本地缺 `@huggingface/transformers`）。

## [0.6.8] - 2026-08-22

### 修复
- **dream/sleep LLM 路由优先级（Issue #25）**：`resolveRoute` / `resolveSleepRoute` 原先总是先取 `agentDefaultModel.currentSelection()` 并直接返回，导致 `dreamProvider`/`dreamModel`、`sleepProvider`/`sleepModel` 在标准 DSH 安装下恒为死代码（`dream_runs` 审计表的 `provider`/`model` 始终是 agent 默认模型，配置的模型从未生效）。现改为显式 config 路由优先、agent 默认降为回退：dream 顺序为 `dreamProvider/dreamModel` → agent 默认；sleep 顺序为 `sleepProvider/sleepModel` → `dreamProvider/dreamModel` → agent 默认。这同时打通了 #9 的「换用非思考模型」出路——此前即便配置了廉价/非思考模型也无法生效。

### 测试
- 用例总数不变（716）；更新 `dream.test.js` / `llm-audit.test.js` 的 `model_id` 断言为配置路由（`deepseek:deepseek-chat`）。

## [0.6.7] - 2026-08-22

### 新增（记忆面板前端增强）
- **记忆删除端点**：新增 `DELETE /api/dsh-mneme/memories`（按 `id` 或 `query` 删除，对齐 `memory_delete` 工具）；`GET`/`PUT /api/dsh-mneme/config` 提供 `autoTagEnabled`/`manualTagEnabled` 读写（partial 更新，默认关）。
- **记忆删除 UI**：目录视图支持选中删除记忆（二次确认 + 本地不可变移除）；新增「编辑模式」开关（读写 `manualTagEnabled`），编辑态删除按钮常显，移动端可删。
- **autoTag 手动开关**：settings 面板新增 autoTag（自动打标签）开关，独立加载 `GET /api/dsh-mneme/config`（不阻塞 profile/rules/commands/vector），saveAutoTag 写 `autoTagEnabled`。
- **记忆页卡片式布局**：中间分类栏（`.mneme-xfilter-bar`）+ 底部三卡片（search/tree/detail，`.mneme-xcards`），替换原横向三栏。

### 修复
- **卡片布局 CRITICAL 括号错位**（子 agent 复核 + 逐层核验）：tree 卡嵌套 months.map 后缺一个关闭 `)`，导致 detail 卡被错误吞进 tree 卡内部（括号总数平衡故语法检查/测试均过，仅渲染时三卡布局错位）。修复：补关 tree 卡 + 去掉补偿性多余括号，核验三卡已平级为 xcards 直接子节点。

### 测试
- 710 → **716** 全绿（新增删除端点 / config 读写 / 目录文件树 / 卡片布局用例）。

## [0.6.6] - 2026-08-20

### 修复
- **kimi-k3 复验 2 项**：autoTag 跳过已打标记忆（不再每轮重复打同一批最新记忆、老记忆饿死；写时与现有 tags 合并，不覆盖人工标签）；`tag:` 搜索的召回统计（touchRecalled）改由 `recordRecall` 门控，面板搜索不再污染遗忘曲线。

### 测试
- 709 → **710** 全绿（新增 autoTag 跳过已打标用例）。

## [0.6.5] - 2026-08-20

### 新增
- **Tag 标签系统**：`#标签` 格式解析（规则 `[a-zA-Z0-9_一-龥-]+`，≤20字符，非法/超长自动丢弃）；autoDream 整理后 LLM 自动打标 1-3 个（fail-safe 保护，`autoTagMaxPerRun=10` 限频）；`tags` 统一落盘至 `entity_attrs`（`attr_key='tags'` JSON）；新增 `tag:` 搜索前缀（支持与关键词、`entity:`、`attr:` 自由组合）；Mirror 视图顶部渲染 `#tag` 标识行；记忆面板集成交互式标签 Chip（点击过滤/添加/移除）；全功能默认 opt-in，同步开放 3 组独立配置。
- **目录视图**：面板新增「目录」视图，按 tag 分组生成一级手风琴文件夹，无标签记忆归入「无标签」兜底组；组内按重要性/时间双降序排列；点击条目直跳详情页；新增 `GET /api/dsh-mneme/directory` 端点输出结构化树。
- **Tag 加权召回**：检索二次重排增强。候选记忆 tags 与 Query 提取 tags（含 `#xxx` 及已知列表）交集 → 基础分 `×1.15`；与 Session 热记忆 tags 交集 → `×1.08`；opt-in 设计（`tagBoostEnabled=false` 默认），支持开关对比调优。

### 修复
- **边界与稳定性**：自动清理空 tag 残留；严格拦截超长 tag；循环 wiki-link 无遍历死循环（读侧纯查询，不递归）。
- **数据同步**：多标签记忆在目录分组、搜索面板与底层 JSON 间的状态一致性校验。

### 测试
- 628 → **709** 全绿（新增 tag-boost 11 + 边界鲁棒性 6 + 版本内集成覆盖）。

> 📌 注：v0.6.2 / v0.6.3 / v0.6.4 为开发代号，功能随本版一并发布。

## [0.6.1] - 2026-08-20

### 新增

- **Wiki-Link 双向链接（笔记化记忆库第一步）**：记忆正文支持 `[[target]]` / `[[显示|target]]` 双括号链接语法，新解析器 `src/parser/wikilink.js` 统一在保存时抽取目标，写入 `entity_relations` 的 `links_to` 关系（新增 `partial` 唯一索引 `(source_memory_id, relation)` 仅对 `links_to` 去重，其余关系保持 append-only 不丢 supersedes 审计）。
- **service 三 API + 保存后异步解析**：`service.getBacklinks(memoryId)` / `service.getForwardLinks(memoryId)` / `service.resolveWikiLink(name)`；记忆保存后经 `enqueue` 串行 fire-and-forget 异步解析链接，不阻塞主保存流程。
- **3 只读 HTTP 端点**：backlinks / forward-links / wikilink-resolve，输出脱敏（不泄漏 source 原文），配套前端 BackLinksPanel React 组件 + 正文 wikilink 渲染。
- **`wikiLinkEnabled` 配置**：默认 `false`（opt-in），开启后才解析/渲染链接，保持旧行为。

### 修复

- **code review 2 项**：全表 UNIQUE 索引改为 `partial` 唯一索引（仅 `links_to`），防老库启动崩溃（存量其他关系撞唯一约束）；`saveRelation` 还原 append-only 语义，不再吞 supersedes 审计。

### 测试

- 628 → **654** 全绿（新增 `test/wiki-link.test.js`：parser 语法/别名/转义 + store partial 索引去重 + service 三 API + 异步解析串行 + 端点脱敏）。

## [0.6.0] - 2026-08-20

### 新增

- **会话生命周期（把会话当存档点）**：新配置 `sessionLifecycleEnabled`（默认 `false`）。开启后，会话被删除/销毁（`session/disposed` 宿主事件）时自动把该会话内出生（`session_id` 溯源）的记忆**软隐藏**——`session_disposed_at` 标记，隐藏于检索/注入/列表/整理，但不删除，随时可恢复。独立 `session_disposed_at` 字段与 `archived`（用户/AI 主动归档）**正交**：restore 只清 disposed 标记，绝不复活用户手动归档的记忆。存量无 `session_id` 的记忆视为全局，永不参与会话清理。默认关闭保持旧行为，销毁会话不影响记忆。
- **store/service 新增接口**：`store.setDisposedBySession(sessionId, disposed)`（幂等，状态守卫 WHERE 只动 IS NULL / IS NOT NULL 行，返回实际翻转行数）、`service.disposeBySession(sessionId)`、`service.restoreBySession(sessionId)`、`service.listBySession(sessionId, { includeDisposed })`（默认隐藏 disposed）。
- **memory_delete 支持描述删除**：`memory_delete` 增加 `query` 参数，可按描述匹配删除，不只靠记忆 ID（PR #16）。
- **事件订阅熔断**：`session/disposed` 事件回调内部异常 catch 住，不抛进 DSH 会话清理流程——用户删个对话不会搞崩插件。

### 修复

- **code-review 4 项（阿里云 kimi-k2.7-code 审查）**：`store.listBySession` 默认过滤 `session_disposed_at` + `service.listBySession` 透传 `includeDisposed`（已隐藏记忆不再从该路径重新暴露）；`toApiList` 条件输出 `disposed` 标记（restore 不再盲操作）；补 `(session_id, session_disposed_at)` 复合索引（置于 addColumn 迁移后，兼容 legacy 库）。

### 测试

- 613 → **628** 全绿（新增会话生命周期 13 例：store 4 例——迁移重启存活/dispose 幂等 round-trip/search+list 排除/searchVector 排除/setDisposedBySession 状态守卫，service 7 例——dispose 只影响该会话/restore 清标记/幂等/未知会话空操作/legacy 全局记忆/restore 不复活手动归档/正交性/listBySession 默认隐藏 + includeDisposed 可见 + DTO 携带 `disposed` 标记；另含 memory_delete `query` 删除 2 例）。

## [0.5.3] - 2026-08-20

### 新增

- **`dreamReasoningEffort` / `sleepReasoningEffort` 支持 `off`**：显式关闭思考。deepseek-v4-flash 等思考型模型即使 `none`（不传字段）也会按默认 thinking 把整个 token 预算烧在推理上，返回空正文（`no json array in llm output`；deepseek harness 实测 `finish_reason:"length"`、content 长度 0、8192 completion = 8192 reasoning）。设 `off` 后 12s / 2075 token 即完成，且 `dreamMaxTokens: 8192` 默认值保持够用。sleep 侧同步支持。

### 修复

- **决策字段名归一化兜底（deepseek harness 实测）**：`extractJsonArray` 后新增 `normalizeDecisions`，把 thinking 模型输出的别名键 / wrapper 对象重写到规范字段——`target_ids` / `targetIds` / `memory_ids` → `ids`、`keep_source` → `keepSource`、`winner_id` → `winner`、`loser_id` → `loser`、`new_title` / `merged_title` → `title`、`consolidation` 作 action 键或 action 值 → `merge` 等；顶层 `{consolidation:[...]}` 等 wrapper 对象自动解包；`ids` 单值字符串包成数组；create 决策的 `type` 字段绝不被误当 action。字段名不听话但语义正确的输出不再整单被拒（实测方案 A 输出 `consolidation`/`target_ids`、方案 B 输出 `targetIds` 均非规范名）。

### 测试

- 603 → **613** 全绿（新增 `test/normalize-decisions.test.js` 归一化 9 例、reasoning-effort `off` 用例）。

## [0.5.2] - 2026-08-20

### 新增

- **记忆溯源 `session_id`**：每条记忆记录出生会话 id——`memory_save` 工具从 `exec.agent.session.id` 取（无会话上下文置 null 不伪造），`autoSummarize` 从 turn/end 钩子的 `session.id` 取；merge 保留原记忆的出生会话（溯源只记出生点，`store.update` 不触碰该字段）。旧库打开自动补列（`addColumn` 幂等迁移，存量数据 session_id 为 null，无迁移成本）。为 v0.6.0 推理路径可视化与兴趣漂移分析攒原材料。

### 测试

- 597 → **603**（新增 `test/provenance.test.js` 6 例：写入/缺省置空/merge 保留原会话/工具路径带与不带 agent/旧库迁移）

## [0.5.1] - 2026-08-20

### 修复

- **热记忆负参数防御**（复验发现）：`createHotMemory` 的 `maxRounds`/`maxTokens` 非正整数/非有限值时 fallback 到默认 5/2000，堵死负数 `maxRounds` 触发的同步死循环（此前插件配置钳制 ≥1 不可达，但导出的公开 API 不设防）
- **#13 修复补全（reranker 侧）**：`reranker.js` 的 `defaultPipelineLoader` 镜像 `env.cacheDir = options.cache_dir`（与 `local-embedder.js` 同款），`rerankProvider=local` + `embedProvider=openai`（默认）场景下断网也能本地加载 tokenizer
- **融合分数钳制 [0,1]**：hybrid 三路召回融合后分数 `clamp` 到 0..1（sort 后 map，不改变排序相对顺序），修复向量+BM25 叠加可突破 1.0 的归一化契约破坏

### 文档

- 根/子 README 配置表补 `hotMemoryEnabled`、`searchSemanticDedupThreshold` 两键（此前 v0.5.0 漏写）
- 测试 593 → **597**（新增负参数边界 / 融合 clamp / cache_dir 镜像用例）

## [0.5.0] - 2026-08-19

### 新增

- **主区「记忆库」视图（conversation.view 插槽），取代侧边栏抽屉**：记忆功能全部收进主内容区全宽 tab，与「对话 / Trajectory」并列。侧边栏底部「记忆」入口点击后直接激活该 tab，不再弹出抽屉（tab 激活通过会话头部的 tab 按钮触发——框架的 setView 是 conversation 包私有 API，DOM tab click 是插件可用的稳定路径）。
  - **三个子视图**：「记忆」（三栏浏览）/「图谱」（实体网络）/「设置」（画像、规则、指令、向量配置，限宽居中），由页面顶部的子 tab 行切换——active 态为宿主同款「文字变主题蓝 + 底部下划线」。
  - **三栏布局**：左栏分类树（类型 + 计数，客户端过滤）；中栏时间树（按月 → 日两级分组、倒序，月份可折叠，条目带时间点）；右栏详情（标题、类型 · 重要性、来源、创建/更新时间、标签、**全文不截断**展示、「复制全文」）。月份/日期格式走宿主 locale。
  - **语义搜索内嵌**：向量服务启用时工具栏出现「语义」开关，开启后搜索走服务端向量召回（防抖 250ms），关闭则客户端标题/内容过滤；`entity:` 前缀语法保留，出现「在图谱中查看」跳转。
  - **图谱 ↔ 记忆互跳**：图谱详情侧的关联记忆条目可点击、记忆边的「来源记忆」按钮按 memory_id 直跳，落回三栏视图时自动重置过滤并定位选中目标。
  - **设计系统对齐**：页面画布平铺宿主 `bg-layer-1`，栏间用细边框分隔（无大圆角外框、无胶囊 chip），active/交互态走 `--dsw-alias-*` token，观感与宿主原生视图一致。
  - **数据零新增**：复用 `GET /api/dsh-mneme/list?limit=500`，一次拉取全量在客户端分组过滤。
- **记忆图谱可视化（P1）**：图谱子视图输入实体名，加载以该实体为中心的关联网络。
  - **服务端 ego-graph API**：`GET /api/dsh-mneme/semantic/graph/ego?entity=<name>&depth=1|2`，从根实体 BFS 层级遍历实体关系网络，返回节点（含 `distance` 跳数）、边及根实体信息；`limit` 防大图失控，实体不存在返回 404。配套 `GET /semantic/graph/entity-attrs` 查实体属性。两个端点均为只读，不触碰写入路径。
  - **前端零依赖 SVG 力导向图**：因 DSH 插件运行时无法 require 第三方库（vis-network 等不可用），图布局为纯手写物理模拟——节点两两斥力 + 边弹簧拉力 + 向心引力，速度衰减 0.85，300 帧或能量 < 0.4 后自动停帧。节点按类型着色、按提及次数定半径，支持节点拖拽（拖拽与点击以位移阈值区分）、点节点看属性与相关记忆、点边看关系详情并可跳回来源记忆。深度 1/2 一键切换。
- **图谱入口图标为自绘节点连线 SVG**：primitives 图标库无网络/图谱类图标，其分享样式图标易被误解为分享功能，故自绘 16px 三节点连线图标（GraphNodesIcon，currentColor 跟随主题）。
- **召回率优化（三路召回融合）**：
  - **BM25 稀疏向量第三路召回（`src/search/bm25.js`）**：与向量召回、FTS5/LIKE 关键词并列的第三路——ASCII 词元 + CJK bigram 分词、IDF 加权打分（归一化 [0,1]），专有名词、ID、代码片段等散词查询不再依赖子串命中。融合规则：未召回的行按 `0.3×BM25分` 回填；仅向量召回的行获得词法加分；LIKE 关键词已命中的行不叠分（子串命中必然包含查询词元，叠分等于重复计算词法证据）。`bm25SearchEnabled` 可整体关闭。
  - **自适应阈值（`src/search/adaptive.js`）**：取代固定 `0.65` 截断——`entity:`/`attr:` 前缀放宽至 0.5，短查询（<5 字符）收紧至 0.7，长查询（>50）放宽至 0.6，候选头部 Top1/Top5 分差 > 0.3 时放宽至 0.5 让尾部进入 Rerank。抓取阶段以最宽松分支下限执行、终cut按实际分布计算；显式传入 `threshold` 或 `adaptiveThresholdEnabled=false` 时完全走旧行为。
  - **会话级短期热记忆（`src/hot-memory.js`）**：与长期记忆库分离的会话内热上下文——最近 N 轮对话（默认 5，`hotMemoryRounds`）按 token 预算（默认 2000，`hotMemoryMaxTokens`）滚动截断，每次渲染从会话事件日志无状态重建，不落库。`hotMemoryEnabled` 为总开关（默认开，关闭后热记忆块不再注入）。注入顺序为「短期上下文 → 长期记忆召回 → 摘要」，热记忆块置于 memory 上下文块头部（不新增独立 context，系统提示装配保持两块稳定）。
- **部署优化（注入侧）**：
  - **上下文压缩注入**：sleep 降权记忆带 `_full_content` 时注入其摘要原文，不再对已压缩内容二次截断；普通长内容维持 300 字硬截断。
  - **选择性注入（主题匹配）**：query 向量可用时（异步预取缓存），注入候选按与当前查询的主题相似度重排，替代固定规则序；`selectiveInjectEnabled` 可关。
  - **搜索时语义去重（激进选项）**：`searchSemanticDedup=true` 显式开启后，合并候选按 embedding 余弦相似度贪心去重（阈值由 `searchSemanticDedupThreshold` 控制，默认 0.95），近重复行在 Rerank 前被丢弃，不等待 autoDream 合并。默认关闭——小模型可能误折叠语义相近但内容不同的记忆；keyword 纯文本模式永不参与。
- **评测体系（`scripts/benchmark-recall.js`）**：标准查询集驱动的召回基准——每用例给出期望命中 id，计算 Recall@5 与 MRR，`legacy`（三特性全关）与 `fused`（默认配置）双跑对比，可重复验证三路融合的召回增益。

### 修复

- **Issue #13：本地嵌入模型离线加载仍发远程请求**：`local-embedder` 的 `defaultPipelineLoader` 此前未设置 `env.cacheDir`，导致 transformers.js 在 tokenizer 元数据预检阶段绕过本地缓存直接请求 HF 远端。现在当 `cache_dir` 配置存在时同步写入 `env.cacheDir`，模型与 tokenizer 元数据全部走本地缓存，断网环境可完整加载。

### 测试

- 593 全绿：新增 `test/graph-api.test.js` 7 例（路由注册 / BFS 深度边界 / 孤岛节点 / 实体不存在 404 / limit 截断 / 100+ 节点 2 跳 < 50ms 性能）；client 侧重构断言（conversation.view 注册与稳定 entry id / 图标语义约束 / 无抽屉回归 / 子视图与图谱互跳链路 / entity: 语法 / 三栏结构 / 宿主设计 token 对齐）；召回优化新增 `test/search-fusion.test.js`（分词 / BM25 索引与 IDF / 自适应阈值分支）、`test/hot-memory.test.js`（热记忆轮次与 token 预算 / 三路融合散词召回 / 语义去重开与关 / 选择性注入重排）、`test/benchmark.test.js`（基准双配置运行 / fused 不劣于 legacy / 用例集覆盖散词场景）。

## [0.4.7] - 2026-08-19

### 修复

- **schema 迁移幂等化，修复并发 createStore 竞态**：并发打开同一 db 时 `PRAGMA table_info` 检查与 ALTER 非原子，可能重复 `ADD COLUMN` 报 `duplicate column name`（v0.4.6 CI peer 并发测试暴露）。改用 `addColumn` helper——检查 + try/catch 吞掉 duplicate 竞态，12 处迁移统一收口。

## [0.4.6] - 2026-08-19

### 修复

- **向量链路三连修（Bug1/2/3）**：
  - **embedSingle 适配（Bug1）**：向量链路统一走 `embedSingle`，消除 embed / embedSingle 不一致导致的静默跳过。
  - **存量自动回填（Bug2）**：新增 `autoReindexOnBoot`（默认 `true`）——向量 API 已配置且存量记忆缺 embedding 时，启动后延迟后台按批次限速自动重建索引；设为 `false` 可保持仅手动重建。
  - **vector_meta 元数据（Bug3）**：向量索引写入时记录模型/维度等元数据，`getStats` 可报告已嵌入/总数与模型信息。
- **注入语义召回优先（Bug4，`hybridInject` 默认 `true`）**：`injectCandidates` 带非空 query 时先走向量索引语义召回候选，再回退规则筛选补足/去重；query 向量异步预取 + 有界缓存（cap 8），系统提示渲染保持同步。空 query / 无向量时行为与旧版一致。
- **同标题追加（Bug5）**：同一标题再次写入不再覆盖，追加到 `content_history`，保留演进轨迹。
- **注入长度上限（Bug6）**：注入记忆块设双层预算——单条 content 截断 300 字（尾部 `…`），整块上限 1500 字；超预算条目塌缩为仅标题，注入上下文不会被长记忆撑爆。
- **记忆质量过滤（Bug7，`memoryQualityFilter` 默认开）**：写库前按启发式打分 0-100——元记忆词汇 / 自指类型标签 / 内容过短 / 重复度高 / 与近期记忆近似重复扣分。≥60 正常存储；30-60 降权（注入排序按 `importance × quality/100`）；<30 归档并标记 `low_quality`（显式搜索仍可召回，只是永不自动注入）。纯函数实现，无 I/O 可独立单测。
- **LLM 消耗审计（Bug8，`llmAudit` 默认开）**：每次后台 LLM 调用（autoDream 整理 + 摘要、autoSummarize 压缩）写入 `llm_audit_logs` 表——tokens / duration / status / source；失败记 `status=error` 不阻塞功能；`retentionDays`（默认 90）启动时清理超期行。新增只读 API：`/api/dsh-mneme/semantic/llm-audit`（分页 + source 过滤）与 `/llm-audit/stats`（近 N 天按 source 汇总预算）。

### 测试

- 553 全绿（新增 `test/quality-filter.test.js`：打分信号 / 阈值分档 / 降权排序；`test/llm-audit.test.js`：埋点 / 统计 / 保留期清理 / API）。

## [0.4.5] - 2026-08-19

### 新增

- **epistemic trust 记忆可信度（`trustEpistemicWeighting`，默认关闭）**：记忆按来源可信度分级——`observation`（观察/实测，可信最高）> `inferred`（推断）> `subjective`（主观/猜测）。开启后影响四类行为：检索排序优先高可信记忆、注入时对 observation 记忆标注 `[verified]`、dream 合并（merge keepSource）与冲突消解（conflict winner）自动偏向高可信一方。关闭时 `epistemic_status` 仍会随保存推断并落库，但不参与任何行为决策，完全向后兼容。
- **recall eval 检索评估（`evalPersistTestResults`，默认关闭）**：`evaluateRetrieval` 支持将检索评估快照（precision / recall / mrr 等）持久化到独立的 `recall_evals` 表。默认关闭时评估结果仅返回给调用方、不落库；开启后评估快照写入 `recall_evals`。生产路径 `searchMemories` 的审计始终走 `recall_runs`，**无条件不触碰** `recall_evals`，评估与线上数据严格隔离。

### 测试

- 518 全绿（新增 `test/epistemic.test.js`：可信度优先级/合并/冲突/inject 标记；`test/recall-evals.test.js`：评估落库 opt-in 与生产隔离）。

## [0.4.4] - 2026-08-18

### 修复

- **autoDream 决策覆盖全量拒绝（issue #9 方案C）**：大记忆量下 `validateDecisions` 要求 snapshot 每条记忆都被决策 claim，LLM 漏报即整单拒绝（636 记忆 → 677 errors、applied=0）。本次三件套修复：
  - **滑动窗口**：新增 `dreamMaxSnapshotSize`（默认 `200`），autoDream 每次只对最近 N 条记忆做 consolidation（按 `updated_at` 倒序截断），窗口外旧记忆不进 snapshot，从源头控制 LLM 输入规模。
  - **隐式 keep**：新增 `dreamImplicitKeep`（默认 `true`），LLM 未提及的 snapshot 记忆自动补 `{action:"keep"}`，不再"未覆盖即全拒"；设为 `false` 可恢复严格全量校验。
  - **覆盖率下限**：新增 `dreamMinExplicitCoverage`（默认 `0.5`），显式决策覆盖比例低于阈值时整单拒绝，防止被截断的残缺输出被静默应用。
- **固定决策 JSON schema**：`CONSOLIDATION_PROMPT` 显式写死 `action`/`ids`/`winner`/`loser` 字段（winner/loser 为单字符串 id），并禁止同一 id 跨决策重复 claim——提升 kimi 等模型输出合规率（本地真实 LLM 复验：qwen3-coder-plus / kimi-k2.7-code 成功轮均 applied=142、input_count=200、零 677 errors）。
- **代码审查加固**（kimi-k3 审查 + 本地真实 LLM 复验）：`dreamImplicitKeep` 透传到 `validateDecisions`（false 严格模式真正生效）；失败路径不再向入参追加 keep；`CONSOLIDATION_PROMPT` 消除"每条必须出现"与"未提及自动保留"的自相矛盾。

### 测试

- 487 全绿（新增：650 记忆滑动窗口/隐式 keep 回归、低覆盖拒单、覆盖率达标补 keep、runDream 级 `dreamImplicitKeep:false` 严格模式端到端、滑动窗口成员正确性、prompt 决策 schema 约束）。

## [0.4.3] - 2026-08-18

### 修复

- **autoDream 思考型模型正文为空（issue #9）**：大记忆量 + 思考型模型时，streamText 只收 `text-delta`，模型把 token 预算全花在 reasoning 上导致正文为空（`no json array in llm output`）。本次双管齐下：
  - **方案 B（放宽上限）**：`dreamMaxTokens` 上限由 `32768` 放宽至 `131072`，大记忆量决策清单/摘要不再被截断。默认仍为 `4096`，行为不变。
  - **方案 A（推理强度透传）**：新增 `dreamReasoningEffort`（`low` / `medium` / `high` / `none`，默认 `none`），透传到 dream 两次 LLM 调用；sleep 侧新增 `sleepReasoningEffort`，同样透传到冲突消解 / 模式发现两处调用。`none` 时不传该字段，完全沿用模型默认，向后兼容。

## [0.4.2] - 2026-08-18

### 新增

- **autoSummarize 支持自定义模型**：新增 `summarizeProvider` / `summarizeModel` 配置项，可指定独立模型用于会话摘要提取。空字符串时保持原有行为（使用当前会话模型）。推荐使用轻量模型（如 qwen3.6-plus）以节省主模型 token 消耗。（#8, @lqs50）

## [0.3.9] - 2026-08-17

### 核心修复（社区审计反馈）

- **A. 事务原子性收敛**：`compareAndUpdate` 的 CAS 更新与 `generation` 递增现由 `runAtomically` 封装至单一数据库事务。CAS miss 不再递增 generation，彻底消除崩溃后 `DB=CAS-New / mirror=Old / dirty=false` 且无债务的状态分裂窗口。
- **B. 降级状态透传**：mirror 状态写入失败时 `service.update` / `compareAndUpdate` 不再返回静默成功。失败时附加 `_mirror` 属性 `{status: 'degraded', error}`，上层可感知底层存储降级。
- **D. 逐 type 物理终态结算**：修复 project 文件已提交、decision 失败时两 type 被批量标 failed 的缺陷。`mirror.sync` 现逐 type 返回结果，`syncMirror` 依据实际落盘状态将各 type 独立持久化为 committed / failed。
- **F. Generation 强整数校验与脏值拦截**：`setMirrorState` 用 `Number.isInteger` fail-closed；SQL 层新增 `CHECK generation = CAST(generation AS INTEGER)`；迁移逻辑扫描历史遗留的 `-7 / 1.5` 等非整数脏值并抛错阻断，杜绝静默沿用。

### 基础设施与契约对齐

- **并发初始化优化**：`PRAGMA busy_timeout` 严格先于 `PRAGMA journal_mode=WAL` 执行，消除 8 进程并发初始化的 `database is locked`。
- **E2E 契约对齐**：断言对齐 7 个模型工具 / 9 条 exact 路由（prefix fallback 不计入）。
- **回归测试**：450/450 全绿（此前 446/447 有 1 个并发失败）。

## [0.3.8]

- audit peer 复验 6 项运行时阻断全部修复。
- desired generation 同事务原子递增（崩溃窗口不再静默跳过）。
- 逐 type committed / failed / pending 回执，健康端点区分 ok / degraded / unknown。
- generation 上界 / 负数 CHECK。
