import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createApi } from "../src/api.js";
import { createSettings } from "../src/settings.js";
import { normalizeEntityFilter } from "../src/entity-filter.js";
import { FAKE_API_TOKEN } from "./helpers/fake-auth-values.js";
import { testConfig } from "./helpers/test-config.js";

// #807：记忆/实体面板按工作区筛选（GET /workspaces + /entities?workspaceScope=）
// 与记忆多选批量删除（POST /delete {ids}）。SQL/事务在这里实跑；面板接线由
// test/client.test.js 锁。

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
      r.emit("data", Buffer.from(typeof body === "string" ? body : JSON.stringify(body)));
      r.emit("end");
    });
  }
  return r;
}

function setup(apiToken = "", serviceOverride = null) {
  const store = createStore(":memory:");
  const real = createService({ store, mirror: null, config: testConfig({}) });
  const service = serviceOverride ? serviceOverride(real) : real;
  const settings = createSettings(store.db);
  const commands = { add: () => {}, remove: () => {}, list: () => [] };
  const routes = [];
  const ctx = { webServer: { register(route) { routes.push(route); return () => {}; } } };
  createApi(ctx, service, settings, commands, null, undefined, apiToken);
  return { store, service: real, routes };
}

const getRoute = (routes, path) => routes.find((r) => r.path === path);
const auth = () => ({ authorization: `Bearer ${FAKE_API_TOKEN}` });
const parse = (res) => JSON.parse(res.body);

async function postDelete(routes, body, headers = {}) {
  const res = new FakeRes();
  await getRoute(routes, "/api/dsh-mneme/delete").handler(req("/api/dsh-mneme/delete", "POST", body, headers), res);
  return { status: res.statusCode, body: parse(res) };
}

async function getEntities(routes, qs = "") {
  const res = new FakeRes();
  const suffix = qs ? `&${qs}` : "";
  await getRoute(routes, "/api/dsh-mneme/entities").handler(req(`/api/dsh-mneme/entities?limit=500${suffix}`), res);
  return { status: res.statusCode, body: parse(res) };
}

const names = (out) => out.body.entities.map((e) => e.name).sort();
const generationOf = (store) => store.getMirrorState()?.generation ?? 0;

function makeEntity(store, name, type = "concept") {
  return store.createEntity({ name, type });
}
function addAttr(store, entityId, memoryId, key = "note") {
  return store.saveAttr({ entity_id: entityId, attr_key: key, attr_value: "v", memory_id: memoryId });
}
function addEdge(store, fromId, toId, memoryId) {
  return store.saveRelation({ from_entity: fromId, to_entity: toId, relation_type: "related_to", memory_id: memoryId });
}

// ---------------------------------------------------------------------------
// A. GET /api/dsh-mneme/workspaces — 工作区下拉的选项源
// ---------------------------------------------------------------------------

test("listWorkspaces groups real labels: archived counted, forgotten/blank skipped, count desc then scope asc", () => {
  const { store } = setup();
  const save = (title, scope) => store.save({ type: "project", title, content: `c-${title}`, workspace_scope: scope });

  save("task-1", "/Volumes/Sync/Task");
  save("task-2", "/Volumes/Sync/Task");
  save("task-3", "/Volumes/Sync/Task");
  const taskForgotten = save("task-forgotten", "/Volumes/Sync/Task");
  save("hf-1", "/Volumes/Sync/hong-feng-next");
  save("hf-2", "/Volumes/Sync/hong-feng-next");
  const hfArchived = save("hf-archived", "/Volumes/Sync/hong-feng-next");
  save("work-1", "/Volumes/Sync/Work");
  save("alpha-1", "Alpha");
  save("no-scope", undefined);
  save("empty-scope", "");
  const blank = save("blank-scope", "   ");

  // 归档仍计入工作区计数：只剩归档记忆的工作区不能从下拉里消失。
  store.setArchived(hfArchived.id, true);
  // 永久遗忘行不计（与 /list 默认口径一致）。
  store.setForget(taskForgotten.id, true);
  // 存量脏数据：绕过写入归一化直接落纯空白标签，读取侧也不能把它当成一个工作区。
  store.db.prepare("UPDATE memories SET workspace_scope = ? WHERE id = ?").run("   ", blank.id);

  const list = store.listWorkspaces();
  assert.deepEqual(list, [
    { scope: "/Volumes/Sync/Task", memories: 3 },
    { scope: "/Volumes/Sync/hong-feng-next", memories: 3 },
    { scope: "/Volumes/Sync/Work", memories: 1 },
    { scope: "Alpha", memories: 1 }
  ]);
  // 只暴露下拉需要的两个键，顺序稳定。
  for (const row of list) assert.deepEqual(Object.keys(row).sort(), ["memories", "scope"]);
});

test("GET /workspaces returns the bare array under an open policy, and degrades to [] on an old host", async () => {
  const { store, routes } = setup();
  store.save({ type: "project", title: "a", content: "a", workspace_scope: "/w/one" });
  store.save({ type: "project", title: "b", content: "b", workspace_scope: "/w/one" });
  store.save({ type: "project", title: "c", content: "c", workspace_scope: "/w/two" });

  const route = getRoute(routes, "/api/dsh-mneme/workspaces");
  assert.ok(route, "route must be registered");
  assert.equal(route.policy, "open", "read-only option source, same policy as /entities");

  const res = new FakeRes();
  await route.handler(req("/api/dsh-mneme/workspaces"), res);
  assert.equal(res.statusCode, 200);
  assert.ok(Array.isArray(parse(res)), "body must be a bare array, not {workspaces: [...]}");
  assert.deepEqual(parse(res), [
    { scope: "/w/one", memories: 2 },
    { scope: "/w/two", memories: 1 }
  ]);

  // 老宿主没有 listWorkspaces：回 []，面板只剩「全部工作区」，不抛 500。
  const legacy = setup("", (svc) => new Proxy(svc, {
    get(target, prop, receiver) {
      if (prop === "listWorkspaces" || prop === "removeMany") return undefined;
      return Reflect.get(target, prop, receiver);
    }
  }));
  const legacyRes = new FakeRes();
  await getRoute(legacy.routes, "/api/dsh-mneme/workspaces").handler(req("/api/dsh-mneme/workspaces"), legacyRes);
  assert.equal(legacyRes.statusCode, 200);
  assert.deepEqual(parse(legacyRes), []);

  // 宿主给了非数组（null / 对象）：同样回 []，不能把 null 原样发给面板。
  const weird = setup("", (svc) => new Proxy(svc, {
    get(target, prop, receiver) {
      if (prop === "listWorkspaces") return () => null;
      return Reflect.get(target, prop, receiver);
    }
  }));
  const weirdRes = new FakeRes();
  await getRoute(weird.routes, "/api/dsh-mneme/workspaces").handler(req("/api/dsh-mneme/workspaces"), weirdRes);
  assert.equal(weirdRes.statusCode, 200);
  assert.deepEqual(parse(weirdRes), []);
});

// ---------------------------------------------------------------------------
// B. /entities?workspaceScope= — 归属由 attr / relation 两条边推导
// ---------------------------------------------------------------------------

test("normalizeEntityFilter trims workspaceScope and ignores non-strings", () => {
  assert.equal(normalizeEntityFilter({ workspaceScope: "  /w/a  " }).workspaceScope, "/w/a");
  assert.equal(normalizeEntityFilter({ workspaceScope: 42 }).workspaceScope, "");
  assert.equal(normalizeEntityFilter({ workspaceScope: ["/w/a"] }).workspaceScope, "");
  assert.equal(normalizeEntityFilter().workspaceScope, "", "absent means all workspaces");
  assert.equal(normalizeEntityFilter({ workspaceScope: "   " }).workspaceScope, "");
});

test("entities?workspaceScope= counts attr-edge and relation-edge membership once, keeps archived, drops forgotten", async () => {
  const { store, routes } = setup();
  const task = "/Volumes/Sync/Task";
  const next = "/Volumes/Sync/hong-feng-next";
  const work = "/Volumes/Sync/Work";

  const mTask = store.save({ type: "project", title: "m-task", content: "x", workspace_scope: task });
  const mNext = store.save({ type: "project", title: "m-next", content: "y", workspace_scope: next });
  const mArch = store.save({ type: "project", title: "m-arch", content: "z", workspace_scope: work });
  store.setArchived(mArch.id, true);
  const mForgot = store.save({ type: "project", title: "m-forgot", content: "f", workspace_scope: task });
  store.setForget(mForgot.id, true);
  const mNone = store.save({ type: "project", title: "m-none", content: "n" });

  const eAttr = makeEntity(store, "AttrOnly", "technology");
  const eRelFrom = makeEntity(store, "RelFrom");
  const eRelTo = makeEntity(store, "RelTo");
  const eRelTarget = makeEntity(store, "RelTarget");
  const eBoth = makeEntity(store, "BothEdges");
  const eNext = makeEntity(store, "NextOnly");
  const eArch = makeEntity(store, "ArchivedOnly");
  const eForgot = makeEntity(store, "ForgottenOnly");
  const eNone = makeEntity(store, "NoScope");
  const eDangling = makeEntity(store, "DanglingOnly");

  // 同一实体在同一工作区有多条属性行（不同 key）：EXISTS 不能把它复制成多行。
  addAttr(store, eAttr.id, mTask.id, "k1");
  addAttr(store, eAttr.id, mTask.id, "k2");
  addAttr(store, eBoth.id, mTask.id, "k1");
  // 纯关系边：from 端一条、to 端一条，目标实体只作为另一端被提到。
  addEdge(store, eRelFrom.id, eRelTarget.id, mTask.id);
  addEdge(store, eRelTarget.id, eRelTo.id, mTask.id);
  addEdge(store, eBoth.id, eNext.id, mNext.id);
  addAttr(store, eNext.id, mNext.id, "k1");
  addAttr(store, eArch.id, mArch.id, "k1");
  addAttr(store, eForgot.id, mForgot.id, "k1");
  addAttr(store, eNone.id, mNone.id, "k1");
  addAttr(store, eDangling.id, "deleted-memory", "k1");

  // 全部：空串 = 不加筛选，老行为不变。
  let out = await getEntities(routes, "");
  assert.equal(out.status, 200);
  assert.equal(out.body.total, 10);
  assert.equal(out.body.entities.length, 10);

  // Task：attr 边（eAttr, eBoth）+ 关系边两端（eRelFrom, eRelTarget, eRelTo）。
  // eBoth 只出现一次；eForgot 只挂在已遗忘记忆上，不算。
  out = await getEntities(routes, `workspaceScope=${encodeURIComponent(task)}`);
  assert.equal(out.status, 200);
  assert.equal(out.body.totalExact, true);
  assert.deepEqual(names(out), ["AttrOnly", "BothEdges", "RelFrom", "RelTarget", "RelTo"]);
  assert.equal(out.body.entities.length, out.body.total, "total and slice must agree");
  assert.equal(out.body.entities.filter((e) => e.name === "AttrOnly").length, 1, "EXISTS must not duplicate rows");
  assert.equal(out.body.entities.filter((e) => e.name === "BothEdges").length, 1);
  // 命中数不因另一个工作区里也有 attr 而重复。
  out = await getEntities(routes, `workspaceScope=${encodeURIComponent(next)}`);
  assert.deepEqual(names(out), ["BothEdges", "NextOnly"]);
  assert.equal(out.body.total, 2);

  // 只剩归档记忆的工作区：实体仍要能看见（归档不算「不存在」）。
  out = await getEntities(routes, `workspaceScope=${encodeURIComponent(work)}`);
  assert.deepEqual(names(out), ["ArchivedOnly"]);
  assert.equal(out.body.total, 1);

  // 未知工作区：空集，不回落成全库。
  out = await getEntities(routes, `workspaceScope=${encodeURIComponent("/no/such")}`);
  assert.deepEqual(out.body.entities, []);
  assert.equal(out.body.total, 0);

  // 空白 workspaceScope 等同全部。
  out = await getEntities(routes, "workspaceScope=%20%20");
  assert.equal(out.body.total, 10);

  // 与既有筛选组合：q / type 仍生效，且 total 与切片同一谓词。
  out = await getEntities(routes, `workspaceScope=${encodeURIComponent(task)}&q=Rel`);
  assert.deepEqual(names(out), ["RelFrom", "RelTarget", "RelTo"]);
  assert.equal(out.body.total, 3);
  out = await getEntities(routes, `workspaceScope=${encodeURIComponent(task)}&type=technology`);
  assert.deepEqual(names(out), ["AttrOnly"]);
  assert.equal(out.body.total, 1);

  // 切片截断时 total 仍是完整命中数（不是切片长度）。
  const res = new FakeRes();
  await getRoute(routes, "/api/dsh-mneme/entities").handler(
    req(`/api/dsh-mneme/entities?limit=2&workspaceScope=${encodeURIComponent(task)}`), res
  );
  assert.equal(res.statusCode, 200);
  const sliced = parse(res);
  assert.equal(sliced.entities.length, 2);
  assert.equal(sliced.total, 5, "total must follow the workspace predicate, not the slice");

  // store 层直查同口径（countEntities 与 listEntities 共用谓词）。
  assert.equal(store.countEntities({ workspaceScope: task }), 5);
  assert.equal(store.listEntities({ workspaceScope: task }).length, 5);
  assert.equal(store.countEntities({ workspaceScope: ` ${task} ` }), 5, "filter trims like the route");
});

// ---------------------------------------------------------------------------
// D. POST /api/dsh-mneme/delete {ids:[...]} — 记忆多选批量删除
// ---------------------------------------------------------------------------

test("POST /delete {ids} deletes in one pass, reports missing in request order, and leaves other rows alone", async () => {
  const { store, routes } = setup();
  const a = store.save({ type: "project", title: "keep-me", content: "a" });
  const b = store.save({ type: "project", title: "also-keep", content: "b" });
  const c = store.save({ type: "project", title: "already-forgotten", content: "c" });
  store.setForget(c.id, true);
  const before = store.count();

  // 伴生表：被删行 a 的三张伴生表都要清；b 的必须原样保留。
  store.db.prepare("INSERT INTO pinned_memories (memory_id, created_at, note) VALUES (?, ?, ?)").run(a.id, "2026-01-01T00:00:00.000Z", "pin");
  store.db.prepare("INSERT INTO memory_provenance (memory_id, session_id, seq_start, seq_end, created_at) VALUES (?, 's1', 0, 1, ?)").run(a.id, "2026-01-01T00:00:00.000Z");
  store.db.prepare("INSERT INTO memory_mints (memory_id, run_id, run_type, trigger_source, created_at) VALUES (?, 'r1', 'dream', 'autoDream', ?)").run(a.id, "2026-01-01T00:00:00.000Z");
  store.db.prepare("INSERT INTO pinned_memories (memory_id, created_at, note) VALUES (?, ?, ?)").run(b.id, "2026-01-01T00:00:00.000Z", "pin");
  store.db.prepare("INSERT INTO memory_provenance (memory_id, session_id, seq_start, seq_end, created_at) VALUES (?, 's1', 2, 3, ?)").run(b.id, "2026-01-01T00:00:00.000Z");

  // 实体引用：OnlyInA 只挂在 a 上 → 删 a 后回收；Shared 还挂在 b 上 → 保留并重算提及数。
  const onlyA = makeEntity(store, "OnlyInA");
  const shared = makeEntity(store, "Shared");
  addAttr(store, onlyA.id, a.id);
  addAttr(store, shared.id, a.id);
  addAttr(store, shared.id, b.id);

  const genBefore = generationOf(store);
  const out = await postDelete(routes, { ids: [a.id, "bogus", c.id, a.id, "  ", "bogus-2", c.id] });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true, deleted: 1, missing: ["bogus", c.id, "bogus-2"] });
  assert.equal(out.body.missing.length, 3, "duplicates collapse, first-occurrence order kept");

  assert.equal(store.getById(a.id), undefined, "a is hard-deleted");
  assert.ok(store.getById(b.id), "b untouched");
  assert.ok(store.getById(c.id), "forgotten row is skipped, not re-deleted");
  assert.equal(store.count(), before - 1, "only the actually deleted row leaves the count");
  assert.equal(generationOf(store), genBefore + 1, "one generation bump for the whole batch");

  for (const table of ["pinned_memories", "memory_provenance", "memory_mints"]) {
    const left = store.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE memory_id = ?`).get(a.id).n;
    assert.equal(left, 0, `${table} rows for the deleted memory must be cleaned`);
  }
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM pinned_memories WHERE memory_id = ?").get(b.id).n, 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM memory_provenance WHERE memory_id = ?").get(b.id).n, 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE memory_id = ?").get(a.id).n, 0);
  assert.equal(store.findEntityById(onlyA.id), undefined, "entity referenced only by deleted memory is reclaimed");
  assert.ok(store.findEntityById(shared.id), "entity still referenced by b survives");
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE entity_id = ? AND memory_id = ?").get(shared.id, b.id).n, 1);

  // 全 missing：200 + deleted 0，且库没变（不制造假写入）。
  const genAfter = generationOf(store);
  const allMissing = await postDelete(routes, { ids: ["ghost-1", "ghost-2"] });
  assert.equal(allMissing.status, 200);
  assert.deepEqual(allMissing.body, { ok: true, deleted: 0, missing: ["ghost-1", "ghost-2"] });
  assert.equal(generationOf(store), genAfter, "no rows deleted → no generation bump");
  assert.equal(store.count(), before - 1);
});

test("POST /delete keeps the legacy single-id branch and auth gate intact", async () => {
  const { store, routes } = setup(FAKE_API_TOKEN);
  const m = store.save({ type: "project", title: "single", content: "s" });

  // 未带 token：批量与单条一样 401。
  let out = await postDelete(routes, { ids: [m.id] });
  assert.equal(out.status, 401);
  assert.equal(out.body.error, "unauthorized");
  assert.ok(store.getById(m.id), "unauthenticated batch must not delete anything");

  // 单条老语义：{ok:true}，不是 {ok, deleted, missing}。
  out = await postDelete(routes, { id: m.id }, auth());
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true });
  assert.equal(store.getById(m.id), undefined);

  // 单条不存在仍是 404 not-found。
  out = await postDelete(routes, { id: "no-such" }, auth());
  assert.equal(out.status, 404);
  assert.equal(out.body.error, "not-found");
});

test("POST /delete {ids} validates body shapes and bounds before touching the store", async () => {
  const { store, routes } = setup(FAKE_API_TOKEN);
  const m = store.save({ type: "project", title: "stay", content: "s" });

  const bad = [
    [{ ids: "abc" }, "invalid-ids", 400],
    [{ ids: null }, "invalid-ids", 400],
    [{ ids: [42] }, "invalid-ids", 400],
    [{ ids: [m.id, { id: m.id }] }, "invalid-ids", 400],
    [{ ids: [] }, "missing-id", 400],
    [{ ids: ["  ", ""] }, "missing-id", 400],
    [{ ids: Array.from({ length: 5001 }, (_, i) => `id-${i}`) }, "too-many-ids", 400],
    [[m.id], "invalid-body", 400],
    ["null", "invalid-body", 400]
  ];
  for (const [body, error, status] of bad) {
    const out = await postDelete(routes, body, auth());
    assert.equal(out.status, status, `body ${JSON.stringify(body).slice(0, 60)}`);
    assert.equal(out.body.error, error);
  }
  assert.ok(store.getById(m.id), "rejected requests must leave the store untouched");

  // 5000 是上限本身：放行（这里全部 missing，200）。
  const atLimit = await postDelete(routes, { ids: Array.from({ length: 5000 }, (_, i) => `ok-${i}`) }, auth());
  assert.equal(atLimit.status, 200);
  assert.equal(atLimit.body.deleted, 0);
  assert.equal(atLimit.body.missing.length, 5000);

  // 去重发生在上限计数之前：同一个 id 重复 5001 次只算 1 条，放行且只删一次。
  const repeated = await postDelete(routes, { ids: Array(5001).fill(m.id) }, auth());
  assert.equal(repeated.status, 200, "duplicates collapse before the 5000-id cap");
  assert.deepEqual(repeated.body, { ok: true, deleted: 1, missing: [] });
  assert.equal(store.getById(m.id), undefined);

  // 老宿主没有 removeMany：503 not-supported，不假装删成功。
  const legacy = setup("", (svc) => new Proxy(svc, {
    get(target, prop, receiver) {
      if (prop === "removeMany") return undefined;
      return Reflect.get(target, prop, receiver);
    }
  }));
  const lm = legacy.store.save({ type: "project", title: "legacy", content: "l" });
  const legacyOut = await postDelete(legacy.routes, { ids: [lm.id] });
  assert.equal(legacyOut.status, 503);
  assert.equal(legacyOut.body.error, "not-supported");
  assert.ok(legacy.store.getById(lm.id));
});

test("POST /delete {ids} rolls back the whole batch when one row fails mid-transaction", async () => {
  const { store, routes } = setup();
  const first = store.save({ type: "project", title: "first", content: "1" });
  const second = store.save({ type: "project", title: "second", content: "2" });
  store.db.prepare("INSERT INTO pinned_memories (memory_id, created_at, note) VALUES (?, ?, ?)").run(first.id, "2026-01-01T00:00:00.000Z", "pin");
  const ent = makeEntity(store, "TouchesFirst");
  addAttr(store, ent.id, first.id);
  const genBefore = generationOf(store);

  store.db.exec(`CREATE TRIGGER fail_second BEFORE DELETE ON memories WHEN old.id = '${second.id}' BEGIN SELECT RAISE(ABORT, 'boom'); END`);
  const out = await postDelete(routes, { ids: [first.id, second.id] });
  assert.equal(out.status, 500);
  assert.equal(out.body.error, "internal");

  assert.ok(store.getById(first.id), "first row restored by rollback");
  assert.ok(store.getById(second.id), "second row untouched");
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM pinned_memories WHERE memory_id = ?").get(first.id).n, 1, "companion rows rolled back with the memory");
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE memory_id = ?").get(first.id).n, 1, "entity refs rolled back");
  assert.ok(store.findEntityById(ent.id));
  assert.equal(generationOf(store), genBefore, "failed batch must not advance generation");
});

test("service.removeMany fires onWrite once per effective batch and not at all for all-missing", () => {
  const store = createStore(":memory:");
  let writes = 0;
  const svc = createService({ store, mirror: null, config: testConfig({}), onWrite: () => { writes++; } });
  const a = store.save({ type: "project", title: "a", content: "a" });
  const b = store.save({ type: "project", title: "b", content: "b" });
  const before = writes;

  const none = svc.removeMany(["nope"]);
  assert.deepEqual(none, { deleted: 0, missing: ["nope"] });
  assert.equal(writes, before, "no rows deleted → no write notification");

  const some = svc.removeMany([a.id, b.id, "nope"]);
  assert.deepEqual(some, { deleted: 2, missing: ["nope"] });
  assert.equal(writes, before + 1, "one notification for the batch, not one per row");
});
