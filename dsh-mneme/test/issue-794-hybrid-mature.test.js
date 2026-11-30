import test from "node:test";
import assert from "node:assert/strict";
import { createDreamScheduler } from "../src/dream.js";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createVectorIndex } from "../src/vector-index.js";
import { parseEntries } from "./helpers/dream-mock.js";
import { testConfig } from "./helpers/test-config.js";

// #794 复审（CodeRabbit）：hybrid 档下窗口分层会被向量组挤掉。
//
// 分层把成熟记忆追加在窗口**尾部**（`[...recentPart, ...maturePart]`），而 hybrid
// 合并原来写的是 `[...extra, ...windowMemories]`——cap 一满就截断，截掉的正是
// 窗口尾部那批成熟记忆。向量召回按定义是「高相似」不是「够老」，它挤掉的恰恰是
// update 唯一能落地的目标，于是分层白做。
//
// 修法是成熟记忆先落座，其余按原顺序（向量组优先、窗口补位）——两个承诺都保：
// #125 要求向量组能成组进来凑对，#794 要求成熟记忆不被挤掉。

function setup() {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const vectorIndex = createVectorIndex({ store });
  const embedder = {
    embedSingle: async () => [1, 0, 0],
    embed: async (texts) => texts.map(() => [1, 0, 0]),
    schedule: () => {},
    modelHash: "mock#1",
    dimension: 3
  };
  service.setEmbedder(embedder);
  service.setVectorIndex(vectorIndex);
  return { store, service, vectorIndex, embedder };
}

/** 造一条指定「几小时前创建」的记忆并钉住向量。 */
function seedAged(store, service, vectorIndex, title, ageHours, vec) {
  const m = service.saveWithDedupe({ type: "project", title, content: `${title} 的内容`, importance: 3 }).memory;
  const ts = new Date(Date.now() - ageHours * 3600 * 1000).toISOString();
  store.db.prepare("UPDATE memories SET created_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, m.id);
  vectorIndex.saveEmbedding(m.id, vec);
  return m;
}

function stubCtx() {
  const seen = { userText: "" };
  const ctx = {
    logger: { warn: () => {}, info: () => {} },
    agentDefaultModel: { currentSelection: () => ({ provider: "mock", model: "mock-model" }) },
    llm: {
      async *stream(options) {
        const sys = options.messages.find((m) => m.role === "system")?.content?.[0]?.text ?? "";
        const userText = options.messages.find((m) => m.role === "user")?.content?.[0]?.text ?? "";
        if (sys.includes("记忆巩固")) {
          seen.userText = userText;
          yield { type: "text-delta", index: 0, text: "[]" };
        } else {
          yield { type: "text-delta", index: 0, text: "记忆库总览：桩。" };
        }
        yield { type: "finish", reason: { kind: "stop" } };
      }
    }
  };
  return { ctx, seen };
}

test("#794 复审：hybrid 档下成熟记忆不被向量组挤掉", async () => {
  const { store, service, vectorIndex, embedder } = setup();

  // 一批很老的记忆（成熟），向量各不同，避免被当成一组。
  const mature = [];
  for (let i = 0; i < 6; i++) {
    mature.push(seedAged(store, service, vectorIndex, `成熟${i}`, 72, [0, 1, 0]));
  }
  // 一批全新的、且**高度相似**的记忆：它们是向量召回的目标（能凑成对），
  // 会大量占用 cap。
  for (let i = 0; i < 20; i++) {
    seedAged(store, service, vectorIndex, `相似新${i}`, 0.1, [1, 0, 0]);
  }

  const { ctx, seen } = stubCtx();
  const sched = createDreamScheduler({ thresholdCount: 1, thresholdChars: 0, delayMs: 0, semantic: { embedder, vectorIndex } });
  await sched.runDream(ctx, service, {
    dreamProvider: "mock", dreamModel: "mock-model",
    dreamMaxSnapshotSize: 12, dreamCandidateMode: "hybrid"
  });

  const ages = [...seen.userText.matchAll(/age=([\d.]+)h/g)].map((m) => Number(m[1]));
  const matureInWindow = ages.filter((a) => a >= 24).length;
  assert.ok(matureInWindow > 0,
    `hybrid 下成熟记忆不能被向量组挤光，否则 update 结构上仍不可能成功；实际 age 分布 ${JSON.stringify(ages)}`);
});

test("#794 复审：hybrid 下向量组仍能成组进来（#125 的承诺不许回退）", async () => {
  const { store, service, vectorIndex, embedder } = setup();

  // 窗口内：正交、互不相似。
  seedAged(store, service, vectorIndex, "近期甲", 0.1, [0, 1, 0]);
  seedAged(store, service, vectorIndex, "近期乙", 0.1, [0, 0, 1]);
  // 窗口外：一对高相似（同向量），且都很老——它们是 #125 要拉进来的目标。
  const a = seedAged(store, service, vectorIndex, "外窗A", 72, [1, 0, 0]);
  const b = seedAged(store, service, vectorIndex, "外窗B", 72, [1, 0, 0]);

  const { ctx, seen } = stubCtx();
  const sched = createDreamScheduler({ thresholdCount: 1, thresholdChars: 0, delayMs: 0, semantic: { embedder, vectorIndex } });
  await sched.runDream(ctx, service, {
    dreamProvider: "mock", dreamModel: "mock-model",
    dreamMaxSnapshotSize: 2, dreamCandidateMode: "hybrid"
  });

  const titles = parseEntries(seen.userText).map((e) => e.title);
  assert.ok(titles.includes(a.title) && titles.includes(b.title),
    `窗口外的高相似对必须成组进来，实际 ${JSON.stringify(titles)}`);
});
