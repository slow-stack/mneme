import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createApi } from "../src/api.js";
import { createSettings } from "../src/settings.js";
import { FAKE_API_TOKEN } from "./helpers/fake-auth-values.js";
import { testConfig } from "./helpers/test-config.js";

class FakeRes extends EventEmitter {
  constructor() { super(); this.statusCode = 200; this.body = ""; }
  writeHead(code, headers) { this.statusCode = code; this.headers = headers; return this; }
  end(text) { this.body = text ?? ""; this.emit("end"); return this; }
}

function req(path, method = "GET", body = null) {
  const r = new EventEmitter();
  r.url = path;
  r.method = method;
  r.headers = {};
  if (body !== null) {
    process.nextTick(() => {
      r.emit("data", Buffer.from(typeof body === "string" ? body : JSON.stringify(body)));
      r.emit("end");
    });
  }
  return r;
}

function setup(apiToken = "") {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const settings = createSettings(store.db);
  const commands = { add: () => {}, remove: () => {}, list: () => [] };
  const routes = [];
  const ctx = { webServer: { register(route) { routes.push(route); return () => {}; } } };
  createApi(ctx, service, settings, commands, null, undefined, apiToken);
  return { store, service, routes };
}

function getRoute(routes, path) {
  return routes.find((r) => r.path === path);
}

function makeEntity(store, name, type = "concept") {
  return store.createEntity({ name, type });
}

function addAttr(store, entityId, memoryId, key = "note") {
  return store.saveAttr({ entity_id: entityId, attr_key: key, attr_value: "v", memory_id: memoryId });
}

function addEdge(store, fromId, toId, memoryId) {
  return store.saveRelation({ from_entity: fromId, to_entity: toId, relation_type: "related_to", memory_id: memoryId });
}

test("entities GET filters q/type/health/sort in SQL and total follows the same predicate", async () => {
  const { store, routes } = setup();
  const memA = store.save({ type: "project", title: "A", content: "a" });
  const memB = store.save({ type: "project", title: "B", content: "b" });
  store.setArchived(memB.id, true);

  const e1 = makeEntity(store, "Alpha SQLite", "technology");
  const e2 = makeEntity(store, "100% Match", "person");
  const e3 = makeEntity(store, "Weird_Type", "custom");
  const e4 = makeEntity(store, "Old Project", "project");
  const e5 = makeEntity(store, "Gone", "concept");
  // 1 attr active, 2 attr archived, 3 dangling only, 4 manual only, 5 zero refs
  addAttr(store, e1.id, memA.id);
  addAttr(store, e2.id, memB.id);
  addAttr(store, e3.id, "deleted-memory");
  addAttr(store, e4.id, null);
  // sort mentions: e2=5, e1=3, e4=2, e3=2, e5=1
  // updateEntity always stamps last_seen=now, so pin deterministic timestamps directly.
  const pin = (e, lastSeen, mentions) =>
    store.db.prepare("UPDATE entities SET last_seen = ?, mention_count = ? WHERE id = ?").run(lastSeen, mentions, e.id);
  pin(e1, "2026-01-01T01:00:00.000Z", 3);
  pin(e2, "2026-01-01T02:00:00.000Z", 5);
  pin(e3, "2026-01-02T00:00:00.000Z", 2);
  pin(e4, "2026-01-03T00:00:00.000Z", 2);
  pin(e5, "2026-01-01T00:00:00.000Z", 1);

  const route = getRoute(routes, "/api/dsh-mneme/entities");
  const call = async (qs) => {
    const res = new FakeRes();
    const qsWithDefault = qs.includes("limit=") ? qs : ["limit=500", qs].filter(Boolean).join("&");
    await route.handler(req(`/api/dsh-mneme/entities?${qsWithDefault}`), res);
    return { status: res.statusCode, body: JSON.parse(res.body) };
  };

  // default: old behavior (last_seen desc), top is e4
  let out = await call("");
  assert.equal(out.status, 200);
  assert.equal(out.body.total, 5);
  assert.equal(out.body.totalExact, true);
  assert.equal(out.body.entities[0].name, "Old Project");

  // q substring + SQL wildcard escaping
  out = await call("q=SQLite");
  assert.deepEqual(out.body.entities.map((e) => e.name), ["Alpha SQLite"]);
  assert.equal(out.body.total, 1);
  out = await call("q=%25");
  assert.deepEqual(out.body.entities.map((e) => e.name), ["100% Match"]);
  assert.equal(out.body.total, 1);
  out = await call("q=_");
  assert.deepEqual(out.body.entities.map((e) => e.name), ["Weird_Type"]);

  // type: known + other (custom type); all maps to no type filter
  out = await call("type=technology");
  assert.deepEqual(out.body.entities.map((e) => e.name), ["Alpha SQLite"]);
  out = await call("type=other");
  assert.deepEqual(out.body.entities.map((e) => e.name), ["Weird_Type"]);
  assert.equal(out.body.total, 1);
  out = await call("type=all");
  assert.equal(out.body.total, 5);

  // health predicates
  out = await call("health=active");
  assert.deepEqual(out.body.entities.map((e) => e.name), ["Alpha SQLite"]);
  assert.equal(out.body.total, 1);
  out = await call("health=archived_only");
  assert.deepEqual(out.body.entities.map((e) => e.name), ["100% Match"]);
  assert.equal(out.body.total, 1);
  out = await call("health=orphan");
  assert.deepEqual(out.body.entities.map((e) => e.name).sort(), ["Gone", "Weird_Type"]);
  assert.equal(out.body.total, 2);

  // sort by mentions: e4 and e3 tie at 2, newer last_seen first
  out = await call("sort=mentions_desc");
  assert.deepEqual(out.body.entities.map((e) => e.name), ["100% Match", "Alpha SQLite", "Old Project", "Weird_Type", "Gone"]);
  out = await call("sort=mentions_asc");
  assert.equal(out.body.entities[0].name, "Gone");
  assert.equal(out.body.entities.at(-1).name, "100% Match");

  // combined filters: total is the count of the filtered set, not the slice or whole library
  out = await call("type=concept&health=orphan&sort=mentions_asc&limit=1");
  assert.deepEqual(out.body.entities.map((e) => e.name), ["Gone"]);
  assert.equal(out.body.total, 1);
  // limit=1 on unfiltered 5 rows still reports 5
  out = await call("limit=1");
  assert.equal(out.body.entities.length, 1);
  assert.equal(out.body.total, 5);
});

test("entities health=active counts relations on both from_entity and to_entity; edge-only survives", async () => {
  const { store, service } = setup();
  const mem = store.save({ type: "project", title: "M", content: "m" });
  const from = makeEntity(store, "From");
  const to = makeEntity(store, "To");
  const other = makeEntity(store, "Other");
  const archivedMem = store.save({ type: "project", title: "Ar", content: "ar" });
  store.setArchived(archivedMem.id, true);
  addEdge(store, from.id, to.id, mem.id);
  // to has only incoming edge (to_entity), from has only outgoing
  const active = service.listEntities({ health: "active" });
  assert.deepEqual(active.map((e) => e.name).sort(), ["From", "To"]);
  assert.equal(service.countEntities({ health: "active" }), 2);
  // archived edge protects its entity from orphan and lands in archived_only
  addEdge(store, other.id, from.id, archivedMem.id);
  assert.equal(service.countEntities({ health: "orphan" }), 0);
  assert.equal(service.countEntities({ health: "archived_only" }), 1);
  assert.deepEqual(service.listEntities({ health: "archived_only" }).map((e) => e.name), ["Other"]);
});

test("entities rejects invalid type/health/sort with 400 instead of silently filtering", async () => {
  const { routes } = setup();
  const route = getRoute(routes, "/api/dsh-mneme/entities");
  for (const [qs, error] of [
    ["type=planet", "invalid-type"],
    ["health=dead", "invalid-health"],
    ["sort=name", "invalid-sort"]
  ]) {
    const res = new FakeRes();
    await route.handler(req(`/api/dsh-mneme/entities?${qs}`), res);
    assert.equal(res.statusCode, 400, qs);
    assert.deepEqual(JSON.parse(res.body), { error }, qs);
  }
});

test("entities delete route is token-gated and POST-only", async () => {
  const { routes } = setup(FAKE_API_TOKEN);
  const route = getRoute(routes, "/api/dsh-mneme/entities/delete");
  assert.equal(route.policy, "token");
  let res = new FakeRes();
  await route.handler(req("/api/dsh-mneme/entities/delete", "POST", { ids: ["x"] }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(JSON.parse(res.body).error, "unauthorized");
  res = new FakeRes();
  const get = req("/api/dsh-mneme/entities/delete", "GET");
  get.headers = { authorization: `Bearer ${FAKE_API_TOKEN}` };
  await route.handler(get, res);
  assert.equal(res.statusCode, 405);
});

test("entities delete validates body shapes and missing ids", async () => {
  const { routes } = setup();
  const route = getRoute(routes, "/api/dsh-mneme/entities/delete");
  const cases = [
    ["{bad json", "invalid-json", 400],
    [[], "invalid-body", 400],
    [{ ids: "abc" }, "invalid-ids", 400],
    [{ ids: [] }, "missing-id", 400],
    [{ ids: ["ok", 42] }, "invalid-ids", 400],
    [{}, "missing-id", 400],
    [{ id: "   " }, "missing-id", 400]
  ];
  for (const [body, error, status] of cases) {
    const res = new FakeRes();
    await route.handler(req("/api/dsh-mneme/entities/delete", "POST", body), res);
    assert.equal(res.statusCode, status, JSON.stringify(body));
    assert.equal(JSON.parse(res.body).error, error, JSON.stringify(body));
  }
});

test("entities delete single {id} preserves legacy response shape and 404", async () => {
  const { store, routes } = setup();
  const mem = store.save({ type: "project", title: "M", content: "m" });
  const a = makeEntity(store, "A");
  const b = makeEntity(store, "B");
  addAttr(store, a.id, mem.id);
  addAttr(store, b.id, mem.id);
  addEdge(store, a.id, b.id, mem.id);
  addEdge(store, b.id, a.id, mem.id);
  const route = getRoute(routes, "/api/dsh-mneme/entities/delete");

  let res = new FakeRes();
  await route.handler(req("/api/dsh-mneme/entities/delete", "POST", { id: a.id }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, entity: 1, attrs: 1, relations: 2 });
  assert.equal(store.findEntityById(a.id), undefined);
  assert.ok(store.findEntityById(b.id), "other entity survives");
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE entity_id = ?").get(a.id).n, 0);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_relations WHERE from_entity = ? OR to_entity = ?").get(a.id, a.id).n, 0);

  res = new FakeRes();
  await route.handler(req("/api/dsh-mneme/entities/delete", "POST", { id: "no-such" }), res);
  assert.equal(res.statusCode, 404);
  assert.equal(JSON.parse(res.body).error, "entity-not-found");
});

test("entities delete batch subtracts missing, dedupes ids, cleans both references, keeps others", async () => {
  const { store, routes } = setup();
  const mem = store.save({ type: "project", title: "M", content: "m" });
  const a = makeEntity(store, "A");
  const b = makeEntity(store, "B");
  const keep = makeEntity(store, "Keep");
  addAttr(store, a.id, mem.id);
  addAttr(store, b.id, mem.id);
  addAttr(store, keep.id, mem.id);
  addEdge(store, a.id, keep.id, mem.id);
  addEdge(store, keep.id, b.id, mem.id);
  addEdge(store, b.id, a.id, mem.id);
  const route = getRoute(routes, "/api/dsh-mneme/entities/delete");

  const res = new FakeRes();
  await route.handler(req("/api/dsh-mneme/entities/delete", "POST", {
    ids: [a.id, "bogus", b.id, a.id, "  ", "bogus"]
  }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, deleted: 2, missing: ["bogus"] });
  assert.equal(store.findEntityById(a.id), undefined);
  assert.equal(store.findEntityById(b.id), undefined);
  assert.ok(store.findEntityById(keep.id));
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE entity_id = ?").get(keep.id).n, 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_relations").get().n, 0);

  // all missing → 200 with deleted 0, so the panel can prune stale checked rows
  const res2 = new FakeRes();
  await route.handler(req("/api/dsh-mneme/entities/delete", "POST", { ids: ["gone-1", "gone-2"] }), res2);
  assert.equal(res2.statusCode, 200);
  assert.deepEqual(JSON.parse(res2.body), { ok: true, deleted: 0, missing: ["gone-1", "gone-2"] });
});

test("entities delete chunks beyond SQLite's bind limit inside one transaction and rolls back on failure", async () => {
  const { store, routes } = setup();
  const mem = store.save({ type: "project", title: "M", content: "m" });
  const ids = [];
  for (let i = 0; i < 205; i++) {
    const e = makeEntity(store, `bulk-${String(i).padStart(3, "0")}`);
    ids.push(e.id);
  }
  const first = store.findEntityById(ids[0]);
  const keep = makeEntity(store, "zz-keep");
  addAttr(store, first.id, mem.id);

  // Delete 205 (> one 200-row chunk) succeeds and leaves keep untouched.
  let res = new FakeRes();
  await routes.find((r) => r.path === "/api/dsh-mneme/entities/delete").handler(
    req("/api/dsh-mneme/entities/delete", "POST", { ids }), res
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, deleted: 205, missing: [] });
  assert.ok(store.findEntityById(keep.id));

  // Rollback: trigger aborts the entity delete in chunk 2 after chunk 1 was deleted.
  // Use fresh entities: first 201 then boom at index 200 (chunk 2's first row).
  const ids2 = [];
  for (let i = 0; i < 200; i++) ids2.push(makeEntity(store, `roll-${i}`).id);
  const boom = makeEntity(store, "zz-boom");
  ids2.push(boom.id);
  addAttr(store, ids2[0], mem.id);
  addEdge(store, ids2[0], boom.id, mem.id);
  store.db.exec(`CREATE TRIGGER fail_boom BEFORE DELETE ON entities WHEN old.id = '${boom.id}' BEGIN SELECT RAISE(ABORT, 'boom'); END`);
  res = new FakeRes();
  await routes.find((r) => r.path === "/api/dsh-mneme/entities/delete").handler(
    req("/api/dsh-mneme/entities/delete", "POST", { ids: ids2 }), res
  );
  store.db.exec("DROP TRIGGER fail_boom");
  assert.equal(res.statusCode, 500);
  assert.ok(store.findEntityById(ids2[0]), "first chunk rolled back");
  assert.ok(store.findEntityById(boom.id));
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE entity_id = ?").get(ids2[0]).n, 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_relations WHERE memory_id = ?").get(mem.id).n, 1);
});
