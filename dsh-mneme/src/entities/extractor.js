const VALID_TYPES = new Set(["person", "project", "concept", "technology", "organization"]);
// #619：affective_context **刻意不在**这张白名单里。它不是结构关系，是「某人
// 在某一次场合对某事的情绪」——判它需要 provenance（这条记忆来自哪个会话），
// 而实体抽取发生在写入当下、手里没有会话边界，判不了「一次场合」与「反复出现
// 的特质」。让它在这里也能写，就等于给 entity_relations 开第二个只带 {model}
// 的写入口，同一张表两种 schema。唯一的写入者是 sleep 的 affective 相位。
const VALID_RELATIONS = new Set(["uses", "depends_on", "part_of", "related_to"]);
const MAX_MEMORY_CHARS = 4000;

// #730：属性默认上限与 config.js 的 entityExtractionMaxAttrs 默认值保持一致。
// 这里再兜一层是因为测试与旧调用方可能传裸对象（不经过 Config.parse）。
const DEFAULT_MAX_ATTRS = 8;

// #730：这次抽取要不要向模型要关系边。自动召回的读侧依据：src/store.js 的 getLinkedMemoryIds
// 同时消费 entity_attrs 与 entity_relations（tier attr 1.0 / relation 0.9），所以单跳
// 图召回 entityRecallEnabled 就已经在读关系行；graphAnchoringEnabled 再沿关系表级联。
// auto（默认）= 这两个自动召回开关任一打开就要关系，都关则不要——不再让模型为
// 自动召回不读的关系写边（on 无条件要，即使两开关都关；off 无条件不要）；图谱面板仍可经 /api/dsh-mneme/semantic/graph/ego 读已有关系，
// 要让它继续积累关系需显式设 on。此开关只控制实体抽取是否写关系，sleep 关系补全等
// 其它写入者不受影响。未传/非法值按 auto 处理，避免裸配置误开或误关。
function wantsRelations(config) {
  const policy = config?.entityExtractionRelations;
  if (policy === "off") return false;
  if (policy === "on") return true;
  return config?.entityRecallEnabled === true || config?.graphAnchoringEnabled === true;
}

function buildSystemPrompt(config) {
  const maxEntities = config.entityExtractionMaxEntities ?? 10;
  const maxAttrs = config.entityExtractionMaxAttrs ?? DEFAULT_MAX_ATTRS;
  const includeRelations = wantsRelations(config);

  // #730：关系的 schema 与规则只在要收关系时出现在提示词里。关档时仅保留实体，
  // 并明说不要 relations——模型少写一个字段，输出就少一大截。
  const relationsSchema = includeRelations
    ? `,
  "relations": [
    {"from": "entityName", "to": "entityName", "type": "uses|depends_on|part_of|related_to"}
  ]`
    : "";
  const relationRules = includeRelations
    ? `
- Relation "type" must be one of: uses, depends_on, part_of, related_to. If unsure, use related_to.
- Do NOT emit emotional or affective relations. An emotion belongs to one occasion and needs session provenance to judge it; that is recorded separately, not here.
- "relations" from/to must reference entity names from the "entities" list.`
    : `
- Output only entities. Do not emit any relations field.`;

  return `You are an entity extraction engine. Extract named entities${includeRelations ? ", their durable attributes, and relations" : " and their durable attributes"} from the given text.

RULES:
- Entities are concrete people, projects, technologies, concepts, or organizations.
- Only extract what is clearly stated. Do NOT infer, guess, or hallucinate.
- Use canonical names (full name / primary name). Do NOT merge synonyms — different spellings of the same person are different entities.
- Output MUST be strict JSON with this exact structure:
{
  "entities": [
    {"name": "string", "type": "person|project|concept|technology|organization", "attrs": [{"key": "string", "value": "string", "confidence": 0.9}]}
  ]${relationsSchema}
}

ATTRIBUTE RULES (each entity):
- Attribute = durable, identifying property (role, language, version, owner, location, purpose), not a retelling of the memory.
- "key": short canonical snake_case, 1-3 words (e.g. "language"). Never two keys meaning the same thing ("language" vs "programming_language").
- "value": concise phrase of a few words — never a full sentence, quote, or summary.
- Only facts explicitly stated about this entity. Skip one-off actions, temporary states, plans, opinions, examples, and facts about other entities.
- Order by importance. If nothing qualifies, use []. Fewer good attributes beat a padded list.
- Maximum ${maxAttrs} attributes per entity; drop the weakest if exceeded.

CONSTRAINTS:
- "type" must be one of: person, project, concept, technology, organization. If unsure, use "concept".${relationRules}
- Maximum ${maxEntities} entities.
- Return ONLY the JSON object. No explanations, no markdown, no code fences.`;
}

function buildUserMessage(memoryText) {
  const truncated = memoryText.length > MAX_MEMORY_CHARS 
    ? memoryText.slice(0, MAX_MEMORY_CHARS) + "..." 
    : memoryText;
  return truncated;
}

function extractJsonFromText(text) {
  if (!text || typeof text !== "string") return null;
  
  // Try direct parse first
  try {
    return JSON.parse(text);
  } catch {
    // fall through
  }
  
  // Try to find first {...} block
  const match = text.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
  
  return null;
}

function sanitizeType(type) {
  if (VALID_TYPES.has(type)) return type;
  return "concept";
}

function sanitizeConfidence(conf) {
  const num = Number(conf);
  if (Number.isNaN(num)) return 0.9;
  return Math.min(1, Math.max(0, num));
}

// #619：未知关系类型**不再静默降级成 related_to**。旧行为是「写入成功、不报错、
// 图上没有那条轴」——最难排查的一种失败：模型抽对了，库里却读不出它抽的是情感边
// 还是普通关联。现在返回 null，由调用方丢弃并 logger.warn 带原始类型名。
// 注意这与 sanitizeType（未知实体类型 → concept）刻意不同：实体类型是可容错的
// 粗分类，关系类型是语义轴本身，猜错一条边就是给图加错误事实。
function sanitizeRelationType(type) {
  if (typeof type !== "string") return null;
  const normalized = type.trim();
  if (VALID_RELATIONS.has(normalized)) return normalized;
  return null;
}

function sanitizeExtractedData(data, config, logger = null) {
  const maxEntities = config.entityExtractionMaxEntities ?? 10;
  // #730：默认上限从 20 收到 8，与 config.js / 提示词同源。
  const maxAttrs = config.entityExtractionMaxAttrs ?? DEFAULT_MAX_ATTRS;

  if (!data || !Array.isArray(data.entities)) {
    throw new Error("Invalid extraction: missing entities array");
  }

  const entities = [];
  const seenNames = new Set();

  for (const rawEntity of data.entities.slice(0, maxEntities)) {
    if (!rawEntity || typeof rawEntity.name !== "string" || !rawEntity.name.trim()) continue;

    const name = rawEntity.name.trim();
    if (seenNames.has(name)) continue;
    seenNames.add(name);

    const attrs = [];
    const seenAttrKeys = new Set();
    if (Array.isArray(rawEntity.attrs)) {
      // #730：先按 key 去重再计上限。模型经常对同一个属性换着说法重复输出，
      // 若先 slice 再截断，重复项会白占名额、把真正有用的属性挤出去。
      // 比较口径：trim + 折叠空白 + 大小写不敏感；保留第一次出现的原样与置信度。
      for (const rawAttr of rawEntity.attrs) {
        if (attrs.length >= maxAttrs) break;
        if (!rawAttr || typeof rawAttr.key !== "string" || typeof rawAttr.value !== "string") continue;
        const key = rawAttr.key.trim();
        const value = rawAttr.value.trim();
        if (!key || !value) continue;
        const keyFingerprint = key.toLowerCase().replace(/\s+/g, " ");
        if (seenAttrKeys.has(keyFingerprint)) continue;
        seenAttrKeys.add(keyFingerprint);
        attrs.push({
          key,
          value,
          confidence: sanitizeConfidence(rawAttr.confidence)
        });
      }
    }

    entities.push({
      name,
      type: sanitizeType(rawEntity.type),
      attrs
    });
  }

  const relations = [];
  const rejectedRelationTypes = [];
  // #730：关系边只在 wantsRelations 为真时才收：auto 仅自动召回需要时收，on 无条件
  // 收（即使两开关都关），off 不收。auto 且 entityRecallEnabled / graphAnchoringEnabled
  // 都关时两种自动召回都不读关系（图谱面板读侧不参与判定）：模型多吐的 relations 直接丢弃，
  // 也不记入 rejectedRelationTypes——那不是「类型不认识」的告警，是这一档本就不要。
  if (wantsRelations(config) && Array.isArray(data.relations)) {
    const seenRelationKeys = new Set();
    for (const rawRel of data.relations) {
      if (!rawRel || typeof rawRel.from !== "string" || typeof rawRel.to !== "string") continue;
      if (!seenNames.has(rawRel.from) || !seenNames.has(rawRel.to)) continue;
      const relationType = sanitizeRelationType(rawRel.type);
      if (!relationType) {
        // #619：不再降级成 related_to——记下原始类型名，交给调用方 warn。
        rejectedRelationTypes.push(String(rawRel.type));
        continue;
      }
      // #730：同一条边 (from, to, type) 只收一次，保留第一次出现。重复边写进
      // entity_relations 只会让图遍历多跑几遍同样的路。
      // 键用 JSON 数组编码而不是拼接分隔符：实体名来自模型、trim() 不删 NUL
      // 等控制字符，拼接键下 ("a\0b","c") 与 ("a","b\0c") 会撞成同一个键。
      const relationKey = JSON.stringify([rawRel.from, rawRel.to, relationType]);
      if (seenRelationKeys.has(relationKey)) continue;
      seenRelationKeys.add(relationKey);
      relations.push({
        from: rawRel.from,
        to: rawRel.to,
        type: relationType
      });
    }
  }
  if (rejectedRelationTypes.length > 0) {
    logger?.warn?.(
      `[extractor] dropped ${rejectedRelationTypes.length} relation(s) with unknown type(s): ${[...new Set(rejectedRelationTypes)].join(", ")}`
    );
  }

  return { entities, relations, rejectedRelationTypes };
}

function resolveEntity(entity, store) {
  // #688: the type rides the lookup. Name-only folding merges genuinely distinct
  // objects — the measured library had 95 such groups ("DeepSeek" the technology
  // next to "deepseek" the organization). Case/whitespace folding itself happens
  // in store.findEntityByName; the extractor must not pre-normalize, or the two
  // sides would fold with different rules (JS toLowerCase vs SQLite lower()).
  const existing = store.findEntityByName(entity.name, entity.type);
  if (existing) {
    store.updateEntity(existing.id, {});
    return existing.id;
  }
  const created = store.createEntity({ name: entity.name, type: entity.type });
  return created.id;
}

export async function extractEntities(memory, { store, config, callLLM, logger, onAttempt }) {
  // #757: 补抽批次总账需要本次抽取**真实**消耗的 token。usage 只存在于 callLLM
  // 的流式尝试里，所以由调用方传入 onAttempt 回调；这里负责累计并随结果返回
  // usage（失败路径也返回——失败前已经花掉的 token 同样是真账）。
  const usage = { inputTokens: 0, outputTokens: 0, calls: 0 };
  const trackAttempt = (attempt) => {
    usage.calls += 1;
    if (Number.isFinite(attempt?.inputTokens)) usage.inputTokens += attempt.inputTokens;
    if (Number.isFinite(attempt?.outputTokens)) usage.outputTokens += attempt.outputTokens;
    if (typeof onAttempt === "function") {
      try { onAttempt(attempt); } catch (err) { logger?.warn?.(`[extractor] onAttempt failed: ${String(err)}`); }
    }
  };
  try {
    if (!memory || !memory.content) {
      return { ok: false, error: "Invalid memory: missing content", usage };
    }
    
    const systemPrompt = buildSystemPrompt(config);
    const userText = buildUserMessage(memory.content);

    const messages = [
      { role: "system", content: [{ type: "text", text: systemPrompt }], source: { kind: "plugin:dsh-mneme", plugin: "dsh-mneme" } },
      { role: "user", content: [{ type: "text", text: userText }], source: { kind: "plugin:dsh-mneme", plugin: "dsh-mneme" } }
    ];

    // Issue #109: optional provider/model override + reasoning effort are
    // passed through to callLLM's options; the index.js adapter maps them onto
    // the route (or falls back to the caller's default model). Empty provider/
    // model both mean "use the caller default".
    const options = {};
    if (config.entityExtractionProvider) options.provider = config.entityExtractionProvider;
    if (config.entityExtractionModel) options.model = config.entityExtractionModel;
    const reasoning = config.entityExtractionReasoning;
    if (reasoning && reasoning !== "none") options.reasoningEffort = reasoning;
    // #405: 审计行要能归因到具体记忆。extractor 只把 content 写进 prompt，id 这里顺
    // options 交给 index.js 的 adapter（route 映射只认 provider/model，多余键不会进
    // llm.stream）。拿不到 id 就不写这个键，adapter 侧照旧留空数组，不造虚账。
    if (memory.id) options.memoryId = memory.id;
    // 只有调用方显式要 usage 时才挂回调：普通写入路径的 options 形状保持原样
    // （test/entities.test.js 的形状锁断言精确相等，不能多一个键）。
    if (typeof onAttempt === "function") options.onAttempt = trackAttempt;
    const llmResponse = await callLLM(messages, options);
    
    if (!llmResponse) {
      return { ok: false, error: "LLM returned empty response", usage };
    }
    
    const rawData = extractJsonFromText(llmResponse);
    if (!rawData) {
      return { ok: false, error: "Failed to parse JSON from LLM response", usage };
    }
    
    const { entities, relations, rejectedRelationTypes } = sanitizeExtractedData(rawData, config, logger);
    
    const resolvedEntities = [];
    const entityIdMap = new Map();
    let skipCount = 0;
    const attrs = [];
    const savedRelations = [];

    // #838 跟进：建行/刷新 last_seen 与写 attr、relation 必须在同一个事务里。
    // 之前三步各自自动提交，另一进程的 remove() 只要落在 findEntityByName/createEntity
    // 与 saveAttr 之间，就能把这行刚建好的实体回收掉，随后 saveAttr 照写不误，留下
    // 悬空的 entity_attrs.entity_id（saveAttr 不查实体是否存在，表间也无外键）。
    // 整段同步执行：runAtomically 是同步事务，放进 await 会在 Promise 返回时就提交。
    // 非致命的单项错误仍跳过该项；存储层 / 事务级错误必须整体回滚（见 rethrowIfFatal）。
    // immediate: true 让真实 store 在第一条 SELECT 前用 BEGIN IMMEDIATE 拿写锁，避免
    // WAL 快照升级报 SQLITE_BUSY_SNAPSHOT 后被逐项 catch 吞成 ok:true（backfill 会误记
    // 永久 empty-entities）。没有 runAtomically 的测试替身退化为直接执行。
    const atomically = typeof store.runAtomically === "function" ? (fn) => store.runAtomically(fn, { immediate: true }) : (fn) => fn();
    atomically(() => {
      // SQLITE_FULL 等错误会让 SQLite 自动回滚整段事务，随后若继续循环用事务内解析出的
      // 旧实体 ID 调 saveAttr（自动提交），就会给已不存在的实体留下悬空属性。存储层错误
      // 或事务已不在时直接抛出，由 runAtomically 回滚并走外层 { ok: false }。
      const rethrowIfFatal = (err) => {
        if (store.db && !store.db.isTransaction) throw err;
        const code = typeof err?.code === "string" ? err.code : "";
        if (code === "ERR_SQLITE_ERROR" || code.startsWith("SQLITE_") || typeof err?.errcode === "number" || /SQLITE_[A-Z_]+/i.test(String(err?.message ?? ""))) throw err;
      };
      // Resolve entities
      for (const entity of entities) {
        try {
          const entityId = resolveEntity(entity, store);
          entityIdMap.set(entity.name, entityId);
          resolvedEntities.push({ ...entity, entity_id: entityId });
        } catch (err) {
          rethrowIfFatal(err);
          skipCount++;
          logger?.warn?.(`[extractor] Failed to resolve entity "${entity.name}":`, err.message);
        }
      }

      // Record attributes
      for (const entity of resolvedEntities) {
        for (const attr of entity.attrs) {
          try {
            const saved = store.saveAttr({
              entity_id: entity.entity_id,
              attr_key: attr.key,
              attr_value: String(attr.value),
              memory_id: memory.id,
              confidence: attr.confidence,
              source: "llm_extract"
            });
            attrs.push(saved);
          } catch (err) {
            rethrowIfFatal(err);
            skipCount++;
            logger?.warn?.(`[extractor] Failed to save attr "${attr.key}" for entity "${entity.name}":`, err.message);
          }
        }
      }

      // Record relations
      // 解析层的去重键是模型输出的原始名字；落库时 findEntityByName 按
      // lower(trim(name)) + type 折叠，"React" 与 "react" 会解析到同一个实体 ID。
      // 这里再按解析后的 (fromId, toId, type) 去重一次，否则同一条边会写两行。
      // 只有保存成功才记键：失败的边留给后面同键的条目重试。
      const savedRelationKeys = new Set();
      for (const rel of relations) {
        const fromId = entityIdMap.get(rel.from);
        const toId = entityIdMap.get(rel.to);
        if (!fromId || !toId) continue;
        const resolvedRelationKey = JSON.stringify([fromId, toId, rel.type]);
        if (savedRelationKeys.has(resolvedRelationKey)) continue;

        try {
          const saved = store.saveRelation({
            from_entity: fromId,
            to_entity: toId,
            relation_type: rel.type,
            memory_id: memory.id,
            metadata: { model: options.model || "default" },
            // issue #24 块2：LLM 抽取自动建边 → llm 来源（初值 0.4），区别于
            // 人工/确认的满权边。来源进 metadata 之上的独立列，演化与审计可辨。
            source: "llm"
          });
          savedRelations.push(saved);
          savedRelationKeys.add(resolvedRelationKey);
        } catch (err) {
          rethrowIfFatal(err);
          skipCount++;
          logger?.warn?.(`[extractor] Failed to save relation "${rel.from} -> ${rel.to}":`, err.message);
        }
      }
    });
    
    return {
      ok: true,
      entities: resolvedEntities,
      attrs,
      relations: savedRelations,
      // #619：被丢弃的未知关系类型（含原始名字）。调用方据此判断「模型没抽」
      // 与「抽了但类型不认识」——两者的运维动作完全不同。
      rejectedRelationTypes,
      skipped: skipCount,
      usage
    };
    
  } catch (err) {
    return { ok: false, error: String(err), usage };
  }
}
