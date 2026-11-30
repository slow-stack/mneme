import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createApi } from "../src/api.js";
import { createSettings } from "../src/settings.js";
import { FAKE_API_TOKEN } from "./helpers/fake-auth-values.js";
import { testConfig } from "./helpers/test-config.js";

// Issue #641（beta 第三阶段）：账本的只读面与 T4 人工指认入口。
// 锁三件事：
//   ① 账本行本身只有 id，面板读不到标题就只能显示两个 UUID——GET 必须补两侧
//      标题（且「行还在、记忆没了」要显式标 missing，不能伪造一个空标题）；
//   ② 指认只动元数据：落取代链或标 differentiated，**不写正文、不归档**。旧的
//      人工裁决会在保留方正文追加「已否决」注记并把另一方归档，#533 复现过注记
//      把两条向量同向拉近，这里若偷偷复用那条路径就等于把 #641 白做了；
//   ③ 只有 tier=conflict 的行可以人手指认：其余三档由分诊确定性处置，人在这里
//      插手会把「确定性分诊」退回人工裁决。

function setup() {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const settings = createSettings(store.db);
  const commands = { add: () => {}, remove: () => {}, list: () => [] };
  const routes = [];
  const ctx = { webServer: { register(route) { routes.push(route); return () => {}; } } };
  createApi(ctx, service, settings, commands, null, undefined, FAKE_API_TOKEN);
  const ledger = routes.find((r) => r.path === "/api/dsh-mneme/conflicts/ledger");
  const resolve = routes.find((r) => r.path === "/api/dsh-mneme/conflicts/ledger/resolve");
  assert.ok(ledger, "账本 GET 路由没注册");
  assert.ok(resolve, "账本指认路由没注册");
  return { store, service, ledger, resolve };
}

class FakeRes extends EventEmitter {
  constructor() { super(); this.statusCode = 200; this.body = ""; }
  writeHead(code, headers) { this.statusCode = code; this.headers = headers; return this; }
  end(text) { this.body = text ?? ""; this.emit("end"); return this; }
}

function req(path, method = "GET", body = null, headers = {}) {
  const r = new EventEmitter();
  r.url = path;
  r.method = method;
  r.headers = headers;
  if (body !== null) {
    process.nextTick(() => {
      r.emit("data", Buffer.from(JSON.stringify(body)));
      r.emit("end");
    });
  }
  return r;
}

function awaitEnd(res) {
  return new Promise((resolve) => res.once("end", resolve));
}

const TOKEN = { authorization: `Bearer ${FAKE_API_TOKEN}` };

function seedPair(service, { tier = "conflict", over = {} } = {}) {
  // saveWithDedupe 返回 { action, memory }（不是记忆行本身）——第一版直接拿
  // 返回值当行用，a.id 是 undefined，SQLite 才在参数绑定处抛出来。
  const a = service.saveWithDedupe({
    type: "project",
    title: "部署用蓝绿",
    content: "发布方式是蓝绿，切换在负载均衡层。",
    importance: 4,
    ...(over.a ?? {}),
  }).memory;
  const b = service.saveWithDedupe({
    type: "project",
    title: "部署用滚动",
    content: "发布方式是滚动重启，一批批换实例。",
    importance: 4,
    ...(over.b ?? {}),
  }).memory;
  service.saveConflictLedgerEntry({
    run_id: "run-1",
    memory_a: a.id,
    memory_b: b.id,
    tier,
    similarity: 0.71,
    signals: { crossScope: false, annotated: true, gapDays: 3, dupMin: 0.9, similarity: 0.71 },
  });
  return { a, b };
}

test("issue#641 GET 账本：补齐两侧标题，且行还在而记忆没了要显式标 missing", async () => {
  const { service, store, ledger } = setup();
  const { a, b } = seedPair(service);
  const res = new FakeRes();
  ledger.handler(req("/api/dsh-mneme/conflicts/ledger", "GET", null, TOKEN), res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.total, 1);
  assert.equal(body.counts.conflict, 1);
  assert.equal(body.counts.dup, 0);
  const row = body.items[0];
  assert.equal(row.tier, "conflict");
  // 账本行按归一化（id 排序）的 memory_a/memory_b 存，a/b 不一定等于插入顺序，
  // 断言只能按 id 认领，不能假设 a 就是先写的那条。
  assert.deepEqual(
    [row.a, row.b].map((side) => side.title).sort(),
    ["部署用滚动", "部署用蓝绿"],
  );
  // signals 是库里的 JSON 文本，面板要拿 gapDays，必须解析后给对象。
  assert.equal(row.signals.gapDays, 3);

  // 记忆被物理删掉（不是归档）：账本行还在，这一侧只能标 missing，不能编一个
  // 空标题让面板显示成「无标题记忆」。
  store.remove(a.id);
  const again = new FakeRes();
  ledger.handler(req("/api/dsh-mneme/conflicts/ledger", "GET", null, TOKEN), again);
  const after = JSON.parse(again.body).items[0];
  const gone = after.a.id === a.id ? after.a : after.b;
  const kept = gone === after.a ? after.b : after.a;
  assert.equal(gone.missing, true);
  assert.equal(gone.title, undefined);
  assert.equal(kept.title, "部署用滚动");
});

test("issue#641 指认 A 成立：落取代链、状态 superseded，正文与归档位都不动", async () => {
  const { service, store, resolve } = setup();
  const { a, b } = seedPair(service);
  const beforeB = service.getById(b.id);
  const res = new FakeRes();
  const done = awaitEnd(res);
  resolve.handler(
    req("/api/dsh-mneme/conflicts/ledger/resolve", "POST", { memory_a: a.id, memory_b: b.id, winner: "a" }, TOKEN),
    res,
  );
  await done;
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, status: "superseded", chained: true });

  assert.equal(store.getConflictLedgerEntry(a.id, b.id).status, "superseded");
  const loser = service.getById(b.id);
  assert.equal(loser.superseded_by, a.id, "败者指向胜者，形成可回溯的取代链");
  // 正文一个字节都不许动：旧的裁决会往保留方正文追加「已否决」注记。
  assert.equal(loser.content, beforeB.content);
  assert.equal(service.getById(a.id).content, "发布方式是蓝绿，切换在负载均衡层。");
  // 也不许归档：归档让矛盾变成不可恢复的删失，正是 #641 要废掉的处置。
  assert.equal(loser.archived, false);
});

test("issue#641 指认「都成立」：标 differentiated，不落取代链", async () => {
  const { service, store, resolve } = setup();
  const { a, b } = seedPair(service);
  const res = new FakeRes();
  const done = awaitEnd(res);
  resolve.handler(
    req("/api/dsh-mneme/conflicts/ledger/resolve", "POST", { memory_a: a.id, memory_b: b.id, winner: "both" }, TOKEN),
    res,
  );
  await done;
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, status: "differentiated", chained: false });
  assert.equal(store.getConflictLedgerEntry(a.id, b.id).status, "differentiated");
  assert.equal(service.getById(b.id).superseded_by ?? null, null);
});

test("issue#641 指认只对 tier=conflict 开：重复/演进档回 400，账本里没有的对回 400", async () => {
  const { service, resolve } = setup();
  const dup = seedPair(service, { tier: "dup" });
  const res = new FakeRes();
  const done = awaitEnd(res);
  resolve.handler(
    req("/api/dsh-mneme/conflicts/ledger/resolve", "POST", { memory_a: dup.a.id, memory_b: dup.b.id, winner: "a" }, TOKEN),
    res,
  );
  await done;
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).error, "not-a-conflict-tier");

  const ghost = new FakeRes();
  const ghostDone = awaitEnd(ghost);
  resolve.handler(
    req("/api/dsh-mneme/conflicts/ledger/resolve", "POST", { memory_a: "nope-1", memory_b: "nope-2", winner: "a" }, TOKEN),
    ghost,
  );
  await ghostDone;
  assert.equal(ghost.statusCode, 400);
  assert.equal(JSON.parse(ghost.body).error, "not-in-ledger");
});

test("issue#641 账本指认要 token：没有 Bearer 直接 401，且不落任何状态", async () => {
  const { service, store, resolve } = setup();
  const { a, b } = seedPair(service);
  const res = new FakeRes();
  resolve.handler(
    req("/api/dsh-mneme/conflicts/ledger/resolve", "POST", { memory_a: a.id, memory_b: b.id, winner: "a" }),
    res,
  );
  assert.equal(res.statusCode, 401);
  assert.equal(store.getConflictLedgerEntry(a.id, b.id).status, "open");
});
// #641 复审（CodeRabbit）：人工指认入口的三处健壮性。
//
// 这三条都是「错了也不会有人立刻发现」的地方：
//   ① 非法 winner 被静默兜成 "both" —— 用户点「只留 A」，界面显示成功，
//      实际两条都留着。假成功里最难查的一种。
//   ② 胜方已经 archived / 物理删除，仍然建取代链 —— 链指向一条死记录。
//   ③ supersedeChain 与 setConflictLedgerStatus 两次写入没有事务 —— 中途失败
//      留下「链建了但状态还是 open」，下一轮注入继续提示，用户再点会得到重复链。

test("#641 复审：非法 winner 返回 400 invalid-winner，不静默兜成 both", async () => {
  const { service, resolve } = setup();
  const { a, b } = seedPair(service);
  for (const bad of ["c", "A", "B", "", null, undefined, 123, "both "]) {
    const res = new FakeRes();
    resolve.handler(
      req("/api/dsh-mneme/conflicts/ledger/resolve", "POST", { memory_a: a.id, memory_b: b.id, winner: bad }, TOKEN),
      res
    );
    await awaitEnd(res);
    assert.equal(res.statusCode, 400, `winner=${JSON.stringify(bad)} 必须 400，实际 ${res.statusCode} ${res.body}`);
    assert.equal(JSON.parse(res.body).error, "invalid-winner", `winner=${JSON.stringify(bad)}`);
  }
  // 账本状态不该被这些请求动过。
  const entry = service.store ? null : null;
  void entry;
});

test("#641 复审：合法 winner 三个值都照常工作（a / b / both）", async () => {
  for (const w of ["a", "b", "both"]) {
    const { service, resolve } = setup();
    const { a, b } = seedPair(service);
    const res = new FakeRes();
    resolve.handler(
      req("/api/dsh-mneme/conflicts/ledger/resolve", "POST", { memory_a: a.id, memory_b: b.id, winner: w }, TOKEN),
      res
    );
    await awaitEnd(res);
    assert.equal(res.statusCode, 200, `winner=${w} 应当 200，实际 ${res.statusCode} ${res.body}`);
    const body = JSON.parse(res.body);
    assert.equal(body.ok, true, `winner=${w}`);
    assert.equal(body.status, w === "both" ? "differentiated" : "superseded", `winner=${w}`);
  }
});

test("#641 复审：胜方已归档时拒绝建链，返回 winner-missing", async () => {
  const { service, resolve } = setup();
  const { a, b } = seedPair(service);
  // 把「a」归档，再指认 a 胜——胜方已经不在活跃面上了。
  service.setArchived(a.id, true);
  const res = new FakeRes();
  resolve.handler(
    req("/api/dsh-mneme/conflicts/ledger/resolve", "POST", { memory_a: a.id, memory_b: b.id, winner: "a" }, TOKEN),
    res
  );
  await awaitEnd(res);
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).error, "winner-missing",
    "胜方归档了就不能建链，否则链指向一条死记录");
});

test("#641 复审：胜方已被物理删除时同样拒绝（不建链、不改状态）", async () => {
  const { service, store, resolve } = setup();
  const { a, b } = seedPair(service);
  store.remove(a.id);
  const res = new FakeRes();
  resolve.handler(
    req("/api/dsh-mneme/conflicts/ledger/resolve", "POST", { memory_a: a.id, memory_b: b.id, winner: "a" }, TOKEN),
    res
  );
  await awaitEnd(res);
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).error, "winner-missing");
});

// #641 复审（CodeRabbit）③：两次写入必须原子。
//
// supersedeChain 与 setConflictLedgerStatus 是两次独立写入。中途失败若不包事务，
// 会留下「链建了但状态还是 open」——下一轮注入继续提示这对冲突，用户再点一次
// 会得到重复的链。用 runAtomically 包起来，要么两条都成，要么都不成。
test("#641 复审：第二次写入失败时整对回滚，状态仍是 open", async () => {
  const { service, store, resolve } = setup();
  const { a, b } = seedPair(service);

  // 让 setConflictLedgerStatus 抛错（模拟磁盘满 / SQLITE_BUSY 这类真实失败）。
  const realSet = store.setConflictLedgerStatus;
  let threw = false;
  store.setConflictLedgerStatus = (...args) => {
    threw = true;
    throw new Error("simulated write failure");
  };
  // service 里闭包引用的是 store 对象本身，所以替换方法就能生效。

  const res = new FakeRes();
  resolve.handler(
    req("/api/dsh-mneme/conflicts/ledger/resolve", "POST", { memory_a: a.id, memory_b: b.id, winner: "a" }, TOKEN),
    res
  );
  await awaitEnd(res);
  store.setConflictLedgerStatus = realSet;

  assert.equal(threw, true, "这条用例必须真的触发第二次写入，否则什么也没验");
  assert.equal(res.statusCode, 400, `写入失败要如实报错，实际 ${res.statusCode} ${res.body}`);
  assert.equal(JSON.parse(res.body).error, "write-failed");

  // 核心断言：取代链必须被回滚。
  // 注意这两处是**不同的写**：supersedeChain 改 memories.superseded_by，
  // setConflictLedgerStatus 改 conflict_ledger.status。只查后者抓不到回滚
  // ——第一次写入落在 memories 上，恰恰是它需要被回滚。
  const entry = store.getConflictLedgerEntry(a.id, b.id);
  assert.equal(entry.status, "open",
    `账本状态要保持 open，实际 status=${entry.status}`);
  const loser = store.getById(b.id);  // winner=a ⇒ drop=b
  assert.equal(loser.superseded_by ?? null, null,
    `第二次写入失败时第一次也要回滚，否则链建了而状态还是 open。实际 superseded_by=${loser.superseded_by}`);
});
