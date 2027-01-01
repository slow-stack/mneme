# 目录归属：哪个目录是什么（#278）

> 先记住这一句，它防的是本项目真实发生过的事故（#278：把模型缓存当成了记忆库）——
>
> **记忆数据默认在 `~/.mneme/memory`（老用户仍在 `~/.dsh/memory`），模型与运行时缓存默认在 `~/.mneme/{models,runtime}`（老的 `~/.dsh/mneme` 存在就继续用），CLI 连接配置在 `~/.dsh-mneme`。这几个名字像、位置也近的目录互不相干。**

本文是落盘面的总账：每个目录是什么、谁拥有（人改还是机器写）、删了会怎样。它是**代码的投影，不是愿望清单**——每个条目都标了出处文件，改动写盘面的 PR 顺手核对本表；发现文档与代码不一致，以代码为准并回来改这里。单个子系统的细节仍归各自的域文档。

## 速查总表

| 根目录 | 是什么 | 谁拥有 | 全删会怎样 |
|---|---|---|---|
| `~/.mneme/memory`（`memoryDir` 默认值；老 `~/.dsh/memory` 有库时仍用它，两边都有库按体积判，见下节） | **记忆库本体**：SQLite 正本 + 镜像 md + 各类本地状态 | mneme 机器写；镜像 md 预期人改 | 见 [§ 记忆库](#记忆库-memorydir) |
| `~/.mneme/{runtime,models}`（旧 `~/.dsh/mneme` 存在就继续用；那个「旧」的位置跟着 `DSH_HOME` 走，不写死 `~/.dsh`） | **自管运行时**（transformers + onnxruntime 闭包）与**本地模型缓存**——不是记忆库 | mneme 机器所有 | 可整目录删掉重来（这正是把它挂在家目录下的设计原意，`src/runtime/layout.js`） |
| `~/.dsh-mneme` | `dsh-mneme` CLI / MCP 的连接配置（`cli.json`：url + token） | 用户 | 删了重新 `dsh-mneme config set` 一次 |
| `~/.dsh`（其余部分） | DSH 宿主的地盘：`sessions/`、`profiles/`、`skills/` 等 | 宿主 | 插件只读 `sessions/` 与 skills 目录，从不写 |
| `<项目>/.mneme/`、`<项目>/.chorography/` | 住用户仓库里的点目录（工作流、仓库地志），随 git 走 | 混合（见 [§ 用户仓库里的点目录](#用户仓库里的点目录)） | 按 git 规矩来 |
| `<os.tmpdir()>/mneme-choro-t1-*` | chorography T1 子进程的临时 overlay | mneme，用完即删 | 无关紧要 |

## 记忆库 `<memoryDir>`

三种情形决定这个目录**到底是哪一个**（`src/paths.js` 的 `resolveMemoryDir()`）：老 `~/.dsh/memory` 有 `memory.db`、新家没有 → 用老的（一行 info，可迁可不迁）；两边都有库 → **按体积判**，新库不足旧库 10% 就认作误建（有人在 `MNEME_HOME` 下跑了一次 standalone 或测试，长出一个空库），继续用旧库并 `warn` 出两个路径与各自体积——不静默搬家，因为「已经迁完」和「不小心建了一个」在目录形状上完全一样，只能靠体积分；体积相当或更大才认作已迁完。真迁过库的人若被误判，显式设 `MNEME_MEMORY_DIR` 或 `memoryDir` 即可绕过判定。这条告警由宿主入口与 daemon 入口共用同一份文案（`src/index.js` / `src/serve.js`），**不删任何一个库**。

除「用户仓库里的点目录」与「重运行时」两类例外，mneme 的一切本地状态都宿在 `memoryDir` 下——宿主挂载入口与独立 daemon 都会展开前导 `~` 并在启动时建目录（`src/index.js` / `src/serve.js`），全部路径配置键见 [§ 路径配置键](#路径配置键一张表)。这不是随意的堆放：写盘纪律是**「删掉插件的目录就回滚干净」**（`src/diary/dir.js`、`src/candidates.js`、`src/pipeline-observations.js` 三处注释同一条纪律）——记忆库不在了，用户的仓库里不该留下任何 mneme 的痕迹。

| 落点 | 内容 | 拥有者 | 出处与备注 |
|---|---|---|---|
| `memory.db`（+ `-wal` / `-shm`） | **唯一正本**：记忆行、实体三表、dream_runs / recall_runs / 审计表、`user_settings` 等 kv | 机器；**绝不手改** | `src/store.js` |
| `*.md`（十个，见下） | 磁盘镜像，按 type 一文件 | 机器写、**人可改**（`documents.md` 例外：只读） | `src/mirror.js`（`TYPE_FILE`）；**在 memoryDir 根上平铺，没有 `mirror/` 子目录** |
| `candidates/<项目键>/cand-*.json` | M.O. 绕行候选（草稿层） | 机器 | `src/candidates.js`；「候选层跟 memoryDir 一样是本地状态，不是仓库内容」——升格进仓库要人批 |
| `proposals/<项目键>/nudge-*.json` | 模式挖掘提议（比定稿松一档） | 机器 | `src/pipeline-nudge.js`；人的 counterfactual verdict 是唯一升格闸门 |
| `observations/<项目键>/<工作流id>.jsonl` | 观察旁挂（append-only 账本） | 机器 | `src/pipeline-observations.js`；只记 `{key, count, flags}`，**命令原文拒绝入内** |
| `diaries/<项目键>/YYYY-MM-DD.md` | 日记正文 | 用户的话，机器代笔 | `src/diary/dir.js` + `compose.js`；同目录 `runs.jsonl` 是「今天为什么没有日记」的审计账本 |
| `diaries/state.json` | 桶账本（桶键 → 项目根 / agent / chatId） | 机器 | `src/diary/compose.js`；面板日记本清单靠它反查项目 |
| `documents/`（+ `index.md`） | document 型记忆的 managed 落盘目录 | `index.md` 机器所有（删掉重启即逐字节重建，`src/document-index.js`）；**目录里其余文件 agent 所有，mneme 对正文零读零写零改** | `src/document.js`；`documentDir` 可改 |
| `../media/onebot/qq-inbox*.jsonl`（邻座） | QQ 收件箱，日记素材 | **外部**（onebot 写）；插件只读 | `src/diary/qq-inbox.js`；`diaryInboxDir` 可改，推出不来就报错、绝不猜别的位置 |

镜像的十个文件名（`src/mirror.js` 的 `TYPE_FILE`）：`preferences.md`、`projects.md`、`decisions.md`、`history.md`、`summary.md`、`pitfalls.md`、`constraints.md`、`rejected-solutions.md`、`patterns.md`、`documents.md`。它是**唯一预期用户手改的落点**：手改在每次镜像同步时经 `mirror-digest` 三方合并写回库（人改赢）；`documents.md` 是 document 型的只读指针视图，没有可编辑正文，手改一律被下次同步覆盖。

**别把 memoryDir 放进宿主的 profile 目录**：profile 被清理或迁移时记忆库会连带丢失（#218 的真实事故）。命中 profile 作用域时启动会告警（`src/index.js`，启发式边界见 `src/placement.js`）——只提示、不搬库。

## 运行时与模型缓存 `~/.mneme/{runtime,models}`（不是记忆库）

这里只有两样东西，全部机器所有、**可以整目录删掉重来**——`src/runtime/layout.js` 的注释原文就是「便于用户整个删掉重来」：

| 落点 | 内容 | 出处与备注 |
|---|---|---|
| `runtime/<payloadId>/` | 自管运行时：`mneme-runtime.json` 清单 + 扁平 `node_modules/` 依赖闭包（transformers + onnxruntime + sharp） | `src/runtime/{layout,adopt,download,loader}.js`；payloadId 形如 `transformers-<版本>-node-<平台>-<架构>`；存在理由是把约 200MB 的原生闭包挪出宿主 profile 的共用依赖图（#131）。daemon 可用 `DSH_MNEME_RUNTIME_DIR` 改 |
| `models/<org>/<model>/` | 本地模型缓存（embedder / reranker / verify 三方共用同一份，唯一字面量在 `defaultModelCacheDir`） | `src/local-embedder.js`；`embedModelCacheDir` 可改（[LOCAL_MODEL.md](LOCAL_MODEL.md)） |
| `models/.mneme-partial/` | 断点续传的分片暂存 | `src/runtime/model-fetch.js`（#194）；装完即清 |

细节与排障见 [LOCAL_MODEL.md](LOCAL_MODEL.md)（收编、校验、镜像源）。

## 用户仓库里的点目录

这些目录长在用户项目里、随 git 提交——「能 PR、能 review、能整版回退」是它们不住记忆库的理由（`src/pipeline.js`）：

| 落点 | 内容 | 拥有者 |
|---|---|---|
| `<项目>/.mneme/pipelines/*.json` | M.O. 项目层工作流 | **人写**；机器只补 `status:"draft"` 的新文件、绝不覆盖已有文件（`src/pipeline-nudge.js`：「已经在人手里的文件不能被机器改写」） |
| `<项目>/.mneme/pipelines/<id>.runs.jsonl` | 工作流运行账本 | 机器（`src/pipeline-runs.js`；与手写 json 分开是为了人改不被账本淹没） |
| `<项目>/.chorography/` | 仓库地志：`plan.yaml`（用户所有，**机器只读**）、`index.md`、`modules/`、`evidence/`、`state.json`（机器产物，可重跑 T0/T1 再生成） | 混合；写路径被机械断言钉在 `.chorography/` 内——T0 是 `assertInsideChoro`（`src/wiki/t0.js`），T1 复用同一语义、越界抛 `write-outside-chorography` 拒收（`src/wiki/t1.js`） |
| `<项目>/diary/` | 日记导出（用户在面板点「存到这个项目」才出现；复制不移动） | 用户 |

包内 `pipelines/` 是工作流的全局兜底层，**发布包里今天没有它**（目录为空即不进包）——「一条工作流该不该跨项目用，得是一个人说出来的动作」。

只读扫描（插件只读不写）：`.git`、`.github/workflows/`、`README*` / `CONTRIBUTING*`、`package.json`（冷启动 `src/bootstrap.js`）；`.dsh/skills/`、`.agents/skills/`（能力发现 `src/capabilities.js`）。仓库扫描刻意跳过一切点目录——里面常是提问原文、调试快照与第三方工具缓存（`src/wiki/scan.js`）。

## 宿主侧只读输入 `~/.dsh`

- `<DSH_HOME>/sessions/<工作区桶>/session*.jsonl.zstd`——会话转录，宿主写、插件只读（`src/session-usage.js`；`DSH_HOME` 环境变量推导，**仓库里出现盘符是红线**）。蒸馏、M.O. 挖掘与日记素材都从这里来。
- `~/.dsh` 这个目录本身可能只是 `mkdirSync(memoryDir)` 的副作用产物——默认配置下建 `~/.dsh/memory` 时顺带建的。

## CLI 配置、临时文件与包内只读资源

- `~/.dsh-mneme/cli.json`——`dsh-mneme config set` 写、CLI 与 MCP server 读（`bin/cli.mjs`；MCP 本身不写任何文件）。**它与 `~/.dsh/mneme` 无关**，差一个斜杠。
- `<os.tmpdir()>/mneme-choro-t1-*/`——T1 子进程的临时 overlay，跑完即删（`src/wiki/t1.js`）。
- 原子写会产生与目标同目录的 `<目标>.tmp-<pid>-<rand>` 兄弟文件，崩溃时自清（`writeFileAtomic`）。
- 分享包**没有固定目录**：`dsh-mneme share --out <path>` 由人指定落点（`bin/cli.mjs`）。
- 包内只读资源：`runtime-manifest.json`（下载清单）、`locale/`（宿主面板注入槽）、`assets/icon.png`（插件列表图标，256×256 RGBA）。daemon 无 pid / socket / 日志文件——HTTP 是 TCP，审计都在 `memory.db` 里。

## 删了会怎样

| 对象 | 能否安全删 | 后果 |
|---|---|---|
| `memory.db` | **不能** | 记忆正本，不可重建；备份就备份它（冷备整文件，含 `-wal` 时先停写） |
| 镜像 `*.md` | 能，但先想一下 | 下次同步从库重建；**尚未合并进库的手改会随文件一起丢**——有未合并编辑时先让它同步一次 |
| `documents/index.md` | 能 | 启动自愈，逐字节重建 |
| `candidates/` `proposals/` `observations/` | 能 | 草稿与 M.O. 证据没了，库与检索不受影响 |
| `diaries/` | **不能** | 那是用户自己的日记，任何地方都没有第二份；库里的 document 指针行会悬空 |
| `documents/` 里 agent 的文件 | mneme 不管 | 管线对正文零读零写；注册后再没有任何地方读它，删了也没有检测点——指针行悬空而已 |
| `~/.mneme/{runtime,models}`（或遗留的 `~/.dsh/mneme`）整目录 | 能 | 重启后按需重下 / 重收编，代价是时间与流量 |
| `.mneme/` `.chorography/` | 按 git 规矩 | 机器产物可重跑再生成；`plan.yaml` 别随手删——删了就是回默认启发式 |
| `~/.dsh/sessions/` | 不归插件管 | 宿主的数据，别以插件的名义动它 |

## 路径配置键（一张表）

| 键 | 默认（空串语义） | `~` 展开 | 出处 |
|---|---|---|---|
| `memoryDir` | 空 | 展开 | `src/config.js`、`src/paths.js`、`src/index.js` |
| `documentDir` | `<memoryDir>/documents/` | 展开；相对路径落 memoryDir 下 | `src/document.js`（#296） |
| `diaryDir` | `<memoryDir>/diaries/` | 展开；相对路径落 memoryDir 下 | `src/diary/dir.js` |
| `diaryInboxDir` | `<memoryDir>/../media/onebot` | 展开 | `src/diary/qq-inbox.js` |
| `embedModelCacheDir` | 空 | **不展开，指别处写绝对路径** | `src/local-embedder.js`、`src/paths.js` |
| `runtimeDir` | 空（daemon 另认 `MNEME_RUNTIME_DIR`，兼容 `DSH_MNEME_RUNTIME_DIR`） | **不展开** | `src/runtime/layout.js`、`src/paths.js` |
| `runtimeTarballDir` | 空 = 不启用离线取件 | 不展开 | `src/runtime/download.js` |

全键语义见 [CONFIGURATION.md](CONFIGURATION.md)。

## 机器可读声明 `dsh.dataDirs`（#846）

`package.json` 的 `dsh.dataDirsVersion: 3` + `dsh.dataDirs` 用协议 v3 自述上表这些落盘位置，让宿主备份 / 导出工具不执行插件代码也能知道 mneme 占了哪些目录。字段语义以 `dsh-data-dirs` 的 `SPECIFICATION.zh-CN.md` 为准；这里只记 mneme 自己的声明口径与覆盖边界。

| 区域 `id` | 解析后的位置 | `role` / 备份 | 其它 |
|---|---|---|---|
| `mneme-home` | `MNEME_HOME`（其次 `DSH_MNEME_HOME`）→ 否则 `~/.mneme` | `cache`，显式 `backup: "skip"`：纯容器，自身不收 | `children` 挂下面三个子区域；`allowOutsideHome` |
| `mneme-memory` | `MNEME_MEMORY_DIR`（其次 `DSH_MNEME_MEMORY_DIR`）→ `memoryDir` 设置 → 否则随父的 `memory` | `assets`，进备份 | `consistency: "sqlite-wal"`；`allowOutsideHome`；不设任何 `exclude`：索引与原子写临时文件都随区域进备份，原因见下 |
| `mneme-runtime` | `MNEME_RUNTIME_DIR`（其次 `DSH_MNEME_RUNTIME_DIR`）→ 否则随父的 `runtime` | `cache`，不进备份 | `allowOutsideHome` |
| `mneme-models` | 随父的 `models` | `cache`，不进备份 | 无独立配置键 |
| `mneme-legacy-memory` | `root: "dshHome"`，`$DSH_HOME/memory`（默认 `~/.dsh/memory`） | `assets`，进备份 | 同主库：`sqlite-wal`、不设任何 `exclude`（索引与临时文件都随备份） |
| `mneme-legacy-runtime` | `root: "dshHome"`，`$DSH_HOME/mneme/runtime` | `cache`，不进备份 | 旧缓存存在时实际使用的位置 |
| `mneme-legacy-models` | `root: "dshHome"`，`$DSH_HOME/mneme/models` | `cache`，不进备份 | 同上 |

位置随父、策略独立：父区域是跳过备份的容器，不会把子区域一起跳过；`mneme-memory` / `mneme-runtime` 通过环境变量或设置解析到 `.mneme/` 之外时，靠 `allowOutsideHome` + 手写 `id` 作为独立区域生效。新旧两套缓存都声明，是因为 `src/paths.js` 的 `resolveRuntimeDir` / `resolveModelCacheDir` 在旧目录存在时优先用旧目录、否则用新家；不存在的那条会被收集器静默跳过（两者都可重建，不进备份）。

**为什么不设任何 `exclude`：索引与原子写临时文件都随区域进备份**：协议只支持静态的目录与文件名 glob 排除规则，无法判断同一个文件名此刻是机器产物还是用户正文；把任何一类产物写进排除规则，都可能静默漏掉用户数据，因此两处记忆库区域都完全删掉了 `exclude` 字段。

- **索引不排除**：机器索引的位置由 `documentDir` 决定，不是固定路径。`resolveDocumentDir(memoryDir, documentDir)`（`src/document.js`）在配置为空时把 managed 目录落到 `<memoryDir>/documents/`，所以默认情况下机器索引是 `<memoryDir>/documents/index.md`；但用户配置 `documentDir: "managed"`（或任何相对子目录）时，managed 目录变成 `<memoryDir>/<documentDir>/`，机器索引移到 `managed/index.md` 等位置，而 `<memoryDir>/documents/index.md` 不再被 `document-index.js` 写入，完全可能是 agent 交付的用户正文。索引 `<documentDir>/index.md` 本身是 `document` 指针行的只读视图、可从数据库重建，即使随备份多带一份也不丢数据；把它排除则可能在改过 `documentDir` 后漏掉同名用户正文。因此 `documents/index.md` 不被任何声明规则排除。
- **原子写临时文件也不排除**：`writeFileAtomic` 产生的 `*.tmp-*` 是同目录的 `<目标>.tmp-<pid>-<rand>` 半成品兄弟文件（`src/pipeline-nudge.js:1229`），崩溃残留最多让备份多带一个无害的临时文件，不会丢数据。反过来，排除 `*.tmp-*` 仍会按文件名 glob 误伤用户正文：`registerDocument`（`src/document.js`）登记文档时不限制文件名，区域内用户正文若叫 `report.tmp-final`，恢复时就会因这条静态规则被静默丢掉。先前版本曾保留 `*.tmp-*` 排除并只在文档提醒另行备份，但那仍把真实数据丢失风险留在声明里，所以现在改为不设任何排除。
- **改回静态排除的后果**：若重新加回 `*.tmp-*`，`report.tmp-final` 这类用户正文会被排除在备份之外；若重新加回 `documents/index.md`，配置 `documentDir: "managed"` 等值时该路径下的用户正文会被排除。备份多带可重建的索引或无害的临时文件没有损失，漏掉用户正文才是真损失，所以静态排除规则一个都不保留。

**声明覆盖不到的地方（协议表达不了，不是写漏了）**：

1. **`memoryDir` 设置与环境变量同时指向不同目录**：v3 规定 `env` > `resolve.fromSetting`，而 `resolveMemoryDir` 先看配置再看环境变量。两处都设且不同时，声明报的是环境变量目录，mneme 实际读的是 `memoryDir`。只设一处，或让两处指向同一个目录。
2. **相对路径**：协议把 `env` / `fromSetting` 里的相对值相对用户主目录解析；mneme 的 `expandHome` 对相对值原样返回，实际落在进程 cwd 下。声明只在绝对路径或 `~/` 开头时与实现对齐。
3. **`runtimeDir` / `embedModelCacheDir` 配置**：宿主插件用这两个键覆盖运行时与模型缓存位置，本次没有为它们写 `resolve.fromSetting`（v3 能读单层设置键，但 `runtimeDir` 与 `MNEME_RUNTIME_DIR` 的口径互相牵扯，见下）。另 `runtimeDir` 的 `MNEME_RUNTIME_DIR` 只在独立 daemon（`src/serve.js`）里读；宿主进程即使看到这个环境变量也只认配置或默认值——声明里的 `mneme-runtime.env` 跟的是 daemon 口径，daemon 与宿主同时跑且配置不同时，一份声明只能跟其中一个。
4. **`documentDir` / `diaryDir`**：`documentDir` 为空（默认）时落在 `<memoryDir>/documents/`；非空时由 `resolveDocumentDir`（`src/document.js`）解析：`~/…` 展开到 home，绝对路径归一化后原样使用，相对值执行 `resolve(memoryDir, raw)`（所以 `../outside` 这类值会解析到 `memoryDir` 外）。只有解析后仍在 `memoryDir` 内的目录才随 `mneme-memory` 一并备份；指到 `memoryDir` 外时未单独声明，需要另行备份。机器索引是 `<解析后的 documentDir>/index.md`、路径随配置变化；声明不设任何 `exclude`（见上段），索引与原子写临时文件都随区域进备份，不会因静态排除规则漏掉 `documents/index.md`、`report.tmp-final` 这类用户正文。`diaryDir` 口径不同：`diaryRoot`（`src/diary/dir.js`）只在非空时经 `expandHome` 展开 `~` 后**原样**返回配置值，相对路径（如 `notes`）相对进程 cwd 而不是 `memoryDir`，不保证落在 `mneme-memory` 内；为空时默认 `<memoryDir>/diaries`，才随 `mneme-memory` 备份。配置了相对路径或外部路径时，请按实际落盘位置检查并另行备份。`diaryInboxDir`（默认 `<memoryDir>/../media/onebot`，外部 onebot 写入、插件只读）与 `runtimeTarballDir` / `runtimeMirror`（离线取件源）也不声明。
5. **`DSH_HOME` 自定义时的第二旧库候选 `~/.dsh/memory`**：`legacyMemoryDirs` 在 `DSH_HOME` 不是默认值时会退到写死的 `~/.dsh/memory`。协议没有「前一条没库才启用」的条件 fallback；默认 `DSH_HOME` 下 `~/.dsh` 就是 `dshHome`，再声明一条会与 `mneme-legacy-memory` 重叠，所以自定义 `DSH_HOME` 时这第二个候选不在声明里。
6. 刻意不纳入：`~/.dsh-mneme/cli.json`（CLI/MCP 连接配置，含 token，不是记忆数据）、`~/.dsh/sessions`（宿主数据）。

## 已知坑

1. **两个 CLI 的默认落点各站一边**：`dsh-mneme-choro.mjs` 的 `--db` 默认走 `src/paths.js` 的解析（数据侧，与插件同一答案），`scripts/mneme-runtime.mjs` 动的是 `~/.dsh/mneme`（运行时侧）。
2. **`documents.md` 与 `documents/` 是两回事**：前者是镜像里 document 型的只读指针视图（一个文件，在 memoryDir 根上）；后者是 managed 文档目录（一个目录，装 agent 的正文）。
3. **镜像手改的窗口**：人改在同步时赢，但只对有可编辑正文的 type 生效；`documents.md` 与镜像排除集（如未来新增的排除 type）里的手改一律被覆盖。
4. **路径键的展开规则不一致**（见上一节表）：`memoryDir` 一族做 `~` 展开与相对回落，模型 / 运行时一族不做——拿着 `~/models` 这类值去配 `embedModelCacheDir` 会得到一个字面叫 `~/models` 的目录。
5. **`<workspace>/.mneme/` 的记忆投影不存在**：#17 §五与 #278 早期讨论里提过「工作区投影」的草稿，那是未排期的设想；今天 `.mneme/` 里只有工作流与运行账本。`~/.dsh` 迁出与统一导出同样是 #278 里尚未落地的两个子项（大活，独立拆批）。
