// #827 验收：distillExcludeProjects 同一份名单覆盖日记全链路。
//
// 钉的是一类静默病：排除项目的会话仍然被登记进 agents/sessions.json、仍然把
// 转录/记忆素材送进模型、仍然落一篇正文——界面上一切正常，只是「被排除的」内容
// 悄悄进了日记。所以每条用例都同时断言「没发生什么」（不调模型、不写文件、
// 不登记、不写账本）与「没误伤什么」（兄弟路径/未标注/global 行照常）。
//
// 夹具全部是本文件内的最小替身，不依赖 test/diary.test.js 的内部函数。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDiaryAutoRun } from "../src/diary/auto.js";
import { createDiaryComposer } from "../src/diary/compose.js";
import { collectSessionTranscript } from "../src/diary/session-provider.js";
import { collectMemoryMaterial } from "../src/diary/memory-provider.js";
import { settleAgent, readAgentSessions, writeAgentSessions, personaAgentNames, backfillColdSessions } from "../src/diary/agent-bucket.js";
import { diaryAgentDir, diaryRootAuditPath, agentsRoot, diaryDir, diaryAuditPath } from "../src/diary/dir.js";
import { createStore } from "../src/store.js";

const tmp = mkdtempSync(join(tmpdir(), "mneme-827-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

function fresh(name) {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// ------------------------------------------------------------------ 替身

/** 让出一帧：auto 的 flush 在 setTimeout(0) 里，等它把队列排空。 */
const drain = () => new Promise((resolve) => setTimeout(resolve, 15));

async function settle(auto) {
  for (let i = 0; i < 100 && auto.pendingCount() > 0; i += 1) await drain();
  await drain();
}

function autoCtx() {
  const handlers = new Map();
  return {
    handlers,
    ctx: {
      logger: { info() {}, warn() {}, warning() {} },
      on(event, fn) {
        handlers.set(event, fn);
        return () => handlers.delete(event);
      }
    }
  };
}

function fakeCtx() {
  const calls = [];
  return {
    calls,
    ctx: {
      agentDefaultModel: { currentSelection: () => ({ provider: "test-provider", model: "test-model" }) },
      llm: {
        async *stream(options) {
          calls.push(options);
          yield { type: "text-delta", text: "今天把日记的排除名单接通了，项目目录命中之后整条链路都不再收素材。".repeat(4) };
        }
      }
    }
  };
}

const ev = (type, at, payload) => ({ seq: Math.random(), type, at, data: payload });
const userEv = (at, text) => ev("user/message", at, { content: [{ type: "text", text }], source: { kind: "user" } });
const botEv = (at, text) => ev("assistant/message", at, { message: { content: [{ type: "text", text }] } });

/** 最小会话：header.cwd 决定项目归属，snapshotEvents 可被计数（证明「读事件前就挡」）。 */
function sessionOf(cwd, events = [], { id = "s1", preset = "Amarre" } = {}) {
  let reads = 0;
  return {
    id,
    header: { cwd, agentPreset: preset },
    reads: () => reads,
    snapshotEvents: () => {
      reads += 1;
      return events;
    }
  };
}

/** 真实身份落定器（与 index.js 接线同形）：验证「排除项目在 agentResolver 之前挡掉」。 */
function realResolver(memoryDir) {
  const root = agentsRoot({ memoryDir });
  const knownNames = personaAgentNames({ getPersona: () => ({ default: { name: "默认" }, byAgent: { Amarre: { name: "Amarre" } } }) });
  const calls = [];
  const resolve = (session) => {
    calls.push(session?.id ?? null);
    return settleAgent({ root, session, knownNames });
  };
  return { resolve, calls, root };
}

// ------------------------------------------------------------------ 一、触发侧

test("#827 auto：排除项目的 turn/end 不调 agentResolver、不登记 sessions.json、不排队、不写总账", async () => {
  const memoryDir = fresh("auto-excluded");
  const { ctx, handlers } = autoCtx();
  const { resolve, calls, root } = realResolver(memoryDir);
  const composed = [];
  const notes = [];
  const auto = createDiaryAutoRun({
    ctx,
    composer: {
      compose: async (input) => {
        composed.push(input);
        return { status: "written" };
      },
      noteFailure: (row) => notes.push(row)
    },
    agentResolver: resolve,
    excludeProjects: ["D:\\private"],
    now: () => 1_000_000
  });
  const fn = handlers.get("session/event");
  assert.ok(fn, "auto 必须注册 session/event");

  // 命中：同一目录、子目录、大小写/分隔符差异都算。
  for (const cwd of ["D:\\private", "D:\\private\\sub", "d:/PRIVATE/", "D:/private//deep"]) {
    fn(sessionOf(cwd, [], { id: "s-hit" }), { type: "turn/end" });
  }
  assert.equal(calls.length, 0, "排除项目的会话连身份解析都不该进");
  assert.equal(auto.pendingCount(), 0, "不排队");
  assert.equal(notes.length, 0, "不写总账（这是「不该收」，不是失败）");
  await settle(auto);
  assert.equal(composed.length, 0, "不触发 compose");
  assert.deepEqual(readAgentSessions(root), {}, "sessions.json 不该被写");
  assert.equal(existsSync(join(root, "sessions.json")), false, "索引文件整个不存在");

  // 未命中：兄弟前缀（private-public）不能误伤；正常项目照常登记并触发。
  fn(sessionOf("D:\\private-public", [], { id: "s-ok" }), { type: "turn/end" });
  assert.deepEqual(calls, ["s-ok"], "只解析了未命中的那条");
  assert.equal(auto.pendingCount(), 1, "未命中项目进入队列");
  await settle(auto);
  assert.equal(composed.length, 1);
  assert.equal(composed[0].projectRoot, undefined, "turn/end 只走 agent 维度");
  assert.equal(composed[0].agentId, "Amarre");
  assert.equal(readAgentSessions(root)["s-ok"].agent, "Amarre");
  assert.equal(readAgentSessions(root)["s-hit"], undefined, "排除项目的会话从未落定");
  auto();
});

test("#827 auto：非 turn/end 事件在排除判定之前就被忽略；无 cwd 的会话不受影响", async () => {
  const { ctx, handlers } = autoCtx();
  const { resolve, calls } = realResolver(fresh("auto-nonturn"));
  const composed = [];
  const auto = createDiaryAutoRun({
    ctx,
    composer: { compose: async (input) => { composed.push(input); return { status: "written" }; } },
    agentResolver: resolve,
    excludeProjects: ["D:\\private"]
  });
  const fn = handlers.get("session/event");
  // 非 turn/end：即使 cwd 命中，也不该进 agentResolver。
  fn(sessionOf("D:\\private", [], { id: "s-x" }), { type: "turn/start" });
  assert.equal(calls.length, 0);
  // 没有 cwd：isExcludedProject 判 false，会话照常按 preset 归属。
  fn(sessionOf(undefined, [], { id: "s-nocwd" }), { type: "turn/end" });
  assert.deepEqual(calls, ["s-nocwd"]);
  await settle(auto);
  assert.equal(composed.length, 1);
  assert.equal(composed[0].agentId, "Amarre");
  auto();
});

test("#827 auto：sessionGate 关着的会话仍然先于排除判定被挡（无痕语义不变）", () => {
  const { ctx, handlers } = autoCtx();
  const { resolve, calls } = realResolver(fresh("auto-gated"));
  const auto = createDiaryAutoRun({
    ctx,
    composer: { compose: async () => ({ status: "written" }) },
    agentResolver: resolve,
    excludeProjects: ["D:\\private"],
    sessionGate: { isOff: () => true }
  });
  handlers.get("session/event")(sessionOf("D:\\private", [], { id: "s-g" }), { type: "turn/end" });
  assert.equal(calls.length, 0, "闸门关着的会话不进解析（原本就是这样）");
  assert.equal(auto.pendingCount(), 0);
  auto();
});

test("#827 auto：runNow 是入口第二道闸——排除项目直调也不跑 compose", async () => {
  const { ctx } = autoCtx();
  const seen = [];
  const auto = createDiaryAutoRun({
    ctx,
    composer: { compose: async (input) => { seen.push(input); return { status: "written" }; } },
    excludeProjects: ["D:\\private"]
  });
  assert.equal(auto.runNow("D:\\private", "manual"), null, "命中项目直接返回 null");
  assert.equal(auto.runNow("D:\\private\\sub\\deep", "manual"), null);
  assert.equal(seen.length, 0);
  // 兄弟前缀照常。
  await auto.runNow("D:\\private-public", "manual");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].projectRoot, "D:\\private-public");
  auto();
});

test("#827 auto：项目维度启动补写跳过排除项目；未命中的照补", async () => {
  const { ctx } = autoCtx();
  const seen = [];
  const auto = createDiaryAutoRun({
    ctx,
    composer: { compose: async (input) => { seen.push(input); return { status: "written" }; } },
    excludeProjects: ["D:\\private"]
  });
  await auto.catchUp(["D:\\private", "D:\\private\\sub", "D:\\ok", "D:\\private-public"]);
  assert.deepEqual(seen.map((x) => x.projectRoot), ["D:\\ok", "D:\\private-public"]);
  assert.deepEqual(seen.map((x) => x.trigger), ["startup", "startup"]);
  auto();
});

test("#827 auto：项目维度定时巡检（无 agentResolver）跳过排除项目", async () => {
  const { ctx } = autoCtx();
  const seen = [];
  const auto = createDiaryAutoRun({
    ctx,
    composer: { compose: async (input) => { seen.push(input); return { status: "written" }; } },
    everyMs: 60 * 60 * 1000,
    listProjects: () => ["D:\\private", "D:\\ok"],
    excludeProjects: ["D:\\private"],
    now: () => 1_000_000
  });
  await auto.tickNow();
  await settle(auto);
  assert.deepEqual(seen.map((x) => x.projectRoot), ["D:\\ok"]);
  assert.equal(seen[0].trigger, "timer");
  auto();
});

// ------------------------------------------------------------------ 二、转录采集

test("#827 collectSessionTranscript：命中排除项目在读事件之前就返回 excluded-project", () => {
  const session = sessionOf("D:\\private", [userEv(new Date(2026, 10, 7, 9).getTime(), "不该被读出来的正文")]);
  for (const exclude of [["D:\\private"], ["d:/private/"], ["D:/private//"], ["D:\\private\\"]]) {
    const got = collectSessionTranscript({ session, dateLocal: "2026-11-07", excludeProjects: exclude });
    assert.deepEqual(got, { error: "excluded-project" });
  }
  assert.equal(session.reads(), 0, "排除判定必须在 snapshotEvents 之前，否则事件已经被读出来了");
  // 名单项是会话 cwd 的**子目录**时不算命中：只有祖先（或自身）才排除，与蒸馏门卫同口径。
  const deeper = collectSessionTranscript({ session, dateLocal: "2026-11-07", excludeProjects: ["D:\\private\\nested"] });
  assert.equal(deeper.error, undefined, "排除子目录不该反向命中父目录会话");
  assert.equal(session.reads(), 1);
  // 未命中：正常读事件并返回素材。
  const ok = collectSessionTranscript({ session, dateLocal: "2026-11-07", excludeProjects: ["D:\\other"] });
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.items.map((i) => i.text), ["不该被读出来的正文"]);
  assert.equal(session.reads(), 2, "第一次未命中已读过一次，这里再读一次");
  // 名单为空 / 缺省：行为不变。
  assert.equal(collectSessionTranscript({ session, excludeProjects: [] }).items.length, 1);
  // sessionGate 仍排在前面：无痕原因不被改写成 excluded-project。
  const gated = collectSessionTranscript({ session, excludeProjects: ["D:\\private"], sessionGate: { isOff: () => true } });
  assert.deepEqual(gated, { error: "session-gated" });
});

// ------------------------------------------------------------------ 三、记忆素材

const TZ = -new Date().getTimezoneOffset(); // 分钟，东区为正
function localIso(day, hh, mm = 0, ss = 0) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${day}T${pad(hh)}:${pad(mm)}:${pad(ss)}`;
}

function insertMemory(store, { id, type = "project", title, content, source, created, workspaceScope = null }) {
  store.db
    .prepare(
      `INSERT INTO memories (id, type, title, content, importance, source, created_at, occurred_at, updated_at, forgotten, archived, epistemic_status, workspace_scope)
       VALUES (?, ?, ?, ?, 3, ?, ?, ?, ?, 0, 0, 'subjective', ?)`
    )
    .run(id, type, title, content, source, created, created, created, workspaceScope);
}

const DAY = "2026-11-08";

function materialWindow() {
  return { dayStart: `${DAY} 00:00:00`, dayEnd: `${DAY} 23:59:59`, bandLo: -TZ - 10, bandHi: -TZ + 10, offsetMinutes: TZ };
}

test("#827 store.diaryMaterial：按 workspace_scope 排除命中项目，保留 global/*/未标注", () => {
  const store = createStore(":memory:");
  insertMemory(store, { id: "m-priv", title: "私密", content: "排除项目的行", source: "session:a1", created: localIso(DAY, 9), workspaceScope: "D:\\private" });
  insertMemory(store, { id: "m-sub", title: "子目录", content: "排除项目子目录的行", source: "session:a1", created: localIso(DAY, 10), workspaceScope: "d:/PRIVATE/sub" });
  insertMemory(store, { id: "m-sib", title: "兄弟", content: "兄弟前缀项目", source: "session:a1", created: localIso(DAY, 11), workspaceScope: "D:\\private-public" });
  insertMemory(store, { id: "m-global", title: "全局", content: "global 行", source: "session:a1", created: localIso(DAY, 12), workspaceScope: "global" });
  insertMemory(store, { id: "m-star", title: "星号", content: "星号行", source: "session:a1", created: localIso(DAY, 13), workspaceScope: "*" });
  insertMemory(store, { id: "m-null", title: "未标注", content: "NULL 行", source: "session:a1", created: localIso(DAY, 14), workspaceScope: null });

  const all = store.diaryMaterial({ ids: ["a1"], limit: 400, excludeTypes: [], ...materialWindow() });
  assert.equal(all.total, 6, "不传名单时一条不少");
  const filtered = store.diaryMaterial({ ids: ["a1"], limit: 400, excludeTypes: [], excludeProjects: ["D:\\private"], ...materialWindow() });
  assert.equal(filtered.total, 4, "被排除的 2 行不进 total");
  assert.deepEqual(filtered.rows.map((r) => r.title), ["兄弟", "全局", "星号", "未标注"]);
  // 名单为空数组 = 不过滤（缺省行为不变）。
  assert.equal(store.diaryMaterial({ ids: ["a1"], limit: 400, excludeTypes: [], excludeProjects: [], ...materialWindow() }).total, 6);
  store.close();
});

test("#827 store.diaryMaterial：排除发生在 LIMIT 之前——被排除的行不占名额，total/truncated 如实", () => {
  const store = createStore(":memory:");
  // 前 3 条（最早）属于排除项目：若先 LIMIT 再过滤，它们会把名额占光，剩下的只剩 1 条。
  for (let i = 0; i < 3; i += 1) {
    insertMemory(store, { id: "ex" + i, title: "排除" + i, content: "x", source: "session:a1", created: localIso(DAY, 8 + i), workspaceScope: "D:\\private" });
  }
  insertMemory(store, { id: "ok1", title: "保留1", content: "x", source: "session:a1", created: localIso(DAY, 12), workspaceScope: "D:\\ok" });
  insertMemory(store, { id: "ok2", title: "保留2", content: "x", source: "session:a1", created: localIso(DAY, 13), workspaceScope: "D:\\ok" });

  const filtered = store.diaryMaterial({ ids: ["a1"], limit: 1, excludeTypes: [], excludeProjects: ["D:\\private"], ...materialWindow() });
  assert.equal(filtered.total, 2, "过滤后的 total 是 2，不是 5");
  assert.deepEqual(filtered.rows.map((r) => r.title), ["保留1"], "LIMIT 1 取到的是过滤后的第一条，不是被排除行占完名额后的空/错行");
  store.close();
});

test("#827 collectMemoryMaterial：excludeProjects 透传到 store，结果与 store 口径一致", () => {
  const store = createStore(":memory:");
  insertMemory(store, { id: "p1", title: "排除行", content: "不该进 prompt", source: "session:a1", created: localIso(DAY, 9), workspaceScope: "D:\\private" });
  insertMemory(store, { id: "k1", title: "保留行", content: "该进 prompt", source: "session:a1", created: localIso(DAY, 10), workspaceScope: "D:\\ok" });
  const service = { diaryMaterial: (p) => store.diaryMaterial(p) };
  const got = collectMemoryMaterial({ service, sessionIds: ["a1"], dateLocal: DAY, excludeProjects: ["D:\\private"], tzOffsetMinutes: TZ });
  assert.equal(got.error, undefined);
  assert.equal(got.total, 1);
  assert.equal(got.used, 1);
  assert.equal(got.truncated, false);
  assert.equal(got.items.length, 1);
  assert.match(got.items[0].text, /保留行/);
  assert.doesNotMatch(got.items[0].text, /排除行/);
  // 不传名单时两条都在（缺省行为不变）。
  const all = collectMemoryMaterial({ service, sessionIds: ["a1"], dateLocal: DAY, tzOffsetMinutes: TZ });
  assert.equal(all.total, 2);
  store.close();
});

// ------------------------------------------------------------------ 四、compose 项目模式

function writeInbox(dir, rows) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "qq-inbox.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
}

function inboxLine(ts, text) {
  return {
    v: 1,
    ts,
    kind: "message",
    frame: {
      post_type: "message",
      message: [{ type: "text", data: { text } }],
      raw_message: text,
      sender: { user_id: "1****", nickname: "n" },
      decision: { stage: "dispatch", ok: true, reason: "r" }
    }
  };
}

function diaryConfig(overrides = {}) {
  return {
    diaryEnabled: true,
    language: "zh",
    documentMemoryEnabled: false,
    diaryMemoryExcludeTypes: ["constraint", "preference"],
    ...overrides
  };
}

test("#827 compose 项目模式：projectRoot 命中 → skipped/excluded-project，不调模型、不写正文、不写账本、不回退 inbox", async () => {
  const memoryDir = fresh("compose-proj-excluded");
  const inboxDir = fresh("compose-proj-excluded-inbox");
  const { ctx, calls } = fakeCtx();
  const composer = createDiaryComposer({
    ctx,
    config: diaryConfig({ diaryInboxDir: inboxDir, distillExcludeProjects: ["D:\\private"] }),
    memoryDir,
    settings: null,
    now: () => new Date(2026, 10, 8, 20)
  });
  // 当天 inbox 里有一条合格消息：如果排除只在「会话转录」那一层做，这里会兜底写出一篇。
  writeInbox(inboxDir, [inboxLine(new Date(2026, 10, 8, 9).getTime(), "inbox 兜底素材")]);
  const result = await composer.compose({ trigger: "rollover", projectRoot: "D:\\private" });
  assert.equal(result.ok, true);
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "excluded-project");
  assert.equal(calls.length, 0, "命中排除项目一次模型都不该调");
  const dir = diaryDir({ memoryDir, projectRoot: "D:\\private" });
  assert.equal(existsSync(dir) && readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).length > 0, false, "没有正文");
  assert.equal(existsSync(diaryAuditPath(dir)), false, "桶内 runs.jsonl 不该出现");
  assert.equal(existsSync(diaryRootAuditPath({ memoryDir })), false, "总账也不该出现");
  // 兄弟前缀不被误伤：同一份配置下正常写出。
  const okDir = fresh("compose-proj-sibling");
  const ok = createDiaryComposer({
    ctx,
    config: diaryConfig({ diaryInboxDir: okDir }),
    memoryDir: fresh("compose-proj-sibling-mem"),
    settings: null,
    now: () => new Date(2026, 10, 8, 20)
  });
  writeInbox(okDir, [inboxLine(new Date(2026, 10, 8, 9).getTime(), "正常项目的 inbox 素材")]);
  // 注意：ok 这份 composer 没配名单，只验证同一 inbox 能写出，排除不是全局关闭。
  const written = await ok.compose({ trigger: "rollover", projectRoot: "D:\\private-public" });
  assert.equal(written.status, "written");
});

test("#827 compose 项目模式：projectRoot 没命中但 session.header.cwd 命中 → 同样 skip，不落 inbox", async () => {
  const memoryDir = fresh("compose-sess-excluded");
  const inboxDir = fresh("compose-sess-excluded-inbox");
  const { ctx, calls } = fakeCtx();
  const composer = createDiaryComposer({
    ctx,
    config: diaryConfig({ diaryInboxDir: inboxDir, distillExcludeProjects: ["D:\\private"] }),
    memoryDir,
    settings: null,
    now: () => new Date(2026, 10, 8, 20)
  });
  writeInbox(inboxDir, [inboxLine(new Date(2026, 10, 8, 9).getTime(), "inbox 兜底素材")]);
  const at = new Date(2026, 10, 8, 9).getTime();
  const session = sessionOf("D:\\private", [userEv(at, "私密会话正文"), botEv(at, "回答")]);
  const result = await composer.compose({ trigger: "rollover", projectRoot: "D:\\some-other-root", session, agentId: "Amarre" });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "excluded-project");
  assert.equal(calls.length, 0);
  assert.equal(session.reads(), 0, "会话事件不该被读");
  const dir = diaryDir({ memoryDir, projectRoot: "D:\\some-other-root" });
  assert.equal(existsSync(diaryAuditPath(dir)), false, "桶内 runs.jsonl 不该出现");
  assert.equal(existsSync(diaryRootAuditPath({ memoryDir })), false);
});

test("#827 compose 项目模式：手动 trigger 同样被挡（排除不看日期语义）", async () => {
  const memoryDir = fresh("compose-manual-excluded");
  const { ctx, calls } = fakeCtx();
  const composer = createDiaryComposer({
    ctx,
    config: diaryConfig({ distillExcludeProjects: ["D:\\private"] }),
    memoryDir,
    settings: null,
    now: () => new Date(2026, 10, 8, 20)
  });
  const result = await composer.compose({ trigger: "manual", projectRoot: "D:\\private", session: sessionOf("D:\\private", [userEv(Date.now(), "正文")]) });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "excluded-project");
  assert.equal(calls.length, 0);
});

test("#827 compose 项目模式：未命中项目且名单非空时，正常项目照写（名单不是「全关」）", async () => {
  const memoryDir = fresh("compose-ok-with-list");
  const { ctx, calls } = fakeCtx();
  const composer = createDiaryComposer({
    ctx,
    config: diaryConfig({ distillExcludeProjects: ["D:\\private"] }),
    memoryDir,
    settings: null,
    now: () => new Date(2026, 10, 8, 20)
  });
  const at = new Date(2026, 10, 8, 9).getTime();
  const result = await composer.compose({
    trigger: "rollover",
    projectRoot: "D:\\ok",
    session: sessionOf("D:\\ok", [userEv(at, "正常项目里聊了日记排除"), botEv(at, "记下来了")]),
    agentId: "Amarre"
  });
  assert.equal(result.status, "written");
  assert.equal(calls.length, 1);
  const text = readFileSync(result.path, "utf8");
  assert.match(text, /source: session/);
});

// ------------------------------------------------------------------ 五、compose agentMode（按行排除）

test("#827 compose agentMode：排除项目的记忆行不进 prompt，其余照进；total/截断反映过滤后条数", async () => {
  const memoryDir = fresh("compose-agent-excluded");
  const store = createStore(":memory:");
  insertMemory(store, { id: "ex1", title: "排除项目痕迹", content: "SECRET-PRIVATE-LINE", source: "session:a1", created: localIso(DAY, 9), workspaceScope: "D:\\private" });
  insertMemory(store, { id: "ex2", title: "排除子目录痕迹", content: "SECRET-SUB-LINE", source: "session:session-a1", created: localIso(DAY, 10), workspaceScope: "d:/private/sub" });
  insertMemory(store, { id: "ok1", title: "正常项目痕迹", content: "KEEP-OK-LINE", source: "session:a1", created: localIso(DAY, 11), workspaceScope: "D:\\ok" });
  insertMemory(store, { id: "gl1", title: "全局痕迹", content: "KEEP-GLOBAL-LINE", source: "session:session-a1", created: localIso(DAY, 12), workspaceScope: "global" });

  const { ctx, calls } = fakeCtx();
  const composer = createDiaryComposer({
    ctx,
    config: diaryConfig({ distillExcludeProjects: ["D:\\private"] }),
    memoryDir,
    service: { diaryMaterial: (p) => store.diaryMaterial(p) },
    settings: null,
    now: () => new Date(2026, 10, 8, 20)
  });
  writeAgentSessions(agentsRoot({ memoryDir }), { a1: { agent: "Amarre", title: "Amarre · 记忆研究", source: "user" } });
  const result = await composer.compose({ trigger: "manual", agentMode: true, agentId: "Amarre" });
  assert.equal(result.status, "written");
  assert.equal(result.source, "memories");
  assert.equal(result.items, 2, "4 条里排除 2 条，剩 2 条");
  assert.equal(calls.length, 1);
  const prompt = calls[0].messages.map((m) => m.content.map((c) => c.text ?? "").join("")).join("\n");
  assert.match(prompt, /KEEP-OK-LINE/, "正常项目行必须进 prompt");
  assert.match(prompt, /KEEP-GLOBAL-LINE/, "global 行保留");
  assert.doesNotMatch(prompt, /SECRET-PRIVATE-LINE/, "排除项目的行绝不进 prompt");
  assert.doesNotMatch(prompt, /SECRET-SUB-LINE/);
  // 落盘正文由 fakeCtx 的固定 body 生成，不含素材；审计账本里的 items 必须是过滤后的 2。
  const dir = diaryAgentDir({ memoryDir, agentId: "Amarre" });
  const audit = JSON.parse(readFileSync(join(dir, "runs.jsonl"), "utf8").trim().split("\n").pop());
  assert.equal(audit.items, 2);
  store.close();
});

test("#827 compose agentMode：素材过滤后为 0 条 → 不调模型、skip no-material", async () => {
  const memoryDir = fresh("compose-agent-all-excluded");
  const store = createStore(":memory:");
  insertMemory(store, { id: "only-ex", title: "只剩排除行", content: "SECRET-ONLY", source: "session:a1", created: localIso(DAY, 9), workspaceScope: "D:\\private" });
  const { ctx, calls } = fakeCtx();
  const composer = createDiaryComposer({
    ctx,
    config: diaryConfig({ distillExcludeProjects: ["D:\\private"] }),
    memoryDir,
    service: { diaryMaterial: (p) => store.diaryMaterial(p) },
    settings: null,
    now: () => new Date(2026, 10, 8, 20)
  });
  writeAgentSessions(agentsRoot({ memoryDir }), { a1: { agent: "Amarre", title: "Amarre · 记忆研究", source: "user" } });
  const result = await composer.compose({ trigger: "manual", agentMode: true, agentId: "Amarre" });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "no-material");
  assert.equal(calls.length, 0, "过滤后没素材就不该调模型");
  store.close();
});

// -------------------------------------------------------- backfillColdSessions 冷行回填

function knownAmarre() {
  return new Map([["amarre", "Amarre"]]);
}

test("#827 backfillColdSessions：经 ctx.sessions 拿 cwd，排除项目的冷行不登记，兄弟目录不误伤", () => {
  const memoryDir = fresh("backfill-live-cwd");
  const root = agentsRoot({ memoryDir });
  const live = {
    "cold-private": { header: { cwd: "D:\\private\\sub" } },
    "cold-normal": { header: { cwd: "D:\\work" } },
    "cold-sibling": { header: { cwd: "D:\\private-public" } }
  };
  const ctx = {
    sessionProjections: { list: () => [
      { id: "cold-private", title: "Amarre · 私有目录", source: "user" },
      { id: "cold-normal", title: "Amarre · 正常项目", source: "user" },
      { id: "cold-sibling", title: "Amarre · 兄弟目录", source: "user" }
    ] },
    sessions: { get: (id) => live[id] }
  };
  const settled = backfillColdSessions({ ctx, root, knownNames: knownAmarre(), excludeProjects: ["d:\\private"] });
  assert.equal(settled, 2);
  const map = readAgentSessions(root);
  assert.equal(map["cold-private"], undefined, "排除项目子目录的冷行绝不登记进 sessions.json");
  assert.equal(map["cold-normal"]?.agent, "Amarre");
  assert.equal(map["cold-sibling"]?.agent, "Amarre", "D:\\private-public 不是 D:\\private 的子路径，不能被误伤");
});

test("#827 backfillColdSessions：投影行自带 row.cwd 时直接判排除（大小写与分隔符归一），无需 sessions 存储", () => {
  const memoryDir = fresh("backfill-row-cwd");
  const root = agentsRoot({ memoryDir });
  const ctx = {
    sessionProjections: { list: () => [
      { id: "r1", title: "Amarre · 排除目录", source: "user", cwd: "d:/PRIVATE/" },
      { id: "r2", title: "Amarre · 正常目录", source: "user", cwd: "D:/Work" }
    ] }
  };
  const settled = backfillColdSessions({ ctx, root, knownNames: knownAmarre(), excludeProjects: ["D:\\private"] });
  assert.equal(settled, 1);
  const map = readAgentSessions(root);
  assert.equal(map.r1, undefined);
  assert.equal(map.r2?.agent, "Amarre");
});

test("#827 backfillColdSessions：两处都拿不到 cwd 的冷行按原口径放行，名单为空时行为不变", () => {
  const memoryDir = fresh("backfill-no-cwd");
  const root = agentsRoot({ memoryDir });
  const ctx = {
    sessionProjections: { list: () => [
      { id: "nc1", title: "Amarre · 无 cwd 冷行", source: "user" }
    ] },
    sessions: { get: () => { throw new Error("store boom"); } }
  };
  const settled = backfillColdSessions({ ctx, root, knownNames: knownAmarre(), excludeProjects: ["D:\\private"] });
  assert.equal(settled, 1, "拿不到 cwd 不猜测、不误伤，冷行照常落定（后续触发仍过 cwd 闸）");
  assert.equal(readAgentSessions(root).nc1?.agent, "Amarre");
});

test("#827 backfillColdSessions：src/index.js 接线把 cfg.distillExcludeProjects 传给冷行回填（防漏接回归）", () => {
  const src = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  const idx = src.indexOf("backfillColdSessions({");
  assert.ok(idx > 0, "index.js 里应存在 backfillColdSessions 调用");
  const callBlock = src.slice(idx, idx + 400);
  assert.match(callBlock, /excludeProjects:\s*cfg\.distillExcludeProjects/);
});
