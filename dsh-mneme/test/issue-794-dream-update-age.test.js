import test from "node:test";
import assert from "node:assert/strict";
import { createDreamScheduler, memoryAgeHours, formatAge, formatMemoryLine } from "../src/dream.js";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { parseEntries } from "./helpers/dream-mock.js";
import { testConfig } from "./helpers/test-config.js";

// #794：巩固轮里 update 在结构上不可能成功。
//
// 三处叠加：
//   ① 校验器要求 age >= reflectionUpdateMinAgeHours（默认 24h）；
//   ② 快照行只有 updated=，没有 created 也没有 age，消息里也没有「当前时间」；
//   ③ 窗口按 updated_at 倒序取前 N 条，而 dream 由写入触发——窗口里必然全是最新写入。
//
// 报告者 679 轮实测：58 次 update 提案，50 次死于 memory too young，通过 2 次；
// 每轮满载 22.7k input tokens，update 分支零产出。
//
// 这组用例钉的是「模型看得见它被判的那个条件」与「窗口里真的存在够老的记忆」。

function setup() {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  return { store, service };
}

/** 造一条指定「几小时前创建」的记忆。 */
function seedAged(store, service, title, ageHours) {
  const m = service.saveWithDedupe({ type: "project", title, content: `${title} 的内容`, importance: 3 }).memory;
  const ts = new Date(Date.now() - ageHours * 3600 * 1000).toISOString();
  // 两列一起写：窗口按 updated_at 排序，「几天前创建、且之后没再动过」才是真实
  // 形态；只改 created_at 会让这条仍排在最新一端，测不到分层。
  store.db.prepare("UPDATE memories SET created_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, m.id);
  return m;
}

function stubCtx() {
  const seen = { userText: "", system: "" };
  const ctx = {
    logger: { warn: () => {}, info: () => {} },
    agentDefaultModel: { currentSelection: () => ({ provider: "mock", model: "mock-model" }) },
    llm: {
      async *stream(options) {
        const sys = options.messages.find((m) => m.role === "system")?.content?.[0]?.text ?? "";
        const userText = options.messages.find((m) => m.role === "user")?.content?.[0]?.text ?? "";
        if (sys.includes("记忆巩固")) {
          seen.system = sys;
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

function scheduler() {
  return createDreamScheduler({ thresholdCount: 1, thresholdChars: 0, delayMs: 0 });
}

const baseCfg = (over) => ({ dreamProvider: "mock", dreamModel: "mock-model", ...over });

// ---------------------------------------------------------------- 纯函数

test("#794 memoryAgeHours：解析得出、解析不出、未来时间", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  assert.equal(memoryAgeHours({ created_at: "2026-11-28T12:00:00Z" }, now), 24);
  assert.equal(memoryAgeHours({ created_at: "2026-11-29T11:00:00Z" }, now), 1);
  // 解析不出来必须给 null，不能给 0 —— 0 会让「age < 24」恒真，把一条未知年龄的
  // 记忆永久锁在保护期里，而它可能正是最该被改的那条。
  assert.equal(memoryAgeHours({ created_at: "not-a-date" }, now), null);
  assert.equal(memoryAgeHours({ created_at: "" }, now), null);
  assert.equal(memoryAgeHours({}, now), null);
  // 未来时间（时钟回拨、跨机导入）按 0：报负数会让 age>=24 直接失效。
  assert.equal(memoryAgeHours({ created_at: "2026-11-30T12:00:00Z" }, now), 0);
});

test("#794 formatAge：<1h 两位、其余一位、未知写 unknown", () => {
  assert.equal(formatAge(0.25), "0.25h");
  assert.equal(formatAge(3.456), "3.5h");
  assert.equal(formatAge(24), "24.0h");
  assert.equal(formatAge(null), "unknown");
  assert.equal(formatAge(NaN), "unknown");
});

test("#794 formatMemoryLine 带 created 与 age，且不破坏既有前缀解析", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const line = formatMemoryLine({
    id: "m1", type: "project", importance: 3,
    created_at: "2026-11-27T12:00:00Z", updated_at: "2026-11-29T10:00:00Z",
    title: "标题", content: "正文"
  }, now);
  assert.match(line, /created=2026-11-27T12:00:00Z/);
  assert.match(line, /age=48\.0h/);
  // 关键回归：共享的 parseEntries 正则必须仍然认得这一行。新字段只能追加在尾部，
  // 插进 id|type|importance|updated|title 这个前缀里会让下游整条匹配不上。
  const parsed = parseEntries(line);
  assert.equal(parsed.length, 1, `parseEntries 必须仍能解析，实际 ${JSON.stringify(parsed)}`);
  assert.equal(parsed[0].id, "m1");
  assert.equal(parsed[0].title, "标题");
});

// ---------------------------------------------------------------- 提示词可观测

test("#794 快照行让模型看得见 age，消息里给出当前时间锚点", async () => {
  const { store, service } = setup();
  seedAged(store, service, "两天前的事", 48);
  seedAged(store, service, "刚刚的事", 0.2);
  const { ctx, seen } = stubCtx();
  await scheduler().runDream(ctx, service, baseCfg({ dreamMaxSnapshotSize: 10 }));

  const entries = parseEntries(seen.userText);
  assert.ok(entries.length >= 2, `两条都该进窗口，实际 ${entries.length}`);
  // age 必须在正文里出现——这是「判据可观测」的全部意义。
  assert.match(seen.userText, /age=4[78]\.\d+h/, "老记忆的 age 必须写进快照行");
  assert.match(seen.userText, /age=0\.\d+h/, "新记忆的 age 同样要写");
  assert.match(seen.userText, /created=/, "created 也要给，age 只是它的派生");
  // 时间锚点：age 是相对某个时刻算的，不给基准就是一组没有参照物的数字。
  assert.match(seen.userText, /当前时间：/, "必须给当前时间锚点");
});

test("#794 提示词里的年龄门槛代入配置值，不写死 24", async () => {
  const { store, service } = setup();
  seedAged(store, service, "一条记忆", 30);
  const { ctx, seen } = stubCtx();
  await scheduler().runDream(ctx, service, baseCfg({
    dreamMaxSnapshotSize: 10, reflectionUpdateMinAgeHours: 48
  }));
  assert.match(seen.system, /age >= 48h/, `提示词必须用配置值 48，实际开头：${seen.system.slice(0, 300)}`);
  assert.doesNotMatch(seen.system, /24 小时内新建/, "旧的不可核对判据不许留");
  assert.doesNotMatch(seen.system, /\{MIN_AGE\}/, "占位符必须被代入，不能漏出来");
});

// ---------------------------------------------------------------- 窗口分层

test("#794 窗口给成熟记忆留额度：日增远大于窗口时仍有 age>=24h 的条目", async () => {
  const { store, service } = setup();
  // 复刻报告者的稳态：窗口 20 条，最近写入 100 条全新的，外加一批很老的。
  // 修复前窗口 100% 是新的，成熟记忆永远进不来。
  for (let i = 0; i < 100; i++) seedAged(store, service, `新记忆${i}`, 0.1);
  for (let i = 0; i < 40; i++) seedAged(store, service, `老记忆${i}`, 72);

  const { ctx, seen } = stubCtx();
  await scheduler().runDream(ctx, service, baseCfg({ dreamMaxSnapshotSize: 20 }));

  const entries = parseEntries(seen.userText);
  assert.equal(entries.length, 20, "窗口要取满 20 条");
  const ages = [...seen.userText.matchAll(/age=([\d.]+)h/g)].map((m) => Number(m[1]));
  const mature = ages.filter((a) => a >= 24);
  assert.ok(mature.length > 0,
    `窗口里必须有 age>=24h 的条目，否则 update 结构上不可能成功；实际 age 分布 ${JSON.stringify(ages)}`);
  // 份额上限是 maxSize/4 = 5，不该把最近发生了什么挤掉。
  assert.ok(mature.length <= 5, `成熟份额不超过 maxSize/4，实际 ${mature.length}`);
  assert.ok(entries.length - mature.length >= 15, "近期记忆仍要占大头");
});

test("#794 update 关掉时不做分层（没有『成熟』这个需求）", async () => {
  const { store, service } = setup();
  for (let i = 0; i < 20; i++) seedAged(store, service, `新${i}`, 0.1);
  for (let i = 0; i < 20; i++) seedAged(store, service, `老${i}`, 72);
  const { ctx, seen } = stubCtx();
  await scheduler().runDream(ctx, service, baseCfg({
    dreamMaxSnapshotSize: 10, reflectionUpdateEnabled: false
  }));
  const ages = [...seen.userText.matchAll(/age=([\d.]+)h/g)].map((m) => Number(m[1]));
  assert.equal(ages.filter((a) => a >= 24).length, 0, "关掉 update 就不该为成熟记忆腾名额");
});

test("#794 成熟记忆不够时窗口仍取满，不缩水", async () => {
  const { store, service } = setup();
  // 全是新记忆：一条成熟的都没有。窗口不能因此从 10 缩到 8。
  for (let i = 0; i < 30; i++) seedAged(store, service, `新${i}`, 0.5);
  const { ctx, seen } = stubCtx();
  await scheduler().runDream(ctx, service, baseCfg({ dreamMaxSnapshotSize: 10 }));
  assert.equal(parseEntries(seen.userText).length, 10,
    "没有成熟记忆可挑时，空出来的名额要还给近期记忆");
});

// #794 复审（CodeRabbit）：冲突仲裁提示词里的年龄门槛。
//
// 核实结论：两份 prompt 的职责不同，不能一起断言。
//   · `conflictFull`（actionSet === "full"，开放六分支）**教模型用 update**，
//     所以必须带 {MIN_AGE}，否则与 reflectionUpdateMinAgeHours 漂移。
//   · `conflict`（默认窄档）只有 conflict/keep 两支，**不教 update**，
//     因此本来就不该出现年龄门槛——它没有那个判据可漂移。
//
// 这两条直接查常量本身：那份提示词只在 sleep 相位用到，用 runDream 永远看不到。
test("#794 复审：开放 update 的冲突提示用 {MIN_AGE}，窄档不含年龄门槛", async () => {
  const { STR } = await import("../src/lang.js");

  for (const lang of ["zh", "en"]) {
    const full = STR.prompts.conflictFull[lang];
    assert.match(full, /\{MIN_AGE\}/,
      `[${lang}] conflictFull 教了 update，必须带 {MIN_AGE} 占位符交给 sleep.js 代入`);
    assert.doesNotMatch(full, /24 小时以前创建|more than 24 hours ago/,
      `[${lang}] conflictFull 不许写死 24 小时，否则与 reflectionUpdateMinAgeHours 漂移`);

    const narrow = STR.prompts.conflict[lang];
    assert.doesNotMatch(narrow, /24 小时以前创建|more than 24 hours ago/,
      `[${lang}] conflict 窄档不许出现写死的年龄门槛`);
    // 窄档不教 update，所以不该有占位符——留着它说明有人把 update 分支搬了进来
    // 却没同步 sleep.js 的 replaceAll。
    assert.doesNotMatch(narrow, /\{MIN_AGE\}/,
      `[${lang}] conflict 窄档没有 update 分支，不该出现 {MIN_AGE}`);
  }
});
