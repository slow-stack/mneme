// #809 删记忆后的悬空实体引用与孤儿实体清理。
// 锁的是：remove / deleteBySharePackId 在同一事务里清属性、关系并只回收零引用候选实体；
// 归档/软遗忘不动引用；pruneOrphanEntities 两档策略、dryRun 零写库、幂等与手工行保留；
// 以及 POST /api/dsh-mneme/entities/prune 的 token 门控与返回。
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createApi } from "../src/api.js";
import { createSettings } from "../src/settings.js";
import { IMPORTED_SOURCE } from "../src/memory-source.js";
import { FAKE_API_TOKEN } from "./helpers/fake-auth-values.js";
import { testConfig } from "./helpers/test-config.js";

const saveMem = (store, title, extra = {}) =>
  store.save({ type: "preference", title, content: `content ${title}`, importance: 3, ...extra });

const makeEntity = (store, name) => store.createEntity({ name, type: "person" });

const addAttr = (store, entity, memoryId, key = "role", value = "x") =>
  store.saveAttr({ entity_id: entity.id, attr_key: key, attr_value: value, memory_id: memoryId });

const addRel = (store, from, to, memoryId, type = "knows") =>
  store.saveRelation({ from_entity: from.id, to_entity: to.id, relation_type: type, memory_id: memoryId });

const countRows = (store, table) => store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

function findByName(store, name) {
  return store.db.prepare("SELECT * FROM entities WHERE name = ?").get(name);
}

// ---------------------------------------------------------------- remove()

test("remove(id) deletes attrs/relations of the memory and recycles entities left with zero references", () => {
  const store = createStore(":memory:");
  try {
    const m = saveMem(store, "m1");
    const e1 = makeEntity(store, "E1");
    const e2 = makeEntity(store, "E2");
    addAttr(store, e1, m.id, "role", "owner");
    addRel(store, e1, e2, m.id, "mentions");

    // 前提：三张实体表都有东西，否则断言可能是空对空。
    assert.equal(countRows(store, "entities"), 2);
    assert.equal(countRows(store, "entity_attrs"), 1);
    assert.equal(countRows(store, "entity_relations"), 1);

    store.remove(m.id);

    assert.equal(store.getById(m.id), undefined);
    assert.equal(countRows(store, "entity_attrs"), 0, "memory-bound attrs must not dangle");
    assert.equal(countRows(store, "entity_relations"), 0, "memory-bound relations must not dangle");
    assert.equal(countRows(store, "entities"), 0, "both entities were only referenced by the removed memory");
  } finally {
    store.close();
  }
});

test("remove(id) keeps entities backed by another live memory and recalibrates mention_count", () => {
  const store = createStore(":memory:");
  try {
    const m1 = saveMem(store, "m1");
    const m2 = saveMem(store, "m2");
    const e = makeEntity(store, "Shared");
    const claim = makeEntity(store, "OnlyFromM1");
    const bystander = makeEntity(store, "Bystander");
    addAttr(store, e, m1.id, "role", "from-m1");
    addAttr(store, e, m2.id, "org", "from-m2");
    addRel(store, e, claim, m1.id, "mentions");
    store.updateEntity(e.id, { mention_count: 42 });

    store.remove(m1.id);

    const kept = findByName(store, "Shared");
    assert.ok(kept, "entity still referenced by m2 must survive");
    assert.equal(kept.mention_count, 1, "mention_count is the remaining distinct valid memory_id count");
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE entity_id = ?").get(e.id).n, 1);
    assert.equal(store.getAttrsByMemory(m1.id).length, 0);
    assert.equal(store.getAttrsByMemory(m2.id).length, 1);
    assert.equal(findByName(store, "OnlyFromM1"), undefined, "entity only reachable through the removed memory is recycled");
    assert.ok(findByName(store, "Bystander"), "entity outside the affected candidate set is left untouched");
    assert.ok(bystander.id);
  } finally {
    store.close();
  }
});

test("mention_count counts distinct live memories from attrs and both relation endpoints without double-counting", () => {
  const store = createStore(":memory:");
  try {
    const m1 = saveMem(store, "m1");
    const m2 = saveMem(store, "m2");
    const m3 = saveMem(store, "m3");
    const e = makeEntity(store, "RecountTarget");
    const other1 = makeEntity(store, "Other1");
    const other2 = makeEntity(store, "Other2");
    addAttr(store, e, m1.id, "seed", "from-m1");
    addAttr(store, e, m2.id, "role", "from-m2");
    addRel(store, e, other1, m2.id, "same-memory-as-attr");
    addRel(store, other2, e, m3.id, "incoming-from-m3");
    store.updateEntity(e.id, { mention_count: 99 });

    store.remove(m1.id);
    assert.equal(findByName(store, "RecountTarget").mention_count, 2, "m2 is counted once across attr+relation; m3 via incoming relation");

    store.remove(m2.id);
    assert.equal(findByName(store, "RecountTarget").mention_count, 1, "only the incoming m3 relation remains");
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_relations WHERE memory_id = ?").get(m2.id).n, 0);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE memory_id = ?").get(m2.id).n, 0);
  } finally {
    store.close();
  }
});

test("manual attr with NULL/'' memory_id and manual relations on either side keep the entity", () => {
  const store = createStore(":memory:");
  try {
    const m = saveMem(store, "m1");
    const a = makeEntity(store, "ManualNullAttr");
    const b = makeEntity(store, "ManualEmptyAttr");
    const c = makeEntity(store, "ManualNullRelFrom");
    const d = makeEntity(store, "ManualEmptyRelTo");
    const outside = makeEntity(store, "OutsideManualTarget");
    addAttr(store, a, m.id, "from-m1");
    addAttr(store, a, null, "manual-null", "note");
    addAttr(store, b, m.id, "from-m1");
    addAttr(store, b, "", "manual-empty", "note");
    addAttr(store, c, m.id, "from-m1");
    addRel(store, c, outside, null, "manual-out");
    addRel(store, outside, d, "", "manual-in");
    addAttr(store, d, m.id, "from-m1");
    store.updateEntity(c.id, { mention_count: 7 });
    store.updateEntity(d.id, { mention_count: 8 });

    store.remove(m.id);

    for (const name of ["ManualNullAttr", "ManualEmptyAttr", "ManualNullRelFrom", "ManualEmptyRelTo", "OutsideManualTarget"]) {
      assert.ok(findByName(store, name), `${name} must survive`);
    }
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE entity_id = ?").get(a.id).n, 1);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE entity_id = ?").get(b.id).n, 1);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_relations WHERE from_entity = ?").get(c.id).n, 1);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_relations WHERE to_entity = ?").get(d.id).n, 1);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE memory_id IS NULL OR memory_id = ''").get().n, 2);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_relations WHERE memory_id IS NULL OR memory_id = ''").get().n, 2);
    // 手工行不计入有效 memory_id：只剩手工引用的实体计数归零。
    assert.equal(findByName(store, "ManualNullRelFrom").mention_count, 0);
    assert.equal(findByName(store, "ManualEmptyRelTo").mention_count, 0);
  } finally {
    store.close();
  }
});

// ---------------------------------------------------------------- archive / restore

test("setArchived / setForget and their restores leave entity refs intact", () => {
  const store = createStore(":memory:");
  try {
    const m = saveMem(store, "m1");
    const e1 = makeEntity(store, "E1");
    const e2 = makeEntity(store, "E2");
    addAttr(store, e1, m.id, "role", "owner");
    addRel(store, e1, e2, m.id, "knows");
    const snapshot = () => [countRows(store, "entities"), countRows(store, "entity_attrs"), countRows(store, "entity_relations")];
    const before = snapshot();

    store.setArchived(m.id, true);
    assert.deepEqual(snapshot(), before, "archiving must not touch entity refs");
    store.setForget(m.id, true);
    assert.deepEqual(snapshot(), before, "soft forget must not touch entity refs");
    store.setArchived(m.id, false);
    assert.deepEqual(snapshot(), before);
    store.setForget(m.id, false);
    assert.deepEqual(snapshot(), before);

    assert.equal(store.getAttrsByMemory(m.id).length, 1, "attr is restorable after unarchive/unforget");
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_relations WHERE memory_id = ?").get(m.id).n, 1);
  } finally {
    store.close();
  }
});

test("entity referenced only by an archived memory survives another memory's removal and is intact after restore", () => {
  const store = createStore(":memory:");
  try {
    const live = saveMem(store, "live");
    const archived = saveMem(store, "archived");
    const e = makeEntity(store, "SharedWithArchived");
    addAttr(store, e, live.id, "role", "from-live");
    addAttr(store, e, archived.id, "role", "from-archived");
    store.setArchived(archived.id, true);
    store.updateEntity(e.id, { mention_count: 9 });

    store.remove(live.id);

    const kept = findByName(store, "SharedWithArchived");
    assert.ok(kept, "archived memory still references this entity");
    assert.equal(kept.mention_count, 1, "archived memory is still in memories, so it counts as a valid reference");
    assert.equal(store.getAttrsByMemory(archived.id).length, 1);

    store.setArchived(archived.id, false);
    const restored = findByName(store, "SharedWithArchived");
    assert.ok(restored);
    assert.equal(restored.mention_count, 1, "restoring the remaining memory keeps the recalibrated count");
    const attrs = store.getAttrsByMemory(archived.id);
    assert.equal(attrs.length, 1);
    assert.equal(attrs[0].attr_value, "from-archived");
    assert.equal(attrs[0].memory_id, archived.id);
  } finally {
    store.close();
  }
});

// ---------------------------------------------------------------- deleteBySharePackId()

test("deleteBySharePackId across >500 ids gives the same cleanup as remove and honours DELETE_ID_CHUNK", () => {
  const store = createStore(":memory:");
  try {
    const N = 520;
    const packId = "pack-809-chunk";
    const keep = saveMem(store, "keep");
    const keepEntity = makeEntity(store, "KeepEntity");
    addAttr(store, keepEntity, keep.id, "role", "keeper");
    const shared = makeEntity(store, "PackSharedWithKeep");
    addAttr(store, shared, keep.id, "role", "from-keep");
    const packMemories = [];
    store.runAtomically(() => {
      for (let i = 0; i < N; i += 1) {
        const m = saveMem(store, `pack-${i}`, {
          source: IMPORTED_SOURCE,
          share_pack_id: packId,
          share_external_id: `pack809-${String(i).padStart(4, "0")}`
        });
        packMemories.push(m);
        const e = makeEntity(store, `PackEntity-${i}`);
        addAttr(store, e, m.id, "role", `pack-${i}`);
        addRel(store, shared, e, m.id, "mentions");
        if (i === 0 || i === N - 1) {
          // 两个边界 chunk 各留一条指向共享实体的属性：共享实体必须保留。
          addAttr(store, shared, m.id, `pack-link-${i}`, "linked");
        }
      }
    });
    assert.equal(packMemories.length, N);
    assert.equal(countRows(store, "entity_attrs"), N + 2 + 2);
    assert.equal(countRows(store, "entity_relations"), N);
    assert.equal(countRows(store, "entities"), 1 + N + 1);

    const deleted = store.deleteBySharePackId(packId);

    assert.equal(deleted, N);
    assert.equal(store.getById(keep.id).id, keep.id);
    assert.ok(findByName(store, "KeepEntity"));
    const sharedRow = findByName(store, "PackSharedWithKeep");
    assert.ok(sharedRow, "shared entity keeps its reference to the outside memory");
    assert.equal(sharedRow.mention_count, 1, "all pack references are gone; only the outside memory remains");
    assert.equal(countRows(store, "entities"), 2, "pack-only entities in both chunks are recycled; keep+shared stay");
    assert.equal(countRows(store, "entity_attrs"), 2, "only keep's attrs remain: KeepEntity->keep and shared->keep");
    assert.equal(countRows(store, "entity_relations"), 0);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE memory_id = ?").get(keep.id).n, 2);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE memory_id IS NULL").get().n, 0);
    assert.equal(store.listBySharePackId(packId).length, 0);
    assert.equal(store.deleteBySharePackId(packId), 0, "idempotent on the second withdrawal");
  } finally {
    store.close();
  }
});

// ---------------------------------------------------------------- pruneOrphanEntities()

function seedPruneFixture(store) {
  const alive = saveMem(store, "alive");
  const archived = saveMem(store, "archived");
  store.setArchived(archived.id, true);
  const A = makeEntity(store, "A-dangling-attr");
  const B = makeEntity(store, "B-archived-attr");
  const C = makeEntity(store, "C-alive-attr");
  const D = makeEntity(store, "D-manual-null-attr");
  const E = makeEntity(store, "E-manual-empty-attr");
  const F = makeEntity(store, "F-dangling-attr-and-rel");
  const G = makeEntity(store, "G-archived-rel-target");
  const H = makeEntity(store, "H-historical-orphan");
  const I = makeEntity(store, "I-dangling-plus-manual");
  const J = makeEntity(store, "J-manual-rel-target");

  addAttr(store, A, "missing-1", "dangling");
  addAttr(store, B, archived.id, "archived");
  addAttr(store, C, alive.id, "alive");
  addAttr(store, D, null, "manual-null");
  addAttr(store, E, "", "manual-empty");
  addAttr(store, F, "missing-2", "dangling");
  addAttr(store, I, "missing-4", "dangling");
  addAttr(store, I, null, "manual-null-2");
  addRel(store, F, C, "missing-3", "dangling");
  addRel(store, C, G, archived.id, "archived");
  addRel(store, D, J, "", "manual-empty");
  addRel(store, D, E, null, "manual-null");
  // 两个会被 prune 影响但保留的实体，先设成失真值，证明 prune 也会重算。
  store.updateEntity(C.id, { mention_count: 99 });
  store.updateEntity(I.id, { mention_count: 99 });

  return { alive, archived, names: { A: A.name, B: B.name, C: C.name, D: D.name, E: E.name, F: F.name, G: G.name, H: H.name, I: I.name, J: J.name } };
}

test("pruneOrphanEntities default dryRun writes nothing, actual run clears dangling rows + historical orphans, keeps archived/manual, and is idempotent", () => {
  const store = createStore(":memory:");
  try {
    seedPruneFixture(store);
    const before = {
      attrs: countRows(store, "entity_attrs"),
      relations: countRows(store, "entity_relations"),
      entities: countRows(store, "entities"),
      generation: store.getMirrorState().generation
    };
    assert.deepEqual(before, { attrs: 8, relations: 4, entities: 10, generation: before.generation });

    const preview = store.pruneOrphanEntities({ dryRun: true });
    assert.equal(preview.attrs, 3, "three dangling attrs (A, F, I)");
    assert.equal(preview.relations, 1, "only the dangling relation (F->C)");
    assert.equal(preview.entities, 3, "A, F lose all rows; H is a historical zero-reference orphan");
    assert.equal(preview.sample.attrs.length, 3);
    assert.equal(preview.sample.relations.length, 1);
    assert.equal(preview.sample.entities.length, 3);
    assert.deepEqual(Object.keys(preview.sample.attrs[0]).sort(), ["entity_id", "id", "memory_id"]);
    assert.deepEqual(Object.keys(preview.sample.relations[0]).sort(), ["from_entity", "id", "memory_id", "to_entity"]);
    assert.deepEqual(Object.keys(preview.sample.entities[0]).sort(), ["id", "name"]);
    // dryRun zero writes: row counts and mirror generation untouched.
    assert.equal(countRows(store, "entity_attrs"), before.attrs);
    assert.equal(countRows(store, "entity_relations"), before.relations);
    assert.equal(countRows(store, "entities"), before.entities);
    assert.equal(store.getMirrorState().generation, before.generation);

    const actual = store.pruneOrphanEntities();
    assert.equal(actual.attrs, 3);
    assert.equal(actual.relations, 1);
    assert.equal(actual.entities, 3);
    assert.equal(countRows(store, "entity_attrs"), 5, "archived B attr, C alive attr, D/E/I manual attrs stay");
    assert.equal(countRows(store, "entity_relations"), 3, "archived C->G and manual D->J / D->E stay");
    assert.equal(countRows(store, "entities"), 7);
    assert.equal(findByName(store, "A-dangling-attr"), undefined);
    assert.equal(findByName(store, "F-dangling-attr-and-rel"), undefined);
    assert.equal(findByName(store, "H-historical-orphan"), undefined);
    for (const name of ["B-archived-attr", "C-alive-attr", "D-manual-null-attr", "E-manual-empty-attr", "G-archived-rel-target", "I-dangling-plus-manual", "J-manual-rel-target"]) {
      assert.ok(findByName(store, name), `${name} must survive default prune`);
    }
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE memory_id IS NULL OR memory_id = ''").get().n, 3);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_relations WHERE memory_id IS NULL OR memory_id = ''").get().n, 2);
    assert.equal(findByName(store, "C-alive-attr").mention_count, 2, "C still has unique refs to the live and archived memories");
    assert.equal(findByName(store, "I-dangling-plus-manual").mention_count, 0, "I lost its dangling ref; only manual NULL rows remain");
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE memory_id = 'missing-1'").get().n, 0);

    const again = store.pruneOrphanEntities();
    assert.deepEqual(again, { attrs: 0, relations: 0, entities: 0, sample: { attrs: [], relations: [], entities: [] } });
    assert.equal(store.pruneOrphanEntities({ dryRun: true }).attrs, 0);
  } finally {
    store.close();
  }
});

test("pruneOrphanEntities includeArchivedOnly also clears archived-only refs and the entities they leave empty, while manual rows stay", () => {
  const store = createStore(":memory:");
  try {
    seedPruneFixture(store);
    const preview = store.pruneOrphanEntities({ includeArchivedOnly: true, dryRun: true });
    assert.equal(preview.attrs, 4, "dangling A/F/I + archived-only B");
    assert.equal(preview.relations, 2, "dangling F->C + archived-only C->G");
    assert.equal(preview.entities, 5, "A, F, H + B and G become empty once archived refs go");
    assert.equal(preview.sample.attrs.length, 4);
    assert.equal(preview.sample.relations.length, 2);
    assert.equal(preview.sample.entities.length, 5);
    assert.equal(countRows(store, "entity_attrs"), 8, "dryRun leaves the DB untouched");
    assert.equal(countRows(store, "entity_relations"), 4);
    assert.equal(countRows(store, "entities"), 10);

    const actual = store.pruneOrphanEntities({ includeArchivedOnly: true });
    assert.equal(actual.attrs, 4);
    assert.equal(actual.relations, 2);
    assert.equal(actual.entities, 5);
    assert.equal(countRows(store, "entity_attrs"), 4, "only C's live attr and D/E/I manual attrs remain");
    assert.equal(countRows(store, "entity_relations"), 2, "only D's two manual relations remain");
    assert.equal(countRows(store, "entities"), 5, "C, D, E, I, J remain");
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE memory_id = 'missing-1'").get().n, 0);
    for (const name of ["B-archived-attr", "G-archived-rel-target", "A-dangling-attr", "F-dangling-attr-and-rel", "H-historical-orphan"]) {
      assert.equal(findByName(store, name), undefined, `${name} must be gone after includeArchivedOnly prune`);
    }
    for (const name of ["C-alive-attr", "D-manual-null-attr", "E-manual-empty-attr", "I-dangling-plus-manual", "J-manual-rel-target"]) {
      assert.ok(findByName(store, name), `${name} must survive includeArchivedOnly prune`);
    }
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_attrs WHERE memory_id IS NULL OR memory_id = ''").get().n, 3);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM entity_relations WHERE memory_id IS NULL OR memory_id = ''").get().n, 2);
    assert.equal(findByName(store, "C-alive-attr").mention_count, 1, "archived-only relation removed; C's count drops to the one live memory");
    assert.equal(findByName(store, "I-dangling-plus-manual").mention_count, 0);
    assert.deepEqual(store.pruneOrphanEntities({ includeArchivedOnly: true }), {
      attrs: 0, relations: 0, entities: 0, sample: { attrs: [], relations: [], entities: [] }
    });
  } finally {
    store.close();
  }
});

test("pruneOrphanEntities sample lists at most ten rows per category", () => {
  const store = createStore(":memory:");
  try {
    for (let i = 0; i < 12; i += 1) {
      const e = makeEntity(store, `SampleOrphan-${i}`);
      if (i < 11) addAttr(store, e, `missing-sample-${i}`, "dangling");
    }
    const preview = store.pruneOrphanEntities({ dryRun: true });
    assert.equal(preview.attrs, 11);
    assert.equal(preview.entities, 12);
    assert.equal(preview.sample.attrs.length, 10);
    assert.equal(preview.sample.entities.length, 10);
    assert.equal(countRows(store, "entities"), 12, "dryRun also zero-writes in the many-row case");
  } finally {
    store.close();
  }
});

// ---------------------------------------------------------------- API route

class FakeRes extends EventEmitter {
  constructor() { super(); this.statusCode = 200; this.body = ""; }
  writeHead(code, headers) { this.statusCode = code; this.headers = headers; return this; }
  end(text) { this.body = text ?? ""; this.emit("end"); return this; }
}

function makeReq(path, method = "GET", body = null, rawBody = null) {
  const r = new EventEmitter();
  r.url = path;
  r.method = method;
  r.headers = {};
  if (body !== null || rawBody !== null) {
    process.nextTick(() => {
      r.emit("data", Buffer.from(rawBody !== null ? rawBody : JSON.stringify(body)));
      r.emit("end");
    });
  }
  return r;
}

function setupApi(apiToken = FAKE_API_TOKEN) {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const settings = createSettings(store.db);
  const commands = { add: () => {}, remove: () => {}, list: () => [] };
  const routes = [];
  const ctx = { webServer: { register(route) { routes.push(route); return () => {}; } } };
  createApi(ctx, service, settings, commands, null, undefined, apiToken);
  const route = routes.find((r) => r.path === "/api/dsh-mneme/entities/prune");
  return { store, service, settings, routes, route };
}

const withAuth = (r) => { r.headers = { authorization: `Bearer ${FAKE_API_TOKEN}` }; return r; };

test("POST /api/dsh-mneme/entities/prune is token-gated, returns stats and honours dryRun/includeArchivedOnly", async () => {
  const { store, route } = setupApi();
  try {
    assert.ok(route, "route must be registered");
    assert.equal(route.policy, "token");
    seedPruneFixture(store);

    // 无 token / 错 token 一律 401，且不写库。
    let res = new FakeRes();
    await route.handler(makeReq("/api/dsh-mneme/entities/prune", "POST", { dryRun: true }), res);
    assert.equal(res.statusCode, 401);
    assert.equal(JSON.parse(res.body).error, "unauthorized");
    assert.equal(countRows(store, "entities"), 10);

    res = new FakeRes();
    const bad = makeReq("/api/dsh-mneme/entities/prune", "POST", { dryRun: true });
    bad.headers = { authorization: "Bearer wrong-token" };
    await route.handler(bad, res);
    assert.equal(res.statusCode, 401);
    assert.equal(countRows(store, "entities"), 10);

    // GET 即使带对 token 也不是可用的读/写方法 → 404（policy=token 也不豁免 GET）。
    res = new FakeRes();
    await route.handler(withAuth(makeReq("/api/dsh-mneme/entities/prune", "GET")), res);
    assert.equal(res.statusCode, 404);
    assert.equal(JSON.parse(res.body).error, "not-found");

    // dryRun:true → 统计与样本，不写库。
    res = new FakeRes();
    await route.handler(withAuth(makeReq("/api/dsh-mneme/entities/prune", "POST", { dryRun: true })), res);
    assert.equal(res.statusCode, 200);
    const preview = JSON.parse(res.body);
    assert.equal(preview.attrs, 3);
    assert.equal(preview.relations, 1);
    assert.equal(preview.entities, 3);
    assert.equal(preview.sample.attrs.length, 3);
    assert.equal(countRows(store, "entities"), 10);
    assert.equal(countRows(store, "entity_attrs"), 8);

    // 坏 JSON 不可被当成空对象默认执行：400 且零写库。
    res = new FakeRes();
    await route.handler(withAuth(makeReq("/api/dsh-mneme/entities/prune", "POST", null, "{not json")), res);
    assert.equal(res.statusCode, 400);
    assert.equal(JSON.parse(res.body).error, "invalid-json");
    assert.equal(countRows(store, "entities"), 10);

    // 空对象 → 默认档真实执行（dryRun 缺省 false）。
    res = new FakeRes();
    await route.handler(withAuth(makeReq("/api/dsh-mneme/entities/prune", "POST", {})), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual({ attrs: JSON.parse(res.body).attrs, relations: JSON.parse(res.body).relations, entities: JSON.parse(res.body).entities }, { attrs: 3, relations: 1, entities: 3 });
    assert.equal(countRows(store, "entities"), 7);
    assert.ok(findByName(store, "B-archived-attr"), "default API call keeps archived-only refs");
    assert.ok(findByName(store, "D-manual-null-attr"), "manual rows untouched");
    assert.equal(countRows(store, "entity_attrs"), 5);

    // includeArchivedOnly + dryRun → 预览只算归档档，不写库。
    res = new FakeRes();
    await route.handler(withAuth(makeReq("/api/dsh-mneme/entities/prune", "POST", { dryRun: true, includeArchivedOnly: true })), res);
    assert.equal(res.statusCode, 200);
    const archivedPreview = JSON.parse(res.body);
    assert.equal(archivedPreview.attrs, 1, "after default prune only B's archived attr remains prunable");
    assert.equal(archivedPreview.relations, 1, "only C->G archived relation");
    assert.equal(archivedPreview.entities, 2, "B and G");
    assert.equal(countRows(store, "entities"), 7);

    // 实跑归档档。
    res = new FakeRes();
    await route.handler(withAuth(makeReq("/api/dsh-mneme/entities/prune", "POST", { includeArchivedOnly: true })), res);
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).attrs, 1);
    assert.equal(JSON.parse(res.body).relations, 1);
    assert.equal(JSON.parse(res.body).entities, 2);
    assert.equal(countRows(store, "entities"), 5);
    assert.equal(countRows(store, "entity_attrs"), 4);
    assert.equal(countRows(store, "entity_relations"), 2);
    assert.equal(findByName(store, "C-alive-attr").mention_count, 1);
    assert.equal(findByName(store, "I-dangling-plus-manual").mention_count, 0);
  } finally {
    store.close();
  }
});

test("POST /api/dsh-mneme/entities/prune answers 503 when the service has no prune method", async () => {
  const { store, service, route } = setupApi();
  try {
    const original = service.pruneOrphanEntities;
    service.pruneOrphanEntities = undefined;
    const res = new FakeRes();
    await route.handler(withAuth(makeReq("/api/dsh-mneme/entities/prune", "POST", { dryRun: true })), res);
    assert.equal(res.statusCode, 503);
    assert.equal(JSON.parse(res.body).error, "prune-unavailable");
    service.pruneOrphanEntities = original;
  } finally {
    store.close();
  }
});
