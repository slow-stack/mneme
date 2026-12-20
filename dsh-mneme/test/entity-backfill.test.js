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
  entityBackfillScopeKey,
  isPermanentBackfillError,
  EST_INPUT_TOKENS,
  EST_OUTPUT_TOKENS
} from "../src/entities/backfill.js";
import { createEntityStreamAdapter } from "../src/index.js";
import { createService } from "../src/service.js";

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

// ============================================================================
// #757 缺口修复验收（2026-12-20）
// 三条：①真实 usage 累加进批次总账 ②稳定键游标不重不漏 ③限速/退避/持久 checkpoint。
// 每条都真驱动生产函数；撤掉对应修复应让本组测试变红（另见报告里的变异验证）。
// ============================================================================

// 构造「adapter + extractor」真实链路的 callLLM：usage chunk 来自流，
// 由 adapter 的 onAttempt 回调 → extractor 累计 → 返回 Outcome.usage。
function adapterLLM({ inputTokens = 111, outputTokens = 222, text = null, seen } = {}) {
  const llm = {
    async *stream(req) {
      if (seen) seen.push(req);
      yield { type: "text-delta", index: 0, text: text ?? JSON.stringify({
        entities: [{ name: "Mneme", type: "project", attrs: [{ key: "state", value: "active", confidence: 0.9 }] }],
        relations: []
      }) };
      yield { type: "usage", usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } };
      yield { type: "finish", reason: { kind: "stop" } };
    }
  };
  return createEntityStreamAdapter({
    llm,
    agentDefaultModel: { currentSelection: () => ({ provider: "mock", model: "mock-model" }) },
    logger: { warn: () => {} },
    service: null,
    config: testConfig({ llmAudit: { enabled: false } })
  });
}

test("#757 修复①：流式 usage 真实累加进批次总账（input_tokens/output_tokens 不再恒 0）", async () => {
  const { store, cleanup } = tempStore();
  try {
    seedMissing(store, { title: "usage-1" });
    seedMissing(store, { title: "usage-2" });
    const audits = [];
    const callLLM = adapterLLM({ inputTokens: 111, outputTokens: 222 });
    const result = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM,
      saveAudit: (entry) => { audits.push(entry); return entry; },
      dryRun: false,
      rateLimitMs: 0,
      backoffMs: 0
    });
    assert.equal(result.ran, 2);
    assert.equal(result.inputTokens, 222, "两条各 111 输入，必须累加");
    assert.equal(result.outputTokens, 444, "两条各 222 输出，必须累加");
    const receipt = audits.find((row) => row.operation_type === "entity_backfill_run");
    assert.ok(receipt, "批次总账必须存在");
    assert.equal(receipt.input_tokens, 222, "总账行 input_tokens 必须是真实累加值");
    assert.equal(receipt.output_tokens, 444, "总账行 output_tokens 必须是真实累加值");
  } finally {
    cleanup();
  }
});

test("#757 修复①：失败尝试花掉的 usage 也计入总账（不因失败而丢账）", async () => {
  const { store, cleanup } = tempStore();
  try {
    seedMissing(store, { title: "fail-usage", content: "这条会让模型返回垃圾" });
    const audits = [];
    const callLLM = adapterLLM({ inputTokens: 50, outputTokens: 60, text: "not json at all" });
    const result = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM,
      saveAudit: (entry) => { audits.push(entry); return entry; },
      dryRun: false,
      rateLimitMs: 0,
      backoffMs: 0
    });
    assert.equal(result.failed, 1);
    assert.equal(result.inputTokens, 50, "解析失败前已发生的输入 token 也是真账");
    assert.equal(result.outputTokens, 60);
    const receipt = audits.find((row) => row.operation_type === "entity_backfill_run");
    assert.equal(receipt.input_tokens, 50);
    assert.equal(receipt.output_tokens, 60);
  } finally {
    cleanup();
  }
});

test("#757 修复②：跑一批成功后下一批从稳定键游标正确继续，不重不漏", async () => {
  const { store, cleanup } = tempStore();
  try {
    // 5 条同秒创建（fake timers 不可用；这里用 save 后同秒下 id 排序兜底）——
    // 直接验证「成功行离开候选集」后游标仍能接上：第一批真跑 2 条写入 attr，
    // 第二批必须拿到剩下的 3 条，且不能重复已成功的那 2 条。
    const ids = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push(seedMissing(store, { title: `游标-${i}` }).id);
    }
    const callLLM = adapterLLM({ inputTokens: 10, outputTokens: 20 });
    const first = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM,
      saveAudit: () => {},
      dryRun: false,
      limit: 2,
      rateLimitMs: 0,
      backoffMs: 0
    });
    assert.equal(first.ran, 2);
    assert.ok(first.nextCursor, "第一批必须返回 nextCursor");
    assert.equal(first.checkpoint.cursor, first.nextCursor, "checkpoint 要落同一游标");
    const firstIds = first.results.map((r) => r.id);
    // 不传 cursor：从持久 checkpoint 续跑。
    const second = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM,
      saveAudit: () => {},
      dryRun: false,
      limit: 3,
      rateLimitMs: 0,
      backoffMs: 0
    });
    const secondIds = second.results.map((r) => r.id);
    assert.equal(second.ran, 3, "第二批必须跑剩下的 3 条");
    assert.equal(new Set([...firstIds, ...secondIds]).size, 5, "两批合起来覆盖全部 5 条");
    assert.equal(new Set([...firstIds, ...secondIds]).size, firstIds.length + secondIds.length, "不得重复");
    assert.equal(second.checkpoint.status, "done", "全部跑完 checkpoint 标 done");
    // 再续跑应为空（没有可跑的，不重复烧调用）。
    const third = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM,
      saveAudit: () => {},
      dryRun: false,
      limit: 3,
      rateLimitMs: 0,
      backoffMs: 0
    });
    assert.equal(third.ran, 0);
    assert.equal(third.results.length, 0);
  } finally {
    cleanup();
  }
});

test("#757 修复②：游标锚在 (created_at,id) 上，按 created_at DESC,id ASC 的 keyset 切", () => {
  const { store, cleanup } = tempStore();
  try {
    const a = seedMissing(store, { title: "a" });
    const b = seedMissing(store, { title: "b" });
    // 直接构造不同 created_at 的行，验证游标只取排在后面的。
    const cursor = `${a.created_at}|${a.id}`;
    const rest = store.listMemoriesMissingEntities({ cursor, limit: 10 });
    assert.ok(Array.isArray(rest));
    const ids = rest.map((r) => r.id);
    assert.ok(!ids.includes(a.id), "游标所在行不得再出现在后续候选里");
    // 非法游标必须抛错，而不是静默当成从头开始。
    assert.throws(() => store.parseEntityBackfillCursor("no-separator"), /invalid entity backfill cursor/);
    assert.deepEqual(store.parseEntityBackfillCursor(cursor), { created_at: a.created_at, id: a.id });
    assert.equal(store.encodeEntityBackfillCursor(a), cursor);
    void b;
  } finally {
    cleanup();
  }
});

test("#757 修复③：临时性错误指数退避重试，重试耗尽后记失败但不排除", async () => {
  const { store, cleanup } = tempStore();
  try {
    const m = seedMissing(store, { title: "限流一次" });
    let calls = 0;
    const sleeps = [];
    const callLLM = async () => {
      calls += 1;
      // 前两次模拟 RATE_LIMIT（抛错路径），第三次成功；用解析失败之外的临时错误。
      if (calls <= 2) throw new Error("RATE_LIMIT bili_throttle");
      return JSON.stringify({
        entities: [{ name: "Mneme", type: "project", attrs: [{ key: "state", value: "active", confidence: 0.9 }] }],
        relations: []
      });
    };
    const result = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM,
      saveAudit: () => {},
      dryRun: false,
      rateLimitMs: 0,
      backoffMs: 100,
      maxRetries: 2,
      sleep: async (ms) => { sleeps.push(ms); }
    });
    assert.equal(result.ran, 1, "重试后成功");
    assert.equal(calls, 3, "1 次 + 2 次重试");
    assert.deepEqual(sleeps, [100, 200], "退避间隔必须指数增长");
    assert.equal(store.getAttrsByMemory(m.id).length > 0, true);
    assert.equal(store.listEntityBackfillFailures().length, 0, "成功后清掉失败账");
  } finally {
    cleanup();
  }
});

test("#757 修复③：永久错误记进失败账并排除，第二轮不再重复烧调用", async () => {
  const { store, cleanup } = tempStore();
  try {
    const bad = seedMissing(store, { title: "路由不支持", content: "这条记忆的消息正文会被路由拒绝：UNSUPPORTED_REASONING_EFFORT" });
    const good = seedMissing(store, { title: "正常" });
    let calls = 0;
    const callLLM = async (messages) => {
      calls += 1;
      const text = messages?.[1]?.content?.[0]?.text ?? "";
      if (text.includes("UNSUPPORTED_REASONING_EFFORT")) throw new Error('UNSUPPORTED_REASONING_EFFORT provider "workbuddy-xdpool"');
      return JSON.stringify({
        entities: [{ name: "Mneme", type: "project", attrs: [{ key: "state", value: "active", confidence: 0.9 }] }],
        relations: []
      });
    };
    const config = testConfig({ entityExtractionEnabled: true });
    const first = await runEntityBackfill({
      store, config, callLLM, saveAudit: () => {}, dryRun: false, rateLimitMs: 0, backoffMs: 0
    });
    assert.equal(first.failed, 1);
    assert.equal(first.ran, 1);
    assert.equal(calls, 2);
    const failedRow = first.results.find((r) => r.status === "failed");
    assert.equal(failedRow.permanent, true);
    const ledger = store.listEntityBackfillFailures({ permanent: true });
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].memoryId, bad.id);
    // 第二轮：永久失败的那条直接从候选消失，只跑 good 那条（不再调用它）。
    const callsBefore = calls;
    const second = await runEntityBackfill({
      store, config, callLLM, saveAudit: () => {}, dryRun: false, rateLimitMs: 0, backoffMs: 0
    });
    assert.equal(second.ran, 0, "good 已成功、bad 被永久排除，没有可跑的");
    assert.equal(calls, callsBefore, "第二轮不得再对永久失败的那条烧调用");
    const plan = planEntityBackfill({ store, config });
    assert.equal(plan.permanentFailures, 1, "dry-run 要如实报出被永久排除的条数");
    assert.equal(plan.pending, 0);
    void good;
  } finally {
    cleanup();
  }
});

test("#757 修复③：checkpoint 中断续跑——第 2 条中途异常后，下一次从断点继续不重跑已完成的", async () => {
  const { store, cleanup } = tempStore();
  try {
    const ids = [];
    for (let i = 0; i < 4; i += 1) ids.push(seedMissing(store, { title: `断点-${i}` }).id);
    const config = testConfig({ entityExtractionEnabled: true });
    const scopeKey = entityBackfillScopeKey({});
    // 第一轮：第 2 条调用时抛一个非 Error 的硬中断（模拟进程崩溃——未被 extractor 捕获的
    // 真实中断不存在；这里用 abort 异常跳出循环，验证「已完成的第 1 条已落 checkpoint」）。
    let call = 0;
    let crashed;
    // 用包装后的 store 模拟「第 2 条读取正文时进程级硬中断」：runEntityBackfill 对
    // getById 没有 try/catch，异常直接跳出循环，此前第 1 条已写 checkpoint。
    let getByIdCalls = 0;
    const crashingStore = {
      ...store,
      getById: (id) => {
        getByIdCalls += 1;
        if (getByIdCalls === 2) throw { __crash: true };
        return store.getById(id);
      }
    };
    try {
      await runEntityBackfill({
        store: crashingStore,
        config,
        callLLM: async (messages) => {
          call += 1;
          return JSON.stringify({
            entities: [{ name: "Mneme", type: "project", attrs: [{ key: "state", value: "active", confidence: 0.9 }] }],
            relations: []
          });
        },
        saveAudit: () => {},
        dryRun: false,
        limit: 50,
        rateLimitMs: 0,
        backoffMs: 0
      });
    } catch (error) {
      crashed = error;
    }
    assert.ok(crashed?.__crash, "第一轮应在中途被打断");
    const mid = store.getEntityBackfillCheckpoint(scopeKey);
    assert.ok(mid, "中断后必须留下持久 checkpoint");
    assert.equal(mid.status, "running", "中断时 checkpoint 停在 running（或最后状态）");
    assert.equal(mid.processed, 1, "已处理 1 条（第 1 条成功）");
    assert.equal(mid.succeeded, 1);
    assert.ok(mid.cursor, "checkpoint 必须带游标");
    // 已成功的那条已不在候选；第二轮从 checkpoint 游标继续，不重跑它。
    const secondCalls = [];
    const second = await runEntityBackfill({
      store,
      config,
      callLLM: async (messages) => {
        secondCalls.push(messages?.[1]?.content?.[0]?.text ?? "");
        return JSON.stringify({
          entities: [{ name: "Mneme", type: "project", attrs: [{ key: "state", value: "active", confidence: 0.9 }] }],
          relations: []
        });
      },
      saveAudit: () => {},
      dryRun: false,
      limit: 50,
      rateLimitMs: 0,
      backoffMs: 0
    });
    assert.equal(second.ran, 3, "第二轮只跑剩下的 3 条，不重跑已成功的第 1 条");
    assert.equal(second.failed, 0);
    assert.equal(second.checkpoint.status, "done");
    assert.equal(second.checkpoint.processed, 4, "累计处理数 = 中断前 1 + 续跑 3");
    assert.equal(secondCalls.length, 3);
    // 四条都已补上 attr。
    for (const id of ids) assert.ok(store.getAttrsByMemory(id).length > 0, `${id} 应已补上实体`);
  } finally {
    cleanup();
  }
});

test("#757 修复③：permanent/transient 分类覆盖 issue 里的 Top4 错误与解析失败", () => {
  assert.equal(isPermanentBackfillError('UNSUPPORTED_REASONING_EFFORT provider "workbuddy-xdpool"'), true);
  assert.equal(isPermanentBackfillError('NO_ADAPTER provider "workbuddy-xdpool"'), true);
  assert.equal(isPermanentBackfillError("llm stream aborted or errored"), false);
  assert.equal(isPermanentBackfillError("RATE_LIMIT bili_throttle"), false);
});

test("#757 修复③：限速——批内相邻调用之间等 rateLimitMs（第一条不等）", async () => {
  const { store, cleanup } = tempStore();
  try {
    for (let i = 0; i < 3; i += 1) seedMissing(store, { title: `限速-${i}` });
    const sleeps = [];
    const callLLM = adapterLLM({ inputTokens: 1, outputTokens: 1 });
    await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM,
      saveAudit: () => {},
      dryRun: false,
      rateLimitMs: 800,
      backoffMs: 0,
      sleep: async (ms) => { sleeps.push(ms); }
    });
    assert.deepEqual(sleeps, [800, 800], "3 条之间有 2 个间隔，第一条之前不等");
  } finally {
    cleanup();
  }
});

test("#757 修复③：dry-run 不改 checkpoint、不写失败账", async () => {
  const { store, cleanup } = tempStore();
  try {
    seedMissing(store);
    const scopeKey = entityBackfillScopeKey({});
    const result = await runEntityBackfill({
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM: adapterLLM(),
      dryRun: true
    });
    assert.equal(result.dryRun, true);
    assert.equal(store.getEntityBackfillCheckpoint(scopeKey), null, "dry-run 不得写 checkpoint");
    assert.equal(store.listEntityBackfillFailures().length, 0);
  } finally {
    cleanup();
  }
});

test("#757 修复①：extractor 拿到 usage（adapter 回调）且 onAttempt 抛错不影响抽取", async () => {
  const { store, cleanup } = tempStore();
  try {
    const memory = seedMissing(store, { title: "onAttempt 隔离" });
    const streamEntityText = adapterLLM({ inputTokens: 37, outputTokens: 59 });
    // 直接用 extractor：onAttempt 内部回调报错只 warn，不打断抽取、usage 仍然返回。
    const { extractEntities } = await import("../src/entities/extractor.js");
    let warned = 0;
    const outcome = await extractEntities(memory, {
      store,
      config: testConfig({ entityExtractionEnabled: true }),
      callLLM: streamEntityText,
      logger: { warn: () => { warned += 1; } },
      onAttempt: () => { throw new Error("callback boom"); }
    });
    assert.equal(outcome.ok, true, "onAttempt 抛错不能影响抽取结果");
    assert.equal(outcome.usage.inputTokens, 37);
    assert.equal(outcome.usage.outputTokens, 59);
    assert.equal(outcome.usage.calls, 1);
    assert.ok(warned >= 1, "回调失败要 warn 出来");
  } finally {
    cleanup();
  }
});

test("#757 修复②：显式传 cursor 覆盖持久 checkpoint，不再续旧位置", async () => {
  const { store, cleanup } = tempStore();
  try {
    // created_at 由 store 铸造（同一秒），这里直接改库制造不同时间戳，验证游标键。
    const rows = [
      seedMissing(store, { title: "c-1" }),
      seedMissing(store, { title: "c-2" }),
      seedMissing(store, { title: "c-3" })
    ];
    rows.forEach((row, i) => {
      store.db.prepare("UPDATE memories SET created_at = ? WHERE id = ?").run(`2026-12-0${i + 1}T00:00:00.000Z`, row.id);
    });
    // 排序是 created_at DESC：c-3（12-03）→ c-2（12-02）→ c-1（12-01）。
    const firstByOrder = store.listMemoriesMissingEntities({ limit: 1 })[0];
    const secondByOrder = store.listMemoriesMissingEntities({ limit: 2 })[1];
    const callLLM = adapterLLM({ inputTokens: 1, outputTokens: 1 });
    const config = testConfig({ entityExtractionEnabled: true });
    const run = await runEntityBackfill({ store, config, callLLM, saveAudit: () => {}, dryRun: false, limit: 1, rateLimitMs: 0, backoffMs: 0 });
    assert.equal(run.ran, 1);
    const afterFirst = store.getEntityBackfillCheckpoint(entityBackfillScopeKey({}));
    assert.ok(afterFirst.cursor);
    // 先把 checkpoint 伪造成更靠后的位置，证明显式 cursor 不会沿用旧位置。
    store.saveEntityBackfillCheckpoint({
      scopeKey: entityBackfillScopeKey({}),
      cursor: `${secondByOrder.created_at}|${secondByOrder.id}`,
      status: "paused",
      processed: 1,
      succeeded: 1,
      failed: 0,
      inputTokens: 1,
      outputTokens: 1
    });
    // 显式给游标（第一行之后），应覆盖 checkpoint 的旧位置（否则会跑到末尾取不到）。
    const explicit = `${firstByOrder.created_at}|${firstByOrder.id}`;
    const second = await runEntityBackfill({ store, config, callLLM, saveAudit: () => {}, dryRun: false, limit: 1, cursor: explicit, rateLimitMs: 0, backoffMs: 0 });
    assert.equal(second.results.length, 1, "从显式游标后取一行");
    assert.equal(second.results[0].id, secondByOrder.id, "显式游标之后的第一行");
    const row = store.getById(second.results[0].id);
    assert.equal(second.checkpoint.cursor, `${row.created_at}|${row.id}`, "checkpoint 游标要落在本批最后一行");
    assert.equal(second.checkpoint.processed, 1, "显式传 cursor 视为新一轮，不叠加旧计数");
    assert.equal(second.checkpoint.startedAt !== null, true);
  } finally {
    cleanup();
  }
});
