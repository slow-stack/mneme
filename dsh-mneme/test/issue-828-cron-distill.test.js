// #828：dsh-cron 定时任务会话不进自动蒸馏（distillSkipCronSessions，默认 true）。
// 判据取证：@goodandready/dsh-cron 0.3.64 lib/runtimes/runner.js:363 —— 每次新建的
// 定时执行会话 id 固定为 `cron-exec-<taskId>-<uuid>`；配了 targetSessionId 的持久
// cron 续用的是任意已有的人工会话 id（runner.js:357-362），所以判据只认
// session.id 前缀，不读事件 source。
import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createSummarizer } from "../src/summarize.js";
import { isCronSession } from "../src/distill-guard.js";
import { Config } from "../src/config.js";
import { testConfig } from "./helpers/test-config.js";

function userMessage(text, seq, source = { kind: "user" }) {
  return { seq, type: "user/message", data: { source, content: [{ type: "text", text }] } };
}

function setup(over = {}) {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const events = [];
  const calls = [];
  const ctx = {
    on(name, fn) {
      events.push({ name, fn });
      return () => {};
    },
    llm: {
      stream(options) {
        calls.push(options);
        const json = JSON.stringify([
          { type: "history", title: "定时巡检", content: "每日巡检项全部通过，无异常", importance: 3 }
        ]);
        return (async function* () {
          yield { type: "block-start", block: { type: "text" } };
          yield { type: "text-delta", delta: json };
          yield { type: "block-end", block: { type: "text" } };
          yield { type: "finish", kind: "ok" };
        })();
      }
    }
  };
  // 用真实 schema 默认值当底：生产装配后 config 里恒有 distillSkipCronSessions: true。
  const config = { ...Config({}), autoSummarize: true, ...over };
  const summarizer = createSummarizer(ctx, service, config, {});
  return { store, service, events, calls, summarizer, config };
}

function handler(events) {
  return events.find((e) => e.name === "session/event").fn;
}

const TURN_END = { seq: 2, type: "turn/end" };

function cronSession(id, text = "每日巡检开始") {
  return {
    id,
    requestHeader: () => ({ config: testConfig({ provider: "deepseek", model: "deepseek-chat" }) }),
    events: [userMessage(text, 1), TURN_END]
  };
}

test("#828 isCronSession 只认 cron-exec- 前缀（不做包含匹配）", () => {
  assert.equal(isCronSession("cron-exec-task1-2b9e0c1e-7d6a-4c1d-9f3c-8b1a2d3e4f50"), true);
  assert.equal(isCronSession("cron-exec-"), true);
  // 以下都不该被挡：含该串但在中间、大小写不同、少了分隔符、别的命名空间、非字符串。
  assert.equal(isCronSession("my-cron-exec-task1-uuid"), false, "包含匹配会误伤带前缀的人工会话");
  assert.equal(isCronSession("ns:cron-exec-task1-uuid"), false);
  assert.equal(isCronSession("cron-executive-1"), false);
  assert.equal(isCronSession("cron-exec"), false);
  assert.equal(isCronSession("CRON-EXEC-task1-uuid"), false, "dsh-cron 生成的是小写前缀，不做大小写归一");
  assert.equal(isCronSession("s-normal"), false);
  assert.equal(isCronSession(""), false);
  assert.equal(isCronSession(null), false);
  assert.equal(isCronSession(undefined), false);
  assert.equal(isCronSession(123), false);
});

test("#828 默认挡：cron-exec 会话自动蒸馏被跳过，审计写 cron-session，不调模型、不写记忆、游标不动", async () => {
  const { events, calls, service, store, summarizer } = setup();
  assert.equal(Config({}).distillSkipCronSessions, true, "schema 默认必须为 true（开箱即用挡）");
  const id = "cron-exec-daily-7c1f2a44-1b2c-4d5e-8f90-0a1b2c3d4e5f";
  await handler(events)(cronSession(id), TURN_END);
  assert.equal(calls.length, 0, "cron 会话不得发起任何 LLM 调用");
  assert.equal(store.count(), 0, "不得写入记忆");
  const rows = service.listLlmAudits();
  assert.equal(rows[0].status, "skipped");
  assert.equal(rows[0].error_message, "cron-session", "skip 原因必须可观测");
  assert.equal(service.getDistillCursor(id) ?? null, null, "游标不消费：关掉开关后整窗仍可蒸");
  summarizer.dispose();
});

test("#828 裸配置缺键按开：不传 distillSkipCronSessions 也挡（与 #688 同口径）", async () => {
  const { events, calls, service, summarizer } = setup({ distillSkipCronSessions: undefined });
  await handler(events)(cronSession("cron-exec-bare-uuid"), TURN_END);
  assert.equal(calls.length, 0);
  assert.equal(service.listLlmAudits()[0].error_message, "cron-session");
  summarizer.dispose();
});

test("#828 关掉放行：distillSkipCronSessions=false 恢复旧行为", async () => {
  const { events, calls, service, store, summarizer } = setup({ distillSkipCronSessions: false });
  await handler(events)(cronSession("cron-exec-off-uuid"), TURN_END);
  assert.equal(calls.length, 1, "关掉门卫后 cron 会话照常蒸馏");
  assert.ok(store.count() > 0, "照常写入记忆");
  assert.equal(service.listLlmAudits().some((r) => r.error_message === "cron-session"), false);
  summarizer.dispose();
});

test("#828 被挡的轮次不占间隔点、不消费游标：开关改成 false 后同一分钟内整窗照常蒸", async () => {
  const { events, service, store, calls, summarizer, config } = setup({ summarizeMinIntervalMinutes: 1 });
  const s = cronSession("cron-exec-task9-aa11bb22", "每日巡检：数据库备份已检查");
  const h = handler(events);
  await h(s, TURN_END);
  assert.equal(calls.length, 0, "第一轮被 cron 门挡下");
  assert.equal(service.listLlmAudits()[0].error_message, "cron-session");
  assert.equal(service.getDistillCursor(s.id) ?? null, null, "游标没动");

  // 同一分钟内把开关打开（改的是同一个 config 对象，等价于用户经面板/配置关掉门卫）。
  config.distillSkipCronSessions = false;
  await h(s, TURN_END);
  assert.equal(calls.length, 1, "如果被挡那轮占了间隔点，这里会再报 min-interval（间隔 1 分钟）");
  assert.ok(store.count() > 0, "留在窗口里的内容整窗蒸掉");
  assert.notEqual(service.listLlmAudits()[0].error_message, "min-interval");
  summarizer.dispose();
});

test("#828 手动 summarizeNow 与回填旁路同样受这道门约束（同一条 summarize 门卫）", async () => {
  const { calls, service, store, summarizer } = setup();
  const s1 = cronSession("cron-exec-manual-1111");
  await summarizer.summarizeNow(s1, TURN_END);
  assert.equal(calls.length, 0, "手动触发也得过门卫");
  assert.equal(service.listLlmAudits()[0].error_message, "cron-session");

  // bypassImported 只给回填绕导入门（#688），不该顺带绕开 cron 门。
  const s2 = cronSession("cron-exec-backfill-2222");
  await summarizer.summarizeNow(s2, TURN_END, { bypassImported: true });
  assert.equal(calls.length, 0, "bypassImported 不能绕过 cron 门");
  const rows = service.listLlmAudits();
  assert.ok(rows.some((r) => r.error_message === "cron-session" && r.status === "skipped"));
  assert.equal(store.count(), 0);
  summarizer.dispose();
});

test("#828 只认 id 前缀不认来源：人工 id 的会话即使带 dsh-cron 来源事件也照常蒸", async () => {
  const { events, calls, store, service, summarizer } = setup();
  const s = {
    id: "s-existing-human-42",
    requestHeader: () => ({ config: testConfig({ provider: "deepseek", model: "deepseek-chat" }) }),
    events: [
      userMessage("人工接着聊：定时巡检脚本怎么改", 1),
      {
        seq: 2,
        type: "assistant/message",
        data: { message: { source: { kind: "assistant" }, content: [{ type: "text", text: "先看任务表" }] } }
      },
      // 持久 cron 续用这条人工会话时追进来的触发消息，来源是 dsh-cron 插件。
      userMessage("执行定时任务 daily-check", 3, { kind: "plugin:dsh-cron", form: "cron-execute" }),
      { seq: 4, type: "turn/end" }
    ]
  };
  await handler(events)(s, { seq: 4, type: "turn/end" });
  assert.equal(calls.length, 1, "按 source 判会误伤被持久 cron 续用的人工会话");
  assert.ok(store.count() > 0);
  assert.equal(service.listLlmAudits().some((r) => r.error_message === "cron-session"), false);
  summarizer.dispose();
});

test("#828 只挡 cron 前缀：名字里含 cron-exec 的人工/普通会话与兄弟前缀照常蒸", async () => {
  for (const id of ["s-normal", "my-cron-exec-task-1", "cron-executive-7", "ns:cron-exec-x"]) {
    const { events, calls, store, summarizer } = setup();
    await handler(events)(cronSession(id), TURN_END);
    assert.equal(calls.length, 1, `会话 ${id} 不该被挡`);
    assert.ok(store.count() > 0, `会话 ${id} 照常写入记忆`);
    summarizer.dispose();
  }
});

test("#828 两个门卫独立：项目排除命中先记 excluded-project，cron 会话在被排除项目里仍是跳过", async () => {
  const { events, calls, service, store, summarizer } = setup({ distillExcludeProjects: ["C:/work/private"] });
  const s = cronSession("cron-exec-in-private-uuid");
  s.header = { cwd: "C:\\work\\private\\cron" };
  await handler(events)(s, TURN_END);
  assert.equal(calls.length, 0);
  assert.equal(store.count(), 0);
  assert.equal(service.listLlmAudits()[0].error_message, "excluded-project", "项目门在前，先记它的账");
  summarizer.dispose();
});

test("#828 注入/检索不归这道门管：门卫只拦蒸馏，普通会话照常蒸且旧记忆照样可搜", async () => {
  const { events, calls, service, store, summarizer } = setup();
  const human = cronSession("s-human-9", "我的偏好是每天早上先看日报");
  await handler(events)(human, TURN_END);
  assert.equal(calls.length, 1);
  assert.ok(store.count() > 0);
  const before = service.search("定时巡检");
  assert.ok(Array.isArray(before), "检索接口在 cron 门卫存在时仍可用");

  // cron 会话被挡之后，同一实例的检索照常工作。
  await handler(events)(cronSession("cron-exec-after-uuid"), TURN_END);
  assert.equal(calls.length, 1, "第二个 cron 会话没调模型");
  const again = service.search("定时巡检");
  assert.ok(Array.isArray(again));
  assert.deepEqual(again, before, "cron 门卫不增删任何记忆，检索结果不因它改变");
  summarizer.dispose();
});
