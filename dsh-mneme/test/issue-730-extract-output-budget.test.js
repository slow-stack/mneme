// issue #730：实体抽取的输出预算。
//
// 症状（维护者实测）：一次抽取调用的输出 token 可达输入的两倍多，而落库/召回端
// 只按名字挂联记忆、不看属性条数——模型多写的属性与没人读的关系边纯属白烧钱。
//
// 修复三点：
//   1. 每实体属性默认上限 20 → 8（提示词与解析层同源）；
//   2. 关系边只在有读侧时才向模型要：entityExtractionRelations=auto（默认）跟随
//      entityRecallEnabled / graphAnchoringEnabled；on/off 显式覆盖；
//   3. 解析层确定性去重：同一实体的重复属性 key（trim + 折叠空白 + 忽略大小写）
//      只留第一次出现、且在计上限之前去重；同一 (from, to, type) 的关系边只留一条。
//
// 这里用 mock LLM 钉住提示词、截断与开关矩阵；真实模型的 token 降幅不在这条测试
// 的证明范围里（提示词只能要求模型少写，解析层的硬截断才是确定性的那一半）。
import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.js";
import { extractEntities } from "../src/entities/extractor.js";
import { Config } from "../src/config.js";
import { testConfig } from "./helpers/test-config.js";

function setup() {
  const store = createStore(":memory:");
  const memory = store.save({ type: "project", title: "t", content: "React 项目用 Node 跑", importance: 3 });
  return { store, memory };
}

// 捕获 extractEntities 实际发给模型的 system prompt，并返回 mock 数据。
function capturingLLM(payload) {
  const seen = {};
  const callLLM = async (messages) => {
    seen.systemPrompt = messages[0].content[0].text;
    return JSON.stringify(payload);
  };
  return { seen, callLLM };
}

const relationPayload = {
  entities: [
    { name: "React", type: "technology", attrs: [{ key: "category", value: "UI 库", confidence: 0.9 }] },
    { name: "Node", type: "technology", attrs: [{ key: "category", value: "运行时", confidence: 0.9 }] }
  ],
  relations: [{ from: "React", to: "Node", type: "depends_on" }]
};
// 关档用例必须同时喂一条未知类型的关系（affective_context 不在
// VALID_RELATIONS 里）。否则 rejectedRelationTypes 为空、warnings 为 0
// 是必然的——夹具里根本没有能被拒收的东西，将来把校验挪到门控之前
// 也不会被抓到。
const relationPayloadWithUnknown = {
  ...relationPayload,
  relations: [
    ...relationPayload.relations,
    { from: "React", to: "Node", type: "affective_context" }
  ]
};

test("#730 schema 默认值：属性上限 8、关系策略 auto，非法枚举被拒", () => {
  const cfg = Config({});
  assert.equal(cfg.entityExtractionMaxAttrs, 8);
  assert.equal(cfg.entityExtractionRelations, "auto");
  assert.equal(cfg.entityExtractionMaxEntities, 10);
  for (const ok of ["auto", "on", "off"]) {
    assert.equal(Config({ entityExtractionRelations: ok }).entityExtractionRelations, ok);
  }
  assert.throws(() => Config({ entityExtractionRelations: "sometimes" }));
  // 旧的白名单边界没被放宽：1–50 仍然有效
  assert.equal(Config({ entityExtractionMaxAttrs: 50 }).entityExtractionMaxAttrs, 50);
  assert.throws(() => Config({ entityExtractionMaxAttrs: 0 }));
  assert.throws(() => Config({ entityExtractionMaxAttrs: 51 }));
});

test("#730 默认档（无图召回开关）：提示词不要关系边，模型多吐的 relations 不落库也不告警", async () => {
  const { store, memory } = setup();
  const { seen, callLLM } = capturingLLM(relationPayloadWithUnknown);
  const warnings = [];
  const logger = { warn: (msg) => warnings.push(String(msg)) };
  // 裸对象（不经过 Config.parse）模拟旧调用方/testConfig：缺省键也要按默认档处理
  const result = await extractEntities(memory, { store, config: testConfig({}), callLLM, logger });
  assert.equal(result.ok, true);
  assert.equal(result.entities.length, 2, "实体照常抽取");
  assert.equal(result.attrs.length, 2, "属性照常抽取");
  assert.equal(result.relations.length, 0, "默认档不收关系");
  assert.deepEqual(result.rejectedRelationTypes, [], "关档丢弃不算未知类型告警");
  assert.equal(warnings.length, 0);
  assert.equal(store.getRelations(store.findEntityByName("React").id).length, 0);
  assert.ok(!seen.systemPrompt.includes('"relations"'), "关档提示词里没有 relations 字段");
  assert.match(seen.systemPrompt, /Do not emit any relations field/);
  assert.match(seen.systemPrompt, /Maximum 8 attributes per entity/);
  store.close();

  // 正向对照：同一份夹具在 on 档确实会触发未知类型拒收 + 告警，
  // 证明上面的「不计入、不告警」不是夹具没东西可报。
  const onStore = createStore(":memory:");
  const onMemory = onStore.save({ type: "project", title: "t2", content: "React 项目用 Node 跑", importance: 3 });
  const onWarnings = [];
  const on = await extractEntities(onMemory, {
    store: onStore,
    config: testConfig({ entityExtractionRelations: "on" }),
    callLLM: capturingLLM(relationPayloadWithUnknown).callLLM,
    logger: { warn: (msg) => onWarnings.push(String(msg)) }
  });
  assert.equal(on.ok, true);
  assert.deepEqual(on.rejectedRelationTypes, ["affective_context"], "夹具里的未知类型在开档时会被拒收并告警");
  assert.equal(onWarnings.length, 1);
  assert.equal(on.relations.length, 1);
  onStore.close();
});

test("#730 auto + entityRecallEnabled=true：提示词要关系边，合法关系落库", async () => {
  const { store, memory } = setup();
  const { seen, callLLM } = capturingLLM(relationPayload);
  const result = await extractEntities(memory, {
    store, config: testConfig({ entityRecallEnabled: true }), callLLM
  });
  assert.equal(result.ok, true);
  assert.equal(result.relations.length, 1);
  assert.equal(result.relations[0].relation_type, "depends_on");
  assert.ok(seen.systemPrompt.includes('"relations": ['));
  assert.match(seen.systemPrompt, /uses, depends_on, part_of, related_to/);
  store.close();
});

test("#730 auto + 仅 graphAnchoringEnabled=true：图谱级联同样消费关系表，提示词要关系边", async () => {
  const { store, memory } = setup();
  const { seen, callLLM } = capturingLLM(relationPayload);
  const result = await extractEntities(memory, {
    store, config: testConfig({ graphAnchoringEnabled: true }), callLLM
  });
  assert.equal(result.ok, true);
  assert.equal(result.relations.length, 1);
  assert.ok(seen.systemPrompt.includes('"relations": ['));
  store.close();
});

test("#730 off 显式关：即使两个图召回开关都开，也不要关系、不落库", async () => {
  const { store, memory } = setup();
  const { seen, callLLM } = capturingLLM(relationPayloadWithUnknown);
  const warnings = [];
  const result = await extractEntities(memory, {
    store,
    config: testConfig({ entityRecallEnabled: true, graphAnchoringEnabled: true, entityExtractionRelations: "off" }),
    callLLM,
    logger: { warn: (msg) => warnings.push(String(msg)) }
  });
  assert.equal(result.ok, true);
  assert.equal(result.relations.length, 0);
  assert.deepEqual(result.rejectedRelationTypes, [], "off 档丢弃不算未知类型告警");
  assert.equal(warnings.length, 0);
  assert.ok(!seen.systemPrompt.includes('"relations"'));
  assert.equal(store.getRelations(store.findEntityByName("React").id).length, 0);
  store.close();
});

test("#730 on 显式开：图召回开关都关也要关系并落库（愿意为图数据付费的人有明确入口）", async () => {
  const { store, memory } = setup();
  const { seen, callLLM } = capturingLLM(relationPayload);
  const result = await extractEntities(memory, {
    store, config: testConfig({ entityExtractionRelations: "on" }), callLLM
  });
  assert.equal(result.ok, true);
  assert.equal(result.relations.length, 1);
  assert.ok(seen.systemPrompt.includes('"relations": ['));
  store.close();
});

test("#730 裸配置里的非法策略值按 auto 处理（不会误开也不会误关）", async () => {
  const { store, memory } = setup();
  // 越界值 + 图召回开 → 按 auto = 要关系
  const a = capturingLLM(relationPayloadWithUnknown);
  const r1 = await extractEntities(memory, {
    store, config: testConfig({ entityRecallEnabled: true, entityExtractionRelations: "bogus" }), callLLM: a.callLLM
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.relations.length, 1);
  assert.deepEqual(r1.rejectedRelationTypes, ["affective_context"], "按 auto 判定为开档时未知类型照常告警");
  assert.ok(a.seen.systemPrompt.includes('"relations": ['));
  // 越界值 + 图召回关 → 按 auto = 不要关系
  const b = capturingLLM(relationPayloadWithUnknown);
  const warnings = [];
  const r2 = await extractEntities(memory, {
    store,
    config: testConfig({ entityExtractionRelations: "bogus" }),
    callLLM: b.callLLM,
    logger: { warn: (msg) => warnings.push(String(msg)) }
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.relations.length, 0);
  assert.deepEqual(r2.rejectedRelationTypes, [], "按 auto 判定为关档时未知类型也不计入、不告警");
  assert.equal(warnings.length, 0);
  assert.ok(!b.seen.systemPrompt.includes('"relations"'));
  store.close();
});

test("#730 属性上限：模型无视提示词多写时解析层硬截断到默认 8 条，只留最靠前的", async () => {
  const { store, memory } = setup();
  const rawAttrs = Array.from({ length: 15 }, (_, i) => ({ key: `attr_${i + 1}`, value: `v${i + 1}`, confidence: 0.9 }));
  const payload = { entities: [{ name: "BigEntity", type: "concept", attrs: rawAttrs }], relations: [] };
  const { seen, callLLM } = capturingLLM(payload);
  const result = await extractEntities(memory, { store, config: testConfig({}), callLLM });
  assert.equal(result.ok, true);
  assert.equal(result.attrs.length, 8);
  assert.deepEqual(result.attrs.map((a) => a.attr_key), ["attr_1", "attr_2", "attr_3", "attr_4", "attr_5", "attr_6", "attr_7", "attr_8"]);
  assert.equal(store.getCurrentAttrs(store.findEntityByName("BigEntity").id).length, 8);
  assert.match(seen.systemPrompt, /Maximum 8 attributes per entity/);
  store.close();
});

test("#730 属性上限可调：显式 3 时提示词写 3 且只落 3 条；显式 12 时能超过旧默认的一半而不被 8 卡住", async () => {
  const { store, memory } = setup();
  const rawAttrs = Array.from({ length: 15 }, (_, i) => ({ key: `attr_${i + 1}`, value: `v${i + 1}`, confidence: 0.9 }));
  const payload = { entities: [{ name: "CapEntity", type: "concept", attrs: rawAttrs }], relations: [] };

  const a = capturingLLM(payload);
  const r3 = await extractEntities(memory, { store, config: testConfig({ entityExtractionMaxAttrs: 3 }), callLLM: a.callLLM });
  assert.equal(r3.ok, true);
  assert.equal(r3.attrs.length, 3);
  assert.match(a.seen.systemPrompt, /Maximum 3 attributes per entity/);

  const b = capturingLLM(payload);
  const r12 = await extractEntities(memory, { store, config: testConfig({ entityExtractionMaxAttrs: 12 }), callLLM: b.callLLM });
  assert.equal(r12.ok, true);
  assert.equal(r12.attrs.length, 12);
  assert.match(b.seen.systemPrompt, /Maximum 12 attributes per entity/);
  store.close();
});

test("#730 上限按实体各算各的：两个实体各超 8 条时各自留 8 条，不是一个全局池", async () => {
  const { store, memory } = setup();
  const mk = (prefix) => Array.from({ length: 10 }, (_, i) => ({ key: `${prefix}_${i + 1}`, value: "v", confidence: 0.9 }));
  const payload = {
    entities: [
      { name: "A", type: "concept", attrs: mk("a") },
      { name: "B", type: "concept", attrs: mk("b") }
    ],
    relations: []
  };
  const result = await extractEntities(memory, { store, config: testConfig({}), callLLM: async () => JSON.stringify(payload) });
  assert.equal(result.ok, true);
  assert.equal(result.entities.length, 2);
  assert.equal(result.attrs.length, 16);
  assert.equal(result.attrs.filter((a) => a.attr_key.startsWith("a_")).length, 8);
  assert.equal(result.attrs.filter((a) => a.attr_key.startsWith("b_")).length, 8);
  store.close();
});

test("#730 关系类型校验在 on 档不回退：#619 的未知类型拒收 + 告警仍然生效", async () => {
  const { store, memory } = setup();
  const warnings = [];
  const logger = { warn: (msg) => warnings.push(String(msg)) };
  const payload = {
    entities: [{ name: "X", type: "concept", attrs: [] }, { name: "Y", type: "concept", attrs: [] }],
    relations: [
      { from: "X", to: "Y", type: "affective_context" },
      { from: "X", to: "Y", type: "depends_on" }
    ]
  };
  const result = await extractEntities(memory, {
    store, config: testConfig({ entityExtractionRelations: "on" }), callLLM: async () => JSON.stringify(payload), logger
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.rejectedRelationTypes, ["affective_context"]);
  assert.equal(result.relations.length, 1);
  assert.equal(result.relations[0].relation_type, "depends_on");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /affective_context/);
  store.close();
});

test("#730 属性去重：同一 key 大小写/空白不同也只留第一条，而且不占上限名额", async () => {
  const { store, memory } = setup();
  const dupes = [
    { key: "category", value: "UI 库", confidence: 0.9 },
    { key: "Category", value: "前端框架", confidence: 0.8 },
    { key: "  CATEGORY ", value: "大前端", confidence: 0.7 },
    { key: "cate  gory", value: "A", confidence: 0.9 },
    { key: "cate gory", value: "B", confidence: 0.9 }
  ];
  const real = Array.from({ length: 8 }, (_, i) => ({ key: `k${i + 1}`, value: `v${i + 1}`, confidence: 0.9 }));
  const payload = { entities: [{ name: "DupEntity", type: "concept", attrs: [...dupes, ...real] }], relations: [] };
  const result = await extractEntities(memory, { store, config: testConfig({}), callLLM: async () => JSON.stringify(payload) });
  assert.equal(result.ok, true);
  // 重复项不占名额：5 条重复 + 8 条真属性仍然填满 8 条上限
  assert.equal(result.attrs.length, 8);
  // "cate  gory"（双空格）先出现被保留；后面的 "cate gory"（折叠空白后同指纹）被去重
  assert.deepEqual(result.attrs.map((a) => a.attr_key), ["category", "cate  gory", "k1", "k2", "k3", "k4", "k5", "k6"]);
  // 保留第一次出现的原值，后到的说法不覆盖
  assert.equal(result.attrs[0].attr_value, "UI 库");
  assert.equal(store.getCurrentAttrs(store.findEntityByName("DupEntity").id).length, 8);
  store.close();
});

test("#730 属性去重：空 key 或空 value 的条目直接丢弃", async () => {
  const { store, memory } = setup();
  const junk = [
    { key: "   ", value: "v", confidence: 0.9 },
    { key: "empty_value", value: "   ", confidence: 0.9 },
    { key: "no_value_type", value: 42, confidence: 0.9 },
    { key: null, value: "v", confidence: 0.9 }
  ];
  const real = Array.from({ length: 8 }, (_, i) => ({ key: `r${i + 1}`, value: `v${i + 1}`, confidence: 0.9 }));
  const payload = { entities: [{ name: "JunkEntity", type: "concept", attrs: [...junk, ...real] }], relations: [] };
  const result = await extractEntities(memory, { store, config: testConfig({}), callLLM: async () => JSON.stringify(payload) });
  assert.equal(result.ok, true);
  assert.deepEqual(result.attrs.map((a) => a.attr_key), ["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8"]);
  store.close();
});

test("#730 关系去重：同一 (from, to, type) 重复只落一条并保留第一条；不同边各自保留", async () => {
  const { store, memory } = setup();
  const payload = {
    entities: [
      { name: "X", type: "concept", attrs: [] },
      { name: "Y", type: "concept", attrs: [] }
    ],
    relations: [
      { from: "X", to: "Y", type: "depends_on" },
      { from: "X", to: "Y", type: "depends_on" },
      { from: "X", to: "Y", type: "depends_on" },
      { from: "Y", to: "X", type: "depends_on" },
      { from: "X", to: "Y", type: "related_to" },
      { from: "X", to: "X", type: "related_to" }
    ]
  };
  const result = await extractEntities(memory, { store, config: testConfig({ entityExtractionRelations: "on" }), callLLM: async () => JSON.stringify(payload) });
  assert.equal(result.ok, true);
  assert.deepEqual(result.relations.map((r) => r.relation_type), ["depends_on", "depends_on", "related_to", "related_to"]);
  const x = store.findEntityByName("X");
  const y = store.findEntityByName("Y");
  const rows = store.getRelations(x.id);
  assert.equal(rows.length, 4);
  // 反向边与同类型换名边不被误去重：X→Y depends_on、Y→X depends_on、X→Y related_to、X→X related_to
  assert.equal(rows.filter((r) => r.relation_type === "depends_on").length, 2);
  assert.equal(rows.filter((r) => r.relation_type === "related_to").length, 2);
  assert.ok(rows.some((r) => r.from_entity === x.id && r.to_entity === y.id && r.relation_type === "depends_on"));
  assert.ok(rows.some((r) => r.from_entity === y.id && r.to_entity === x.id && r.relation_type === "depends_on"));
  store.close();
});

test("#730 关系去重键无歧义：实体名含 NUL 时，两条不同的边不会被拼成同一个键", async () => {
  const { store, memory } = setup();
  // 旧键 `${from}\0${to}\0${type}` 下，这两条不同的边都拼成 "a\0b\0c\0uses"。
  // trim() 不删 NUL，所以含 NUL 的实体名能进 seenNames 并走到关系去重这一步。
  const payload = {
    entities: [
      { name: "a\u0000b", type: "concept", attrs: [] },
      { name: "c", type: "concept", attrs: [] },
      { name: "a", type: "concept", attrs: [] },
      { name: "b\u0000c", type: "concept", attrs: [] }
    ],
    relations: [
      { from: "a\u0000b", to: "c", type: "uses" },
      { from: "a", to: "b\u0000c", type: "uses" },
      { from: "a\u0000b", to: "c", type: "uses" }
    ]
  };
  const result = await extractEntities(memory, {
    store, config: testConfig({ entityExtractionRelations: "on" }), callLLM: async () => JSON.stringify(payload)
  });
  assert.equal(result.ok, true);
  assert.equal(result.entities.length, 4);
  assert.equal(result.relations.length, 2, "两条不同的边都保留；真正的重复仍被去掉");
  assert.equal(store.getRelations(store.findEntityByName("a\u0000b").id).length, 1);
  assert.equal(store.getRelations(store.findEntityByName("a").id).length, 1);
  store.close();
});

test("#730 关系落库按解析后的实体 ID 去重：大小写变体指向同一实体时只落一行", async () => {
  const { store, memory } = setup();
  // 解析层的键用的是模型输出的原始名字（"React" 与 "react" 不同），而落库时
  // findEntityByName 按 lower(trim(name)) + type 折叠，两个名字解析到同一个
  // 实体 ID。若只靠解析层的键，saveRelation 会把同一条边写两遍。
  const payload = {
    entities: [
      { name: "React", type: "technology", attrs: [] },
      { name: "react", type: "technology", attrs: [] },
      { name: "Node", type: "technology", attrs: [] }
    ],
    relations: [
      { from: "React", to: "Node", type: "uses" },
      { from: "react", to: "Node", type: "uses" },
      { from: "Node", to: "React", type: "uses" }
    ]
  };
  const result = await extractEntities(memory, {
    store, config: testConfig({ entityExtractionRelations: "on" }), callLLM: async () => JSON.stringify(payload)
  });
  assert.equal(result.ok, true);
  assert.equal(result.relations.length, 2, "同一实体对的重复边只留一条；反向边不算重复");
  const react = store.findEntityByName("React");
  const node = store.findEntityByName("Node");
  assert.equal(react.id, store.findEntityByName("react").id, "大小写变体在库里就是同一个实体");
  assert.equal(store.getRelations(react.id).length, 2, "React↔Node 各一条，不因名字大小写不同多写一行");
  assert.equal(store.getRelations(node.id).length, 2);
  store.close();
});

test("#730 关系落库去重键只在保存成功后记录：首条写失败时后面的同键边仍会重试", async () => {
  const { store, memory } = setup();
  let calls = 0;
  let failedOnce = false;
  const flaky = Object.assign({}, store, {
    saveRelation(arg) {
      calls += 1;
      if (!failedOnce) {
        failedOnce = true;
        // #842 合并后：SQLITE_* 类存储错误会被 rethrowIfFatal 判为整事务致命；
        // 本条考的是去重键的记录时机，用普通单项错误（可跳过）模拟首次写失败。
        throw new Error("simulated non-fatal relation save failure");
      }
      return store.saveRelation(arg);
    }
  });
  const payload = {
    entities: [
      { name: "React", type: "technology", attrs: [] },
      { name: "react", type: "technology", attrs: [] },
      { name: "Node", type: "technology", attrs: [] }
    ],
    relations: [
      { from: "React", to: "Node", type: "uses" },
      { from: "react", to: "Node", type: "uses" },
      { from: "Node", to: "React", type: "uses" }
    ]
  };
  const warnings = [];
  const result = await extractEntities(memory, {
    store: flaky,
    config: testConfig({ entityExtractionRelations: "on" }),
    callLLM: async () => JSON.stringify(payload),
    logger: { warn: (...a) => warnings.push(a.join(" ")) }
  });
  assert.equal(result.ok, true);
  assert.equal(calls, 3, "首条失败后同键的条目必须重试，不能因为键已记下就被跳过");
  assert.equal(result.relations.length, 2);
  assert.equal(result.skipped, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /simulated non-fatal relation save failure/);
  assert.equal(store.getRelations(store.findEntityByName("React").id).length, 2);
  store.close();
});
