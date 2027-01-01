// #838 / #837 评审跟进行为测试：
// 不只做静态子串断言——从 lib/client.js 切出 EntityPanel 的真实函数体，注入 mock
// 驱动执行；后端则直接跑 createApi 路由、extractEntities 与真实 SQLite store。
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    // #807：目录查询多了工作区筛选这一项状态，空串 = 全部（与组件里的初始值一致）。
    workspaceScope: "",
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
      debouncedQ, typeFilter, healthFilter, sortBy, workspaceScope, setEntities, setEntityTotal,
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

function partialRequest(path, partialJson, eventName, { emitEnd = true } = {}) {
  const r = new EventEmitter();
  r.url = path;
  r.method = "POST";
  r.headers = { authorization: `Bearer ${FAKE_API_TOKEN}` };
  process.nextTick(() => {
    if (partialJson) r.emit("data", Buffer.from(partialJson));
    r.emit(eventName, new Error("socket hang up"));
    // 模拟底层先 error 后 close/end 的脏序：迟到的 end 不得二次处理
    if (emitEnd) r.emit("end");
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

test("readBody 断连/半包：不补发 end 时 error/aborted 也立即回 400 request-incomplete 且不写库", async () => {
  const cases = [
    { path: "/api/dsh-mneme/entities/prune", partial: '{"dryRun":false' },
    { path: "/api/dsh-mneme/entities/delete", partial: '{"ids":["missing-id"' },
  ];
  for (const { path, partial } of cases) {
    for (const eventName of ["error", "aborted"]) {
      const env = setupApi();
      try {
        const keep = env.store.createEntity({ name: "no-end-keep", type: "concept" });
        let pruneCalls = 0;
        const origPrune = env.service.pruneOrphanEntities;
        env.service.pruneOrphanEntities = (...args) => { pruneCalls++; return origPrune(...args); };
        const pending = env.call(path, partialRequest(path, partial, eventName, { emitEnd: false }));
        let timer;
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`未补发 end 时 ${path} (${eventName}) 超时未返回`)), 1500);
        });
        let res;
        try {
          res = await Promise.race([pending, timeout]);
        } finally {
          clearTimeout(timer);
        }
        assert.equal(res.writableEnded, true, "响应必须已结束，不能悬挂到客户端再发 end");
        assert.equal(res.statusCode, 400);
        assert.equal(JSON.parse(res.body).error, "request-incomplete");
        assert.equal(pruneCalls, 0);
        assert.equal(env.store.db.prepare("SELECT COUNT(*) AS c FROM entities WHERE id = ?").get(keep.id).c, 1);
      } finally {
        env.close();
      }
    }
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

const jsonLLM = (payload) => async () => JSON.stringify(payload);

test("extractor 用 BEGIN IMMEDIATE（runAtomically immediate:true）拿写锁", async () => {
  const store = createStore(":memory:");
  try {
    const memory = store.save({ type: "project", title: "imm-tx", content: "Alpha 使用 Beta" });
    const seenOptions = [];
    const origRun = store.runAtomically;
    store.runAtomically = (fn, options) => { seenOptions.push(options); return origRun(fn, options); };
    const res = await extractEntities(memory, {
      store,
      config: testConfig({}),
      callLLM: jsonLLM({ entities: [{ name: "Alpha", type: "technology", attrs: [{ key: "k", value: "v", confidence: 0.9 }] }], relations: [] }),
    });
    assert.equal(res.ok, true);
    assert.equal(seenOptions.length, 1);
    assert.equal(seenOptions[0]?.immediate, true, "抽取持久化必须走 BEGIN IMMEDIATE，防 WAL 快照升级 BUSY_SNAPSHOT 被吞");
  } finally {
    store.close();
  }
});

test("extractor：SQLITE_FULL 等导致事务自动回滚后立即中止，不沿用已回滚实体 ID 留下悬空 attr", async () => {
  for (const withSqliteCode of [true, false]) {
    const store = createStore(":memory:");
    try {
      const memory = store.save({ type: "project", title: "sql-full", content: "Alpha 与 Beta" });
      let saveAttrCalls = 0;
      const origSaveAttr = store.saveAttr;
      store.saveAttr = (args) => {
        saveAttrCalls++;
        if (saveAttrCalls === 1) {
          store.db.exec("ROLLBACK"); // 模拟 SQLite 因 SQLITE_FULL 等致命错误自动回滚整个事务
          throw withSqliteCode
            ? Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" })
            : new Error("write failed after transaction rollback");
        }
        return origSaveAttr(args);
      };
      const res = await extractEntities(memory, {
        store,
        config: testConfig({}),
        callLLM: jsonLLM({
          entities: [
            { name: "Alpha", type: "technology", attrs: [{ key: "k1", value: "v1", confidence: 0.9 }] },
            { name: "Beta", type: "technology", attrs: [{ key: "k2", value: "v2", confidence: 0.9 }] },
          ],
          relations: [],
        }),
      });
      assert.equal(res.ok, false, "事务已回滚后不得伪装成 ok:true（withSqliteCode=" + withSqliteCode + "）");
      assert.equal(saveAttrCalls, 1, "事务已回滚后不得继续用旧 entity_id 写第二条 attr");
      assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM entity_attrs").get().c, 0, "不得留下悬空 entity_attrs");
      assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM entities").get().c, 0, "整事务回滚，新建实体不残留");
    } finally {
      store.close();
    }
  }
});

test("extractor：runAtomically 抛 SQLITE_BUSY_SNAPSHOT 时返回 ok:false，不误报 ok:true 触发永久 empty-entities", async () => {
  const store = createStore(":memory:");
  try {
    const memory = store.save({ type: "project", title: "busy-snap", content: "Alpha" });
    store.runAtomically = () => {
      throw Object.assign(new Error("database is locked (SQLITE_BUSY_SNAPSHOT)"), { code: "SQLITE_BUSY_SNAPSHOT" });
    };
    const res = await extractEntities(memory, {
      store,
      config: testConfig({}),
      callLLM: jsonLLM({ entities: [{ name: "Alpha", type: "technology", attrs: [] }], relations: [] }),
    });
    assert.equal(res.ok, false);
    assert.match(String(res.error), /SQLITE_BUSY/);
  } finally {
    store.close();
  }
});

test("extractor：非存储类普通单项错误仍按原口径跳过该项、不拖垮整批", async () => {
  const store = createStore(":memory:");
  try {
    const memory = store.save({ type: "project", title: "skip-one", content: "Alpha 与 Beta" });
    const origSaveAttr = store.saveAttr;
    store.saveAttr = (args) => {
      if (args.attr_key === "bad") throw new Error("bad attr value");
      return origSaveAttr(args);
    };
    const res = await extractEntities(memory, {
      store,
      config: testConfig({}),
      callLLM: jsonLLM({
        entities: [
          { name: "Alpha", type: "technology", attrs: [{ key: "bad", value: "x", confidence: 0.9 }] },
          { name: "Beta", type: "technology", attrs: [{ key: "good", value: "y", confidence: 0.9 }] },
        ],
        relations: [],
      }),
    });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, 1);
    assert.equal(res.attrs.length, 1);
    assert.equal(res.attrs[0].attr_key, "good");
  } finally {
    store.close();
  }
});

test("mneme_fold 与查询参数同口径：ΟΣ / Σ / ς 互搜，组合符 NFC 生效且不做 NFKC 全角折叠", () => {
  const store = createStore(":memory:");
  try {
    store.createEntity({ name: "ΟΣ", type: "organization" });
    store.createEntity({ name: "Café", type: "project" });
    store.createEntity({ name: "ＡＢ", type: "project" });
    assert.ok(store.listEntities({ q: "Σ" }).some((e) => e.name === "ΟΣ"), "词尾 ς 归一成 σ 后，单查 Σ 必须命中 ΟΣ");
    assert.ok(store.listEntities({ q: "ος" }).some((e) => e.name === "ΟΣ"));
    assert.ok(store.listEntities({ q: "σ" }).some((e) => e.name === "ΟΣ"));
    assert.ok(store.listEntities({ q: "cafe\u0301" }).some((e) => e.name === "Café"), "分解形式组合符经 NFC 后命中 Café");
    assert.equal(store.listEntities({ q: "ab" }).some((e) => e.name === "ＡＢ"), false, "只做 NFC，全角ＡＢ不被 NFKC 折叠成 ab");
  } finally {
    store.close();
  }
});

test("extractor：真实两连接 WAL 下 BEGIN IMMEDIATE 在首条查询前持写锁，第二连接并发写不再触发 SQLITE_BUSY_SNAPSHOT 静默空结果", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mneme-842-"));
  const dbPath = join(dir, "wal.db");
  const store1 = createStore(dbPath);
  const store2 = createStore(dbPath);
  t.after(() => {
    try { store1.close(); } catch {}
    try { store2.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });
  store2.db.exec("PRAGMA busy_timeout = 50");
  const memory = store1.save({ type: "project", title: "two-conn", content: "Alpha" });
  let secondConnErr = null;
  let findCalls = 0;
  const origFind = store1.findEntityByName.bind(store1);
  store1.findEntityByName = (name, type) => {
    const found = origFind(name, type); // store1 的第一条 SELECT 已执行完
    findCalls++;
    if (findCalls === 1) {
      try {
        store2.createEntity({ name: "OmegaConcurrent", type: "organization" });
      } catch (err) {
        secondConnErr = err;
      }
    }
    return found;
  };
  const res = await extractEntities(memory, {
    store: store1,
    config: testConfig({}),
    callLLM: jsonLLM({
      entities: [{ name: "Alpha", type: "technology", attrs: [{ key: "k1", value: "v1", confidence: 0.9 }] }],
      relations: [],
    }),
  });
  assert.equal(res.ok, true, "IMMEDIATE 持锁下本事务写入应成功提交，不得因并发写变成 ok:false");
  assert.equal(res.attrs.length, 1, "必须真正写入 1 条属性，不得静默空结果");
  assert.equal(store1.db.prepare("SELECT COUNT(*) AS c FROM entity_attrs WHERE attr_key = 'k1'").get().c, 1);
  assert.ok(secondConnErr && (/SQLITE_BUSY|database is locked/i.test(String(secondConnErr.code || "") + " " + String(secondConnErr.message)) || secondConnErr.errcode === 5), "IMMEDIATE 写锁应挡住第二连接写入（收到 SQLITE_BUSY），实际：" + String(secondConnErr));
});

test("runAtomically：嵌套调用 immediate:true 不重复 BEGIN、不破坏外层事务", () => {
  const store = createStore(":memory:");
  try {
    let ran = false;
    const val = store.runAtomically(() => {
      assert.equal(store.db.isTransaction, true);
      const inner = store.runAtomically(() => {
        ran = store.db.isTransaction;
        return 7;
      }, { immediate: true });
      assert.equal(inner, 7);
      return inner + 1;
    }, { immediate: true });
    assert.equal(val, 8);
    assert.equal(ran, true);
    assert.equal(store.db.isTransaction, false);
  } finally {
    store.close();
  }
});

test("extractor：实体解析与关系写入两处 catch 同样在事务回滚后中止（三条 catch 全覆盖）", async () => {
  for (const stage of ["resolve", "relation"]) {
    const store = createStore(":memory:");
    try {
      const memory = store.save({ type: "project", title: "rollback-" + stage, content: "Alpha Beta" });
      if (stage === "resolve") {
        const origCreate = store.createEntity.bind(store);
        let created = 0;
        store.createEntity = (args) => {
          created++;
          if (created === 2) {
            store.db.exec("ROLLBACK");
            throw new Error("resolve write failed after rollback");
          }
          return origCreate(args);
        };
      } else {
        store.saveRelation = () => {
          store.db.exec("ROLLBACK");
          throw Object.assign(new Error("relation disk full"), { code: "SQLITE_FULL" });
        };
      }
      // #730 合并后：默认档 entityExtractionRelations=auto，而 entityRecall / graphAnchoring
      // 都没开时解析层会直接丢弃 relations，下面的 relation 阶段就永远走不到 saveRelation。
      // 本测试要考的是关系写入 catch 的回滚中止，显式打开 "on" 让关系边真的流到落库步骤。
      const res = await extractEntities(memory, {
        store,
        config: testConfig({ entityExtractionRelations: "on" }),
        callLLM: jsonLLM({
          entities: [
            { name: "Alpha", type: "technology", attrs: [{ key: "ka", value: "1", confidence: 0.9 }] },
            { name: "Beta", type: "technology", attrs: [] },
          ],
          relations: [{ from: "Alpha", to: "Beta", type: "related_to" }],
        }),
      });
      assert.equal(res.ok, false, stage + " catch 不得在事务回滚后伪装成功");
      assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM entity_attrs").get().c, 0, stage + " 不得残留悬空 attr");
      assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM entity_relations").get().c, 0, stage + " 不得残留悬空 relation");
      assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM entities").get().c, 0, stage + " 整事务回滚不留半建实体");
    } finally {
      store.close();
    }
  }
});

test("extractor：node:sqlite 原生 ERR_SQLITE_ERROR（事务未自动回滚的写冲突）同样整体回滚并返回 ok:false", async () => {
  const store = createStore(":memory:");
  try {
    const memory = store.save({ type: "project", title: "sqlite-err-shape", content: "Alpha Beta" });
    let calls = 0;
    const origSaveAttr = store.saveAttr.bind(store);
    store.saveAttr = (args) => {
      calls++;
      if (calls === 1) {
        assert.equal(store.db.isTransaction, true, "前置条件：抛出时事务仍处于活动状态");
        throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5, errstr: "database is locked" });
      }
      return origSaveAttr(args);
    };
    const res = await extractEntities(memory, {
      store,
      config: testConfig({}),
      callLLM: jsonLLM({
        entities: [
          { name: "Alpha", type: "technology", attrs: [{ key: "k1", value: "v1", confidence: 0.9 }] },
          { name: "Beta", type: "technology", attrs: [{ key: "k2", value: "v2", confidence: 0.9 }] },
        ],
        relations: [],
      }),
    });
    assert.equal(res.ok, false, "ERR_SQLITE_ERROR 不得被当成普通单项错误跳过并提交半截事务");
    assert.equal(store.db.isTransaction, false, "runAtomically 应已回滚整个事务");
    assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM entity_attrs").get().c, 0);
  } finally {
    store.close();
  }
});
