// #838 / #837 评审跟进行为测试：
// 不只做静态子串断言——从 lib/client.js 切出 EntityPanel 的真实函数体，注入 mock
// 驱动执行；后端则直接跑 createApi 路由、extractEntities 与真实 SQLite store。
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createApi } from "../src/api.js";
import { createSettings } from "../src/settings.js";
import { extractEntities } from "../src/entities/extractor.js";
import { FAKE_API_TOKEN } from "./helpers/fake-auth-values.js";
import { testConfig } from "./helpers/test-config.js";

const clientSource = readFileSync(fileURLToPath(new URL("../lib/client.js", import.meta.url)), "utf8");

function sliceBetween(source, startMarker, endMarker, label) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `${label}: start marker missing`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `${label}: end marker missing`);
  return source.slice(start, end + endMarker.length);
}

// --- 从 lib/client.js 切出真实实现 --------------------------------------------

function makeDeleteHarness(overrides = {}) {
  const calls = [];
  const requests = [];
  const state = {
    selectedIds: new Set(["e1"]),
    confirming: true,
    deleting: false,
    entities: [{ id: "e1", name: "Alpha" }],
    selectedEntities: [{ id: "e1", name: "Alpha" }],
    allResultsSelected: true,
    entityName: "Alpha",
    ...overrides.state
  };
  const deps = {
    listLoadingRef: { current: false },
    deletingRef: { current: false },
    setSelectedIds: (v) => calls.push(["setSelectedIds", v]),
    setConfirming: (v) => { state.confirming = v; calls.push(["setConfirming", v]); },
    setDeleteError: (v) => calls.push(["setDeleteError", v]),
    setDeleting: (v) => { state.deleting = v; calls.push(["setDeleting", v]); },
    setEntities: (v) => calls.push(["setEntities", v]),
    setEntityTotal: (v) => calls.push(["setEntityTotal", v]),
    setEntityName: (v) => calls.push(["setEntityName", v]),
    apiFetch: async (url, opts) => {
      requests.push({ url, opts });
      return { ok: true, json: async () => ({ deleted: 1, missing: [] }) };
    },
    broadcastStoreChanged: (r) => calls.push(["broadcast", r]),
    t: (k) => k,
    ...state,
    ...overrides.deps
  };
  if (overrides.apiFetch) deps.apiFetch = overrides.apiFetch;
  const src = sliceBetween(
    clientSource,
    "      const onToggleSelected = (id) => {",
    "      const visibleEntities = entities || [];",
    "onDeleteSelected"
  ).replace(/const visibleEntities = entities \|\| \[\];/, "");
  const factory = new Function("deps", `
    const {
      listLoadingRef, deletingRef, setSelectedIds, setConfirming, setDeleteError,
      setDeleting, setEntities, setEntityTotal, setEntityName, apiFetch,
      broadcastStoreChanged, t
    } = deps;
    const { selectedIds, confirming, deleting, entities, selectedEntities, allResultsSelected, entityName } = deps;
    ${src}
    return { onToggleSelected, onToggleAll, onDeleteSelected };
  `);
  return { ...factory(deps), state, deps, calls, requests };
}

function runDirectoryEffect(overrides = {}) {
  const calls = [];
  const listLoadingRef = { current: false };
  const deferred = {};
  const pending = new Promise((resolve) => { deferred.resolve = resolve; });
  const deps = {
    listLoadingRef,
    setListLoading: (v) => calls.push(["setListLoading", v]),
    setSelectedIds: (v) => calls.push(["setSelectedIds", v]),
    setConfirming: (v) => calls.push(["setConfirming", v]),
    setDeleteError: (v) => calls.push(["setDeleteError", v]),
    debouncedQ: "",
    typeFilter: "all",
    healthFilter: "all",
    sortBy: "recent",
    setEntities: (v) => calls.push(["setEntities", v]),
    setEntityTotal: (v) => calls.push(["setEntityTotal", v]),
    URLSearchParams,
    apiFetch: () => pending,
    ...overrides
  };
  const src = sliceBetween(
    clientSource,
    "        listLoadingRef.current = true;",
    "        return () => { cancelled = true; };",
    "directoryEffect"
  );
  const run = new Function("deps", `
    const {
      listLoadingRef, setListLoading, setSelectedIds, setConfirming, setDeleteError,
      debouncedQ, typeFilter, healthFilter, sortBy, setEntities, setEntityTotal,
      URLSearchParams, apiFetch
    } = deps;
    return (function () {
      let cancelled = false;
      ${src}
    })();
  `);
  const cleanup = run(deps);
  return { listLoadingRef, calls, deferred, cleanup };
}

function makeLoadHarness(apiFetch) {
  const state = { data: null, status: "initial", selected: "something" };
  const deps = {
    useCallback: (fn) => fn,
    loadSeqRef: { current: 0 },
    setData: (v) => { state.data = v; },
    setStatus: (v) => { state.status = v; },
    setSelected: (v) => { state.selected = v; },
    apiFetch
  };
  const src = sliceBetween(
    clientSource,
    "      const load = useCallback(async (name, d) => {",
    "      }, []);",
    "load"
  );
  const load = new Function("deps", `
    const { useCallback, loadSeqRef, setData, setStatus, setSelected, apiFetch } = deps;
    ${src}
    return load;
  `)(deps);
  return { load, state };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// --- 前端行为测试 ---------------------------------------------------------------

test("两步删除：第一下只上膛不发请求（删掉 return 必红），第二下才 POST", async () => {
  const h1 = makeDeleteHarness({ state: { confirming: false } });
  await h1.onDeleteSelected();
  assert.equal(h1.requests.length, 0, "第一下确认绝不能发删除请求（删掉 if (!confirming) 里的 return 这里必发 POST）");
  assert.equal(h1.state.confirming, true, "第一下应把 confirming 置 true");

  const h2 = makeDeleteHarness({ state: { confirming: true } });
  await h2.onDeleteSelected();
  assert.equal(h2.requests.length, 1, "第二下确认必须发一次删除请求");
  assert.equal(h2.requests[0].url, "/api/dsh-mneme/entities/delete");
  assert.deepEqual(JSON.parse(h2.requests[0].opts.body), { ids: ["e1"] });
  assert.equal(h2.deps.deletingRef.current, false, "请求结束后同步锁必须释放");
});

test("两步删除：POST 在途时连点确认只发一次请求（同步 ref 锁，不等重渲染）", async () => {
  const gate = deferred();
  let posts = 0;
  const wrapped = async () => { posts++; return gate.promise; };
  const hSlow = makeDeleteHarness({ apiFetch: wrapped });
  const p1 = hSlow.onDeleteSelected();
  const p2 = hSlow.onDeleteSelected();
  try {
    assert.equal(posts, 1, "第一次 POST 未返回前第二次调用不得再发请求");
  } finally {
    gate.resolve({ ok: true, json: async () => ({ deleted: 1 }) });
  }
  await Promise.all([p1, p2]);
  assert.equal(hSlow.deps.deletingRef.current, false);
});

test("刷新在途：目录 effect 立即清空勾选、收回确认，且期间删除处理器拒绝发请求", async () => {
  const eff = runDirectoryEffect();
  assert.equal(eff.listLoadingRef.current, true, "刷新在途标记必须同步置 true");
  assert.ok(eff.calls.some(([fn, arg]) => fn === "setSelectedIds" && arg instanceof Set && arg.size === 0),
    "刷新开始必须清空已勾选 id");
  assert.ok(eff.calls.some(([fn, arg]) => fn === "setConfirming" && arg === false),
    "刷新开始必须收回两步确认");

  // 即便状态闭包里仍是旧的 confirming=true / 旧选择（重渲染前的那一瞬），ref 锁也要挡住。
  const h = makeDeleteHarness({ state: { confirming: true } });
  h.deps.listLoadingRef.current = true;
  await h.onDeleteSelected();
  assert.equal(h.requests.length, 0, "目录刷新在途绝不能把旧列表 id 提交删除");

  eff.deferred.resolve({ ok: true, json: async () => ({ entities: [{ id: "e2", name: "Beta" }], total: 1, totalExact: true }) });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(eff.listLoadingRef.current, false, "响应落地后必须解除刷新在途标记");
  eff.cleanup();
});

test("勾选变化会收回已上膛的确认；刷新在途时勾选切换被拒绝", () => {
  const h = makeDeleteHarness({ state: { confirming: true } });
  h.onToggleSelected("e2");
  assert.equal(h.state.confirming, false, "改了勾选就必须重新确认，不能沿用旧上膛态");

  const hLoading = makeDeleteHarness({ state: { confirming: true } });
  hLoading.deps.listLoadingRef.current = true;
  hLoading.onToggleSelected("e2");
  assert.equal(hLoading.state.confirming, true, "刷新在途时勾选切换被忽略，也不应产生半新不旧的确认态");
});

test("ego 图请求竞态：后发起的请求先到，先前请求迟到或报错都不得覆盖新结果", async () => {
  const dOld = deferred();
  const dNew = deferred();
  const { load, state } = makeLoadHarness((url) => {
    return decodeURIComponent(url).includes("entity=Old") ? dOld.promise : dNew.promise;
  });
  const pOld = load("Old", 1);
  const pNew = load("New", 1);

  dNew.resolve({ ok: true, status: 200, json: async () => ({ nodes: [{ id: "new" }] }) });
  await pNew;
  assert.equal(state.status, "ready");
  assert.deepEqual(state.data, { nodes: [{ id: "new" }] });

  dOld.resolve({ ok: true, status: 200, json: async () => ({ nodes: [{ id: "old" }] }) });
  await pOld;
  assert.deepEqual(state.data, { nodes: [{ id: "new" }] }, "旧请求迟到的响应不得覆盖当前实体的新结果");

  const eOld = deferred();
  const eNew = deferred();
  const second = makeLoadHarness((url) => (decodeURIComponent(url).includes("entity=Old") ? eOld.promise : eNew.promise));
  const qOld = second.load("Old", 1);
  const qNew = second.load("New", 1);
  eNew.resolve({ ok: true, status: 200, json: async () => ({ nodes: [{ id: "new" }] }) });
  await qNew;
  eOld.reject(new Error("late network failure"));
  await qOld;
  assert.equal(second.state.status, "ready", "过期请求的迟到报错不得把新结果刷成 error 态");
  assert.deepEqual(second.state.data, { nodes: [{ id: "new" }] });
});

test("focusEntity 指向不在当前结果集时回落到首项或空，不一直占着详情面板", () => {
  const src = sliceBetween(
    clientSource,
    "      // Auto-select the first entity of the current result set",
    "      }, [entities, focusEntity]);",
    "focusEntity fallback effect"
  );
  const runEffect = (entities, focusEntity, initialName) => {
    let current = initialName;
    const useEffect = (fn) => fn();
    const setEntityName = (v) => { current = typeof v === "function" ? v(current) : v; };
    const fn = new Function("useEffect", "setEntityName", "entities", "focusEntity", `${src}\nreturn true;`);
    fn(useEffect, setEntityName, entities, focusEntity);
    return current;
  };
  const list = [{ id: "1", name: "Alpha" }, { id: "2", name: "Beta" }];
  assert.equal(runEffect(list, "Beta", "Beta"), "Beta", "focusEntity 在结果集里时正常保持");
  assert.equal(runEffect(list, "Gamma", "Gamma"), "Alpha", "focusEntity 被搜索/筛选排除后回落到结果集首项");
  assert.equal(runEffect([], "Gamma", "Gamma"), "", "结果集为空时清掉不在结果集里的 focusEntity");
});

// --- readBody 断连 / 半包 -------------------------------------------------------

class FakeRes extends EventEmitter {
  constructor() { super(); this.statusCode = 200; this.body = ""; this.writableEnded = false; }
  writeHead(code, headers) { this.statusCode = code; this.headers = headers; return this; }
  end(text) { this.body = text ?? ""; this.writableEnded = true; this.emit("end"); return this; }
}

function setupApi() {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const settings = createSettings(store.db);
  const commands = { add: () => {}, remove: () => {}, list: () => [] };
  const routes = [];
  const ctx = { webServer: { register(route) { routes.push(route); return () => {}; } } };
  createApi(ctx, service, settings, commands, null, undefined, FAKE_API_TOKEN);
  const call = (path, req) => {
    const route = routes.find((r) => r.path === path);
    assert.ok(route, `route ${path} registered`);
    const res = new FakeRes();
    return Promise.resolve(route.handler(req, res)).then(() => res);
  };
  return { store, service, call, close: () => store.close() };
}

function partialRequest(path, partialJson, eventName) {
  const r = new EventEmitter();
  r.url = path;
  r.method = "POST";
  r.headers = { authorization: `Bearer ${FAKE_API_TOKEN}` };
  process.nextTick(() => {
    if (partialJson) r.emit("data", Buffer.from(partialJson));
    r.emit(eventName, new Error("socket hang up"));
    // 模拟底层先 error 后 close/end 的脏序：迟到的 end 不得二次处理
    r.emit("end");
  });
  return r;
}

test("readBody 断连/半包：POST /entities/prune 收到半截 JSON 后 error/aborted 不当空体真删", async () => {
  for (const eventName of ["error", "aborted"]) {
    const env = setupApi();
    try {
      const orphan = env.store.createEntity({ name: `orphan-${eventName}`, type: "concept" });
      let pruneCalls = 0;
      const origPrune = env.service.pruneOrphanEntities;
      env.service.pruneOrphanEntities = (...args) => { pruneCalls++; return origPrune(...args); };
      const res = await env.call("/api/dsh-mneme/entities/prune",
        partialRequest("/api/dsh-mneme/entities/prune", '{"dryRun":false', eventName));
      assert.equal(pruneCalls, 0, `半截请求（${eventName}）绝不能触发 pruneOrphanEntities`);
      assert.equal(env.store.db.prepare("SELECT COUNT(*) AS c FROM entities WHERE id = ?").get(orphan.id).c, 1,
        "孤儿实体不得因断连半包被回收");
      assert.equal(res.statusCode, 400, "连接仍可写时回 400 告知请求未处理");
    } finally {
      env.close();
    }
  }
});

test("readBody 断连/半包：POST /entities/delete 收到半截 id 后 error 不删任何实体", async () => {
  const env = setupApi();
  try {
    const e = env.store.createEntity({ name: "keep-me", type: "concept" });
    const res = await env.call("/api/dsh-mneme/entities/delete",
      partialRequest("/api/dsh-mneme/entities/delete", `{"ids":["${e.id}"`, "error"));
    assert.equal(env.store.db.prepare("SELECT COUNT(*) AS c FROM entities WHERE id = ?").get(e.id).c, 1);
    assert.equal(res.statusCode, 400);
  } finally {
    env.close();
  }
});

test("readBody 正常请求不受影响：完整 dryRun=true 只预览不删除", async () => {
  const env = setupApi();
  try {
    env.store.createEntity({ name: "preview-me", type: "concept" });
    const r = new EventEmitter();
    r.url = "/api/dsh-mneme/entities/prune";
    r.method = "POST";
    r.headers = { authorization: `Bearer ${FAKE_API_TOKEN}` };
    const done = env.call("/api/dsh-mneme/entities/prune", r);
    process.nextTick(() => { r.emit("data", Buffer.from(JSON.stringify({ dryRun: true }))); r.emit("end"); });
    const out = await done;
    assert.equal(out.statusCode, 200);
    assert.equal(env.store.db.prepare("SELECT COUNT(*) AS c FROM entities WHERE name = 'preview-me'").get().c, 1);
  } finally {
    env.close();
  }
});

// --- 实体写入事务边界 ------------------------------------------------------------

test("extractor 把实体解析与属性/关系写入放进同一事务，微任务里删实体不留悬空 attr", async () => {
  const store = createStore(":memory:");
  try {
    const memory = store.save({ type: "project", title: "tx-race", content: "Alpha 使用 Beta" });
    let runAtomicallyCalls = 0;
    let saveAttrInTxCount = 0;
    let saveAttrTotal = 0;
    let scheduledDeletes = 0;
    const facade = {
      findEntityByName: (...a) => store.findEntityByName(...a),
      createEntity: (args) => {
        const created = store.createEntity(args);
        // 旧实现里 resolveEntity 是 async，for 循环 `await resolveEntity` 会让出一次微任务，
        // 这条 microtask 正好插在 createEntity 与 saveAttr 之间执行删除。
        queueMicrotask(() => {
          scheduledDeletes++;
          store.deleteEntities([created.id]);
        });
        return created;
      },
      updateEntity: (...a) => store.updateEntity(...a),
      saveAttr: (...a) => {
        saveAttrTotal++;
        if (store.db.isTransaction) saveAttrInTxCount++;
        return store.saveAttr(...a);
      },
      saveRelation: (...a) => store.saveRelation(...a),
      runAtomically: (fn) => {
        runAtomicallyCalls++;
        return store.runAtomically(fn);
      }
    };
    const callLLM = async () => JSON.stringify({
      entities: [
        { name: "AlphaTx", type: "technology", attrs: [{ key: "kind", value: "framework", confidence: 0.9 }] },
        { name: "BetaTx", type: "technology", attrs: [{ key: "role", value: "runtime", confidence: 0.9 }] }
      ],
      relations: []
    });
    const result = await extractEntities({ id: memory.id, content: memory.content }, {
      store: facade, config: testConfig({}), callLLM
    });
    assert.equal(result.ok, true);
    assert.ok(runAtomicallyCalls >= 1, "必须调用 store.runAtomically 包事务（去掉事务包装这里必红）");
    assert.ok(saveAttrTotal >= 2, "属性写入确实发生了");
    assert.equal(saveAttrInTxCount, saveAttrTotal, "每一次 saveAttr 都必须执行在数据库事务内");
    assert.equal(scheduledDeletes, 2, "两条微任务删除都已执行（在事务提交之后）");
    const dangling = store.db.prepare(
      "SELECT COUNT(*) AS c FROM entity_attrs a LEFT JOIN entities e ON e.id = a.entity_id WHERE e.id IS NULL"
    ).get().c;
    assert.equal(dangling, 0, "微任务删除发生在事务提交后，deleteEntities 会连 attr 一起清掉，不留悬空行");
  } finally {
    store.close();
  }
});

test("实体目录搜索对非 ASCII 大小写折叠（É/é、西里尔、德语变音），且 LIKE 通配符仍被转义", () => {
  const store = createStore(":memory:");
  try {
    store.createEntity({ name: "École Polytechnique", type: "organization" });
    store.createEntity({ name: "ПриветМир", type: "concept" });
    store.createEntity({ name: "Übermensch", type: "concept" });
    store.createEntity({ name: "C%", type: "concept" });
    store.createEntity({ name: "CXX", type: "concept" });

    assert.deepEqual(store.listEntities({ q: "éCOLE" }).map((e) => e.name), ["École Polytechnique"]);
    assert.equal(store.countEntities({ q: "École" }), 1, "countEntities 与 listEntities 用同一搜索谓词");
    assert.deepEqual(store.listEntities({ q: "привет" }).map((e) => e.name), ["ПриветМир"]);
    assert.deepEqual(store.listEntities({ q: "über" }).map((e) => e.name), ["Übermensch"]);
    assert.deepEqual(store.listEntities({ q: "c%" }).map((e) => e.name), ["C%"], "% 仍按字面量转义而非通配符");
  } finally {
    store.close();
  }
});
