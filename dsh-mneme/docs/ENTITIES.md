# 实体结构化记忆（Entity Gene，v0.3.0）

> dsh-mneme 的**记忆基因**层：从记忆文本里抽取**命名实体**、**带时间轴的属性**、**实体间关系**，并支持按实体/属性精确召回记忆。与 autoDream 联动——update 记录 supersedes、merge 迁移属性归属。

v0.3.0 四个阶段全部落地：

| 阶段 | 内容 |
|------|------|
| P1 | 三表 Schema（entities / entity_attrs / entity_relations）+ 索引 + store CRUD |
| P2 | LLM 抽取器（JSON 抽取 + resolveEntity 去重 + saveAttr 时间轴 + saveRelation + fail-safe） |
| P3 | 前缀搜索（`entity:` / `attr:`），attr 精确 = 1.0 > keyword 提及 = 0.7 |
| P4 | autoDream 联动（applyUpdate 写 supersedes 自引用；applyMerge 迁移 loser attrs） |

存储层（建表 + CRUD）**始终可用**，不依赖任何 LLM；只有 `entityExtractionEnabled=true` 时流水线才会自动抽取。

---

## 一、三表结构

所有建表语句在 `src/store.js` 的 `SCHEMA` 中，`CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS`，对旧库幂等。

### `entities` — 命名实体

```sql
CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,            -- 规范化名称（全名/主名）
  type TEXT,                     -- person|project|concept|technology|organization
  first_seen TEXT NOT NULL,      -- 首次出现时间
  last_seen TEXT NOT NULL,       -- 最近出现时间
  mention_count INTEGER DEFAULT 1 -- 提及次数（同名去重后递增）
);
CREATE INDEX IF NOT EXISTS idx_entities_name ON entities(name);
CREATE INDEX IF NOT EXISTS idx_entities_type ON entities(type);
-- #688 写入侧归一：命中键在 SQL 里折叠（lower + trim），索引与查询同源。
-- 必须带 type 维度——只按 name 折叠会把 95 组跨类型同名实体误并成一个
-- （如 DeepSeek 这个技术 与 deepseek 这个组织）；也不剥版本号后缀，
-- DeepSeek-V3 与 V4 是两个对象。存量行不改写，只在写入/查找时归一。
CREATE INDEX IF NOT EXISTS idx_entities_name_key ON entities(lower(trim(name)), type);
```

### `entity_attrs` — 属性（快照式时间轴）

```sql
CREATE TABLE IF NOT EXISTS entity_attrs (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL,
  attr_key TEXT NOT NULL,
  attr_value TEXT NOT NULL,
  memory_id TEXT,                -- 属性出处记忆
  valid_from TEXT NOT NULL,
  valid_until TEXT,              -- NULL = 当前有效
  confidence REAL DEFAULT 1.0,
  source TEXT
);
CREATE INDEX IF NOT EXISTS idx_attrs_entity ON entity_attrs(entity_id);
CREATE INDEX IF NOT EXISTS idx_attrs_key    ON entity_attrs(attr_key);
CREATE INDEX IF NOT EXISTS idx_attrs_valid  ON entity_attrs(valid_from, valid_until);
CREATE INDEX IF NOT EXISTS idx_attrs_memory ON entity_attrs(memory_id);
```

### `entity_relations` — 关系（追加式）

```sql
CREATE TABLE IF NOT EXISTS entity_relations (
  id TEXT PRIMARY KEY,
  from_entity TEXT NOT NULL,
  to_entity TEXT NOT NULL,
  relation_type TEXT NOT NULL,   -- uses|depends_on|part_of|related_to|supersedes|affective_context（末者仅由 sleep 情感相位写入）
  memory_id TEXT,
  created_at TEXT NOT NULL,
  metadata TEXT                  -- JSON 自由字段
);
CREATE INDEX IF NOT EXISTS idx_relations_from ON entity_relations(from_entity);
CREATE INDEX IF NOT EXISTS idx_relations_to   ON entity_relations(to_entity);
CREATE INDEX IF NOT EXISTS idx_relations_type ON entity_relations(relation_type);
```

---

## 二、valid_until 时间轴机制

属性采用**快照式**写入：同一 `entity_id + attr_key` 只允许**一行当前有效**（`valid_until IS NULL`）。

```
saveAttr(entity=X, key=role, value="前端工程师")
  → 先把 X/role 的现有有效行 valid_until 置为 now（invalidateOldAttr）
  → 再插入新行 valid_from=now, valid_until=NULL
```

读取语义：

- `getCurrentAttrs(entityId)` — 只返回有效行（`valid_until IS NULL`），即"当前值"
- `getAttrHistory(entityId)` — 按 valid_from 升序返回全部历史行（含已失效），用于追溯演变
- `findMemoriesByAttr(key, value)` — 返回携带该属性**当前有效**行的记忆（去重）
  - **value 非空**：精确匹配 `attr_value`
  - **value 为空 / undefined / null**：返回该 `attr_key` 的全部当前有效记忆（"`attr:key` 无 `=value`"契约）

> ⚠️ 迁移时注意：同一 entity+key 连存两次会**失效前一行**（快照语义）。要保留多条同 key 的当前值，应把它们挂到**不同实体**上。

---

## 三、Store CRUD

`createStore` 暴露以下实体 API（`src/store.js`）：

| 方法 | 说明 |
|------|------|
| `createEntity({ name, type })` | 建实体，`first_seen=last_seen=now`，`mention_count=1` |
| `findEntityByName(name)` | 按规范化名称查（去重锚点） |
| `findEntityById(id)` | 按 id 查 |
| `updateEntity(id, patch)` | 部分更新；默认 `mention_count+1`、刷新 `last_seen`；可用 `patch.mention_count` 显式覆盖 |
| `saveAttr({ entity_id, attr_key, attr_value, memory_id, confidence, source })` | 写属性（先失效旧行） |
| `invalidateOldAttr(entityId, attrKey, now)` | 手动失效；返回受影响行数 |
| `getCurrentAttrs(entityId)` | 当前有效属性列表 |
| `getAttrHistory(entityId)` | 全部属性历史（最旧在前） |
| `getAttrsByMemory(memoryId)` | 某记忆关联的全部属性（autoDream update 用） |
| `findMemoriesByAttr(key, value)` | 按属性召回记忆（value 空 = 该 key 全部当前有效） |
| `saveRelation({ from_entity, to_entity, relation_type, memory_id, metadata })` | 追加关系 |
| `getRelations(entityId)` | 某实体任一侧（from/to）的关系 |
| `migrateAttrsToMemory(fromId, toId, now)` | 把 from 记忆的属性 memory_id 改指 to（keeper 已有同 entity+key 当前行则失效）；返回 `{ migrated, invalidated }` |
| `listEntities({ limit, q, type, health, sort, workspaceScope })` | 实体目录（#810）；`workspaceScope` 非空时收窄到「出现在该工作区的未遗忘记忆里」（#807：属性边与关系边两端都算，归档记忆仍算归属，不新增列） |
| `countEntities(filter)` | 与 `listEntities` 共用同一 WHERE 的全库计数（`total` 的来源） |
| `removeMany(ids)` | 批量硬删除未遗忘的记忆（#807）：单事务，清实体引用并回收零引用实体、清 provenance/mints/pinned 伴生行，只推进一次 generation；返回 `{ deleted, missing }`，已遗忘或不存在的 id 进 `missing` 且不算已删 |
| `listWorkspaces()` | 工作区下拉选项源（#807）：`[{ scope, memories }]`，只数未遗忘且非空白的 `workspace_scope`，含归档行，按 `memories` 降序、同数按 `scope` 升序 |

---

## 四、LLM 抽取器

`src/entities/extractor.js` → `extractEntities(memory, { store, config, callLLM })`。

### 触发方式

`service.saveWithDedupe` 在 **created** 后 fire-and-forget 触发，仅当：

1. `config.entityExtractionEnabled === true`
2. service 已通过 `service.setEntityExtractor(...)` 注入抽取钩子（`index.js` 在插件启动时接好）

抽取**异步执行**、失败绝不阻塞记忆写入（fail-safe）。

### LLM JSON 契约

```
{
  "entities": [
    {"name": "string", "type": "person|project|concept|technology|organization",
     "attrs": [{"key": "string", "value": "string", "confidence": 0.9}]}
  ],
  "relations": [
    {"from": "entityName", "to": "entityName", "type": "uses|depends_on|part_of|related_to"}
  ]
}
```

> 提示词要不要向模型索要 `relations` 由 `entityExtractionRelations` 决定（#730，见下方管线第 1 步与配置项 `entityExtractionRelations`）：`auto`（默认）只在自动召回会消费它时才要——`entityRecallEnabled` / `graphAnchoringEnabled` 任一开就要，都关则提示词只要 `entities`；`on` **无条件**要（即使两个召回开关都关）；`off` 无条件不要。注意 `auto` 只看这两个自动召回开关：图谱面板仍会经 `/api/dsh-mneme/semantic/graph/ego` 读取已有关系（两开关都关时已有关系照常显示，只是实体抽取不再为面板新增关系）；想继续通过实体抽取积累关系给面板看，需显式设 `entityExtractionRelations: "on"` 并重启。该开关只控制实体抽取是否写关系，sleep 的关系补全等其它写入者不受影响。

抽取管线：

1. `buildSystemPrompt` — 约束上限（`entityExtractionMaxEntities` / `entityExtractionMaxAttrs`）、禁编造、用规范化名；**提示词是否要 `relations` 由 `entityExtractionRelations` 决定：`auto`（默认）只在自动召回需要关系边时才要，`on` 无条件要（两召回开关都关也要），`off` 无条件不要**（#730：`entityExtractionRelations` 为 `off`，或 `auto` 且 `entityRecallEnabled` / `graphAnchoringEnabled` 都关时，提示词改为「只输出 entities，不要 relations」，模型多吐的 relations 在解析层直接丢弃、不计入 `rejectedRelationTypes`）；属性规则强调只收持久的识别性事实、key 用规范 snake_case、宁少勿凑
2. `extractJsonFromText` — 先直接 `JSON.parse`，失败再抓首个 `{...}` 块
3. `sanitizeExtractedData` — 非法 type → `concept`；**非法 relation type → 拒收**（#619：不再静默降级成 `related_to`，丢弃的类型名进返回值 `rejectedRelationTypes` 并 `logger.warn`，让"模型抽了但类型不认识"在审计里看得见）；非法 confidence → 0.9；**确定性去重**（#730：同一实体的属性 key 按 trim + 折叠空白 + 忽略大小写比较，只留第一次出现的原样与置信度，空 key / 空 value 丢弃，且先按 key 去重再计 `entityExtractionMaxAttrs` 上限，避免重复项挤掉真属性；关系边同一 `(from, to, type)` 只留一条、保留第一条，去重键按 JSON 数组编码以免实体名里的 NUL 等控制字符把两条不同的边拼成同一个键，反向边和不同类型不算重复）；超限截断；relations 的 from/to 必须引用实体清单

> **`affective_context` 不在这条管线里。** 它只有一个写入者：sleep 的情感归因相位（`docs/SLEEP.md` §5）。实体抽取发生在写入当下，手里没有会话边界，判不了"一次场合"和"反复出现的特质"；放它进白名单，等于在同一张 `entity_relations` 表里造第二种 schema（没有 `emotion` / `attribution` / `sessionCount`）。抽取器遇到它会当未知类型拒收并 warn。
4. `resolveEntity` — **同名去重**：`findEntityByName` 命中 → `updateEntity(id, {})`（`mention_count+1`），未命中 → 建新实体
5. 逐条 `saveAttr`（挂 `memory_id` + `source: "llm_extract"`）→ 逐条 `saveRelation`；关系边写入前再按解析后的 `(from_entity, to_entity, relation_type)` 去重一次（`findEntityByName` 按 `lower(trim(name))` + type 折叠，`React` 与 `react` 指向同一个实体 ID，只靠解析层按原始名字的键会把同一条边写两行），并且只在保存成功后才记下该键，失败的边留给后面同键的条目重试
6. 单实体/属性/关系失败只 `skipCount++` 并告警，不中断整批

### 返回 / fail-safe

```js
{ ok: true, entities: [{ name, type, attrs, entity_id }], attrs: [...], relations: [...], skipped: n, rejectedRelationTypes: [...] }
{ ok: false, error: "..." }
```

- 缺失 content、LLM 返回空、JSON 解析失败、sanitize 抛错、`callLLM` reject → 一律 `{ ok: false }`，**绝不向上抛异常**
- `entityExtractionEnabled=false` 时钩子完全不触发，存储层照常可用

---

## 五、搜索：`entity:` / `attr:` 前缀

`service.searchMemories` 在 `config.entitySearchEnabled === true`（默认 true）时识别前缀路由：

```
entity:阿尔托        → searchByEntity("阿尔托")
attr:国籍=芬兰       → searchByAttr("国籍", "芬兰")   精确匹配
attr:国籍           → searchByAttr("国籍", undefined) 该 key 全部当前有效
```

### searchByEntity 排序

**合并优先级：attr 精确关联 = 1.0 > 关键词提及 = 0.7**，attr 命中不覆盖、keyword 只补充召回，最终按 `_score` 降序取 topK：

| 来源 | 分数 |
|------|------|
| `entity_attrs.memory_id` 精确关联（当前有效） | `_score = 1.0`，`_source = "entity_attr"` |
| 标题/内容/标签含实体名 | `_score = 0.7`，`_source = "keyword"` |

`entitySearchEnabled=false` 时前缀不做路由，按普通关键词搜索（`entity:xxx` 字面串极少命中 → 通常返回空）。

---

## 六、autoDream 联动

`applyDecisions` 在 `config.entityExtractionEnabled === true` 时启用实体副作用，**仅记录、绝不阻断主流程**：

- **applyUpdate（supersedes）**：事务提交成功后，为该记忆关联的每条实体属性建立**自引用** supersedes 关系，表示"此属性版本已被替代"：

  ```js
  saveRelation({ from_entity: attr.entity_id, to_entity: attr.entity_id,
                 relation_type: "supersedes", memory_id: id,
                 metadata: { attr_key, old_value } })
  ```

- **applyMerge（属性迁移）**：将 loser 记忆关联的 `entity_attrs.memory_id` 迁移到 keeper；若 keeper 已有同 `entity+key` 的当前有效属性，则 loser 行被**失效**（keeper 值优先）：

  ```
  { migrated, invalidated } = store.migrateAttrsToMemory(loserId, keeperId, now)
  ```

- `entityExtractionEnabled=false` 时两条副作用**完全跳过**（update/merge 本身照常生效）。

---

## 七、配置项

| 键 | 默认值 | 说明 |
|----|--------|------|
| `entityExtractionEnabled` | `false` | 实体抽取总开关（默认关；存储层恒可用） |
| `entityExtractionModel` | `""` | 抽取专用模型（空 = 用 agent 默认模型） |
| `entityExtractionMaxEntities` | `10` | 每次抽取实体数上限 |
| `entityExtractionMaxAttrs` | `8` | 每实体属性数上限（#730 从 `20` 收紧；提示词与解析层共用，取值范围仍为 1–50；只走配置文件，不在 `/features` 面板里） |
| `entityExtractionRelations` | `auto` | 是否向模型索要关系边（#730，枚举 `auto` / `on` / `off`，可在配置文件或 `/api/dsh-mneme/features` 接口里设，保存后自动热重载生效；设置面板暂无该控件）：`auto` 跟随 `entityRecallEnabled` 或 `graphAnchoringEnabled`（任一开启即要，二者都关时单跳图召回与图谱级联都不读关系表，就不要）；`on` 无条件要（即使两个图召回开关都关，也允许先攒图数据）；`off` 无条件不要 |
| `entitySearchEnabled` | `true` | `entity:` / `attr:` 前缀搜索开关 |

```yaml
# ~/.dsh/profiles/web/cordis.patch.yml
- id: dsh-mneme
  config:
    entityExtractionEnabled: true
    entityExtractionModel: deepseek-chat   # 可选，默认用 agent 默认模型
    entitySearchEnabled: true
```

---

## 八、迁移说明

- 实体三表在 `createStore` 的 `SCHEMA` 中 `CREATE TABLE IF NOT EXISTS` 创建，**旧库打开自动建表**，幂等（重复打开/重启无副作用，`test/entities.test.js` 有覆盖）。
- 无需人工迁移数据；现有 `memories` 表不变，实体表是**旁挂**结构。
- 抽取开启后，新写入的记忆自动补实体；存量记忆可通过触发抽取或后续 backfill 补全（v0.3.0 未内置存量回扫）。

---

## 测试

`test/entities.test.js`（31 条，node:test）：Schema 三表 + 索引 + 旧库幂等迁移 / 实体 CRUD / 属性时间轴（saveAttr 失效旧行、getCurrentAttrs / getAttrHistory）/ `findMemoriesByAttr`（精确匹配 + **空 value 契约** + 过期行排除）/ 抽取器（mock LLM 写入、同名去重、垃圾 JSON / LLM 故障 fail-safe、开关触发）/ 前缀搜索（1.0 > 0.7 排序、attr 精确、attr 空值、开关关闭不路由）/ autoDream（supersedes、merge 迁移与失效、开关关闭跳过）/ fail-safe（抽取失败不阻塞写入）。
