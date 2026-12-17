import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store.js";
import { testConfig } from "./helpers/test-config.js";
import {
  planEntityBackfill,
  runEntityBackfill,
  EST_INPUT_TOKENS,
  EST_OUTPUT_TOKENS
} from "../src/entities/backfill.js";

// #757 实体补抽：给「写入那一刻没抽到实体」的存量记忆补跑一次抽取。
//
// 这一批的验收只有四条，全部围绕「不许骗」：
//  1. dry-run 一个字节都不改，且数字来自与真跑**同一份**判据；
//  2. 判据只认 entity_attrs 缺失，不把「有 relations 无 attrs」算进候选
//     （那批重跑会重复建边）；
//  3. 真跑逐条落审计，失败不静默；
//  4. 抽取关闸 / 无路由时一条都不跑，且不返回「成功」——假成功比失败更坏。

function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), "dsh-mneme-entity-backfill-"));
  const store = createStore(join(dir, "memory.db"));
  // Windows 上不关库就 rmSync 会 EPERM（句柄还开着）。先 close 再删，
  // 关不掉也不让清理失败挡住断言。
  const cleanup = () => {
    try { store.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  };
  return { store, cleanup };
}

function seedMissing(store, overrides = {}) {
  return store.save({
    type: "project",
    title: overrides.title ?? "缺实体",
    content: overrides.content ?? "这条记忆写入时抽取失败了，所以没有 entity_attrs",
    ...overrides
  });
}

function seedWithAttr(store) {
  const memory = seedMissing(store, { title: "有实体", content: "这条抽到了实体" });
  const entity = store.createEntity({ name: "DeepSeek", type: "technology" });
  store.saveAttr({
    entity_id: entity.id,
    attr_key: "version",
    attr_value: "V3",
    memory_id: memory.id,
    confidence: 0.9,
    source: "llm_extract"
  });
  return memory;
}

test("#757 planEntityBackfill 只把「无 entity_attrs」算进候选", () => {
  const { store, cleanup } = tempStore();
  try {
    const missing = seedMissing(store);
    seedWithAttr(store);
    const plan = planEntityBackfill({ store, config: testConfig({ entityExtractionEnabled: true }) });
    assert.equal(plan.total, 1);
    assert.equal(plan.pending, 1);
    assert.equal(plan.candidates.length, 1);
    assert.equal(plan.candidates[0].id, missing.id);
  } finally {
    cleanup();
  }
});

test("#757 有 relations 无 attrs 的默认跳过（重跑会重复建边）", () => {
  const { store, cleanup } = tempStore();
  try {
    const relOnly = seedMissing(store, { title: "只有边" });
    const from = store.createEntity({ name: "A", type: "concept" });
    const to = store.createEntity({ name: "B", type: "concept" });
    store.saveRelation({
      from_entity: from.id,
      to_entity: to.id,
      relation_type: "related_to",
      memory_id: relOnly.id,
      source: "llm"
    });

    const skipped = planEntityBackfill({ store, config: testConfig({ entityExtractionEnabled: true }) });
    assert.equal(skipped.total, 1, "统计口径要如实报出这条缺口");
    assert.equal(skipped.relationsOnly, 1);
    assert.equal(skipped.pending, 0, "默认不当候选");
    assert.equal(skipped.skippedRelationsOnly, 1);

    // 显式 opt-in 才进候选——补边与否是调用方的决定，不是默认行为。
    const included = planEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      includeRelationsOnly: true
    });
    assert.equal(included.pending, 1);
    assert.equal(included.skippedRelationsOnly, 0);
  } finally {
    cleanup();
  }
});

test("#757 dry-run 不改库，且报出条数与 token 估算", () => {
  const { store, cleanup } = tempStore();
  try {
    seedMissing(store);
    seedMissing(store, { title: "第二条" });
    const before = store.entityBackfillStats();
    const result = planEntityBackfill({ store, config: testConfig({ entityExtractionEnabled: true }) });
    const after = store.entityBackfillStats();
    assert.deepEqual(after, before, "plan 是只读的，一条都不许动");
    assert.equal(result.batchSize, 2);
    assert.equal(result.callsPlanned, 2);
    assert.equal(result.estInputTokens, 2 * EST_INPUT_TOKENS);
    assert.equal(result.estOutputTokens, 2 * EST_OUTPUT_TOKENS);
  } finally {
    cleanup();
  }
});

test("#757 runEntityBackfill dryRun 默认 true，不调模型", async () => {
  const { store, cleanup } = tempStore();
  try {
    seedMissing(store);
    let called = 0;
    const result = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM: async () => { called += 1; return "{}"; }
    });
    assert.equal(result.dryRun, true);
    assert.equal(called, 0, "dry-run 一次模型调用都不许发");
    assert.equal(result.plan.pending, 1);
  } finally {
    cleanup();
  }
});

test("#757 抽取关闸时真跑一条都不跑，且不报成功", async () => {
  const { store, cleanup } = tempStore();
  try {
    seedMissing(store);
    let called = 0;
    const result = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: false }),
      callLLM: async () => { called += 1; return "{}"; },
      dryRun: false
    });
    assert.equal(result.error, "entity-extraction-disabled");
    assert.equal(result.ran, 0);
    assert.equal(called, 0);
  } finally {
    cleanup();
  }
});

test("#757 无 LLM 路由时真跑一条都不跑", async () => {
  const { store, cleanup } = tempStore();
  try {
    seedMissing(store);
    const result = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM: null,
      dryRun: false
    });
    assert.equal(result.error, "no-llm-route");
    assert.equal(result.ran, 0);
  } finally {
    cleanup();
  }
});

test("#757 真跑把实体写进库，失败逐条落审计", async () => {
  const { store, cleanup } = tempStore();
  try {
    const good = seedMissing(store, { title: "能抽出来" });
    const bad = seedMissing(store, { title: "抽不出来", content: "这条会让模型返回垃圾" });
    const audits = [];
    let call = 0;
    const result = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM: async (messages) => {
        call += 1;
        // 第一条给合法 JSON，第二条给非 JSON——模拟「调用成功但输出不可解析」。
        const text = messages?.[1]?.content?.[0]?.text ?? "";
        if (text.includes("垃圾")) return "not json at all";
        return JSON.stringify({
          entities: [{ name: "Mneme", type: "project", attrs: [{ key: "state", value: "active", confidence: 0.9 }] }],
          relations: []
        });
      },
      saveAudit: (entry) => { audits.push(entry); return entry; },
      dryRun: false
    });
    assert.equal(call, 2);
    assert.equal(result.ran, 1);
    assert.equal(result.failed, 1);
    // 成功那条真的留下了实体：回读库，不只看返回值。
    const attrs = store.getAttrsByMemory(good.id);
    assert.ok(attrs.length > 0, "真跑必须真的写进 entity_attrs");
    assert.equal(store.getAttrsByMemory(bad.id).length, 0);
    // 失败那条有自己的审计行，且带得上 memory id。这里按 operation_type 精确取——
    // 批次总账（entity_backfill_run）在 failed>0 时 status 也是 error，不筛就会数成两条。
    const failedRows = audits.filter(
      (row) => row.status === "error" && row.operation_type === "entity_backfill"
    );
    assert.equal(failedRows.length, 1);
    assert.deepEqual(failedRows[0].related_memory_ids, [bad.id]);
    assert.equal(failedRows[0].trigger_source, "entityBackfill");
    // 批次总账一行，如实记下 ran/failed。
    const receipts = audits.filter((row) => row.operation_type === "entity_backfill_run");
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].metadata.ran, 1);
    assert.equal(receipts[0].metadata.failed, 1);
  } finally {
    cleanup();
  }
});

test("#757 分批：offset/limit 不重不漏", () => {
  const { store, cleanup } = tempStore();
  try {
    const ids = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push(seedMissing(store, { title: `第${i}条` }).id);
    }
    const first = planEntityBackfill({ store, config: testConfig({ entityExtractionEnabled: true }), limit: 2, offset: 0 });
    const second = planEntityBackfill({ store, config: testConfig({ entityExtractionEnabled: true }), limit: 2, offset: 2 });
    const third = planEntityBackfill({ store, config: testConfig({ entityExtractionEnabled: true }), limit: 2, offset: 4 });
    assert.equal(first.batchSize, 2);
    assert.equal(second.batchSize, 2);
    assert.equal(third.batchSize, 1);
    const seen = new Set([
      ...first.candidates.map((c) => c.id),
      ...second.candidates.map((c) => c.id),
      ...third.candidates.map((c) => c.id)
    ]);
    assert.equal(seen.size, 5, "三批合起来必须覆盖全部候选，不重不漏");
  } finally {
    cleanup();
  }
});

test("#757 归档与已遗忘的行不进候选", () => {
  const { store, cleanup } = tempStore();
  try {
    const active = seedMissing(store, { title: "活跃" });
    const archived = seedMissing(store, { title: "归档" });
    const forgotten = seedMissing(store, { title: "遗忘" });
    store.setArchived(archived.id, true);
    store.setForget(forgotten.id, true);
    const plan = planEntityBackfill({ store, config: testConfig({ entityExtractionEnabled: true }) });
    assert.equal(plan.total, 1);
    assert.equal(plan.candidates[0].id, active.id);
  } finally {
    cleanup();
  }
});
