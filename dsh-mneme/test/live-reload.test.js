import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createApi } from "../src/api.js";
import { createSettings } from "../src/settings.js";
import { Config } from "../src/config.js";
import { registerStandaloneApi, clearStandaloneApi } from "../src/standalone-registry.js";
import {
  createActivityTracker,
  createReloadScheduler,
  LIVE_RELOAD_DEBOUNCE_MS
} from "../src/live-reload.js";
import { testConfig } from "./helpers/test-config.js";

const FLAGS_CFG = Config({});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Scheduler unit tests (fake clock — deterministic, no real waiting)
// ---------------------------------------------------------------------------

function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    setTimer(fn, ms) {
      const id = ++seq;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next = null;
        for (const [id, entry] of timers) {
          if (entry.at <= target && (!next || entry.at < next.entry.at)) next = { id, entry };
        }
        if (!next) break;
        timers.delete(next.id);
        now = next.entry.at;
        next.entry.fn();
      }
      now = target;
    }
  };
}

test("scheduler: without a restart function it reports unavailable and schedules nothing", () => {
  const clock = fakeClock();
  const scheduler = createReloadScheduler({ restart: null, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  assert.equal(scheduler.available, false);
  assert.equal(scheduler.schedule(), false);
  assert.equal(scheduler.pending, false);
  clock.advance(1000);
});

test("scheduler: rapid saves reset the debounce timer and restart only once", () => {
  const clock = fakeClock();
  let calls = 0;
  const scheduler = createReloadScheduler({
    restart: () => { calls += 1; },
    debounceMs: LIVE_RELOAD_DEBOUNCE_MS,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  assert.equal(scheduler.available, true);
  scheduler.schedule();
  clock.advance(200);
  scheduler.schedule();
  clock.advance(200);
  scheduler.schedule();
  clock.advance(299);
  assert.equal(calls, 0, "still inside the last debounce window");
  clock.advance(1);
  assert.equal(calls, 1, "three saves coalesce into one restart");
});

test("scheduler: cancel clears the armed timer and no restart runs", () => {
  const clock = fakeClock();
  let calls = 0;
  const scheduler = createReloadScheduler({
    restart: () => { calls += 1; },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  scheduler.schedule();
  assert.equal(scheduler.pending, true);
  scheduler.cancel();
  assert.equal(scheduler.pending, false);
  clock.advance(1000);
  assert.equal(calls, 0);
});

test("scheduler: drain holds the restart until in-flight work finishes", async () => {
  const clock = fakeClock();
  const activity = createActivityTracker(50);
  let calls = 0;
  const scheduler = createReloadScheduler({
    restart: () => { calls += 1; },
    drain: () => activity.drain(),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  activity.begin();
  scheduler.schedule();
  clock.advance(LIVE_RELOAD_DEBOUNCE_MS);
  await wait(0);
  assert.equal(calls, 0, "restart must wait for the active handler");
  activity.end();
  await wait(0);
  assert.equal(calls, 1);
});

test("scheduler: drain has a bounded grace and still restarts after it times out", async () => {
  const clock = fakeClock();
  const activity = createActivityTracker(15);
  let calls = 0;
  const scheduler = createReloadScheduler({
    restart: () => { calls += 1; },
    drain: () => activity.drain(),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  activity.begin();
  scheduler.schedule();
  clock.advance(LIVE_RELOAD_DEBOUNCE_MS);
  await wait(30);
  assert.equal(calls, 1);
});

test("scheduler: a rejected or throwing restart is logged, not swallowed silently", async () => {
  const clock = fakeClock();
  const warnings = [];
  const logger = { warn: (msg) => warnings.push(String(msg)) };
  const scheduler = createReloadScheduler({
    restart: () => Promise.reject(new Error("boom")),
    logger,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  scheduler.schedule();
  clock.advance(LIVE_RELOAD_DEBOUNCE_MS);
  await wait(0);
  assert.ok(warnings.some((w) => w.includes("automatic hot reload failed") && w.includes("boom")));
});

// ---------------------------------------------------------------------------
// API integration: real createApi + a fake Cordis fiber
// ---------------------------------------------------------------------------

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
      r.emit("data", Buffer.from(JSON.stringify(body)));
      r.emit("end");
    });
  }
  return r;
}

function sharedWorld() {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const settings = createSettings(store.db);
  const commands = { add: () => {}, remove: () => {}, list: () => [] };
  return { store, service, settings, commands };
}

function mountApi(world, { config = FLAGS_CFG, restart = null } = {}) {
  const routes = [];
  const warnings = [];
  const webServer = {
    register(route) {
      routes.push(route);
      return () => {
        const index = routes.indexOf(route);
        if (index >= 0) routes.splice(index, 1);
      };
    }
  };
  const ctx = { webServer, logger: { warn: (msg) => warnings.push(String(msg)) } };
  const restartCalls = [];
  if (restart !== null) {
    ctx.fiber = {
      restart: () => {
        restartCalls.push(Date.now());
        return restart();
      }
    };
  }
  const api = createApi(ctx, world.service, world.settings, world.commands, undefined, undefined, "", config);
  return { routes, warnings, restartCalls, api };
}

function handler(routes, path) {
  return routes.find((r) => r.kind === "exact" && r.path === path);
}

test("PUT /features: a successful save arms one debounced restart after the response", async () => {
  const world = sharedWorld();
  const ready = [];
  const app = mountApi(world, { restart: () => { ready.push(1); return Promise.resolve(); } });
  const route = handler(app.routes, "/api/dsh-mneme/features");

  const res = new FakeRes();
  await route.handler(req("/api/dsh-mneme/features", "PUT", { autoDream: false }), res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.reload, "scheduled");
  assert.equal(typeof body.bootId, "string");
  assert.ok(body.pendingRestart.includes("autoDream"));
  assert.equal(app.restartCalls.length, 0, "the HTTP response must be sent before the restart runs");

  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 1);

  // 400 validation failure must not arm another restart.
  const bad = new FakeRes();
  await route.handler(req("/api/dsh-mneme/features", "PUT", { noSuchFlag: true }), bad);
  assert.equal(bad.statusCode, 400);
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 1, "a failed save never schedules a restart");
  app.api.dispose();
});

test("PUT /features: rapid saves coalesce into a single restart", async () => {
  const world = sharedWorld();
  const app = mountApi(world, { restart: () => Promise.resolve() });
  const route = handler(app.routes, "/api/dsh-mneme/features");
  for (const patch of [{ autoDream: false }, { autoInject: false }, { "memoryQualityFilter.enabled": false }]) {
    const res = new FakeRes();
    await route.handler(req("/api/dsh-mneme/features", "PUT", patch), res);
    assert.equal(JSON.parse(res.body).reload, "scheduled");
  }
  assert.equal(app.restartCalls.length, 0);
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 100);
  assert.equal(app.restartCalls.length, 1, "three quick saves cost one restart");
  app.api.dispose();
});

test("PUT /features: a no-op save (same value) does not schedule a restart", async () => {
  const world = sharedWorld();
  const app = mountApi(world, { restart: () => Promise.resolve() });
  const route = handler(app.routes, "/api/dsh-mneme/features");
  const defaultSame = new FakeRes();
  await route.handler(req("/api/dsh-mneme/features", "PUT", { autoInject: true }), defaultSame);
  assert.equal(JSON.parse(defaultSame.body).reload, "none");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 0, "saving a value already in effect never restarts");

  const changed = new FakeRes();
  await route.handler(req("/api/dsh-mneme/features", "PUT", { autoDream: false }), changed);
  assert.equal(JSON.parse(changed.body).reload, "scheduled");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 1);

  // A fresh instance after the restart has autoDream=false in its frozen cfg:
  // saving the same value again is a no-op and must not restart a second time.
  const next = mountApi(world, { config: { ...FLAGS_CFG, autoDream: false }, restart: () => Promise.resolve() });
  const same = new FakeRes();
  await handler(next.routes, "/api/dsh-mneme/features").handler(
    req("/api/dsh-mneme/features", "PUT", { autoDream: false }),
    same
  );
  assert.equal(JSON.parse(same.body).reload, "none");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(next.restartCalls.length, 0);
  app.api.dispose();
  next.api.dispose();
});

test("after restart the new instance reads the saved overrides from settings", async () => {
  const world = sharedWorld();
  const first = mountApi(world, { restart: () => Promise.resolve() });
  const put = new FakeRes();
  await handler(first.routes, "/api/dsh-mneme/features").handler(
    req("/api/dsh-mneme/features", "PUT", { autoDream: false }),
    put
  );
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(first.restartCalls.length, 1);
  const firstBootId = JSON.parse(put.body).bootId;
  first.api.dispose();

  // Mirror what apply() does on restart: merge the persisted kv flags into cfg.
  const flags = world.settings.getFeatureFlags();
  const nextConfig = { ...FLAGS_CFG, ...flags };
  const second = mountApi(world, { config: nextConfig });
  const get = new FakeRes();
  await handler(second.routes, "/api/dsh-mneme/features").handler(req("/api/dsh-mneme/features"), get);
  const snap = JSON.parse(get.body);
  assert.notEqual(snap.bootId, firstBootId, "a fresh instance has a fresh bootId");
  assert.equal(snap.effective.autoDream, false, "the new apply sees the saved override");
  assert.deepEqual(snap.pendingRestart, [], "nothing is pending after the reload");
  second.api.dispose();
});

test("dispose cancels a pending restart and removes the old routes without duplicates", async () => {
  const world = sharedWorld();
  const app = mountApi(world, { restart: () => Promise.resolve() });
  const pathsBefore = app.routes.map((r) => r.kind + ":" + r.path);
  const route = handler(app.routes, "/api/dsh-mneme/features");
  const res = new FakeRes();
  await route.handler(req("/api/dsh-mneme/features", "PUT", { autoDream: false }), res);
  assert.equal(JSON.parse(res.body).reload, "scheduled");
  app.api.dispose();
  assert.equal(app.routes.length, 0, "old instance routes are released");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 0, "a disposed instance must not restart later");

  const second = mountApi(world, { config: { ...FLAGS_CFG, autoDream: false } });
  const pathsAfter = second.routes.map((r) => r.kind + ":" + r.path);
  assert.equal(new Set(pathsAfter).size, pathsAfter.length, "no duplicate route registration");
  assert.deepEqual(pathsAfter, pathsBefore, "the same route set is registered again on the fresh instance");
  second.api.dispose();
});

test("PUT /mode: schedules reload only for a real mode change; invalid values never schedule", async () => {
  const world = sharedWorld();
  const app = mountApi(world, { restart: () => Promise.resolve() });
  const route = handler(app.routes, "/api/dsh-mneme/mode");

  const bad = new FakeRes();
  await route.handler(req("/api/dsh-mneme/mode", "PUT", { mode: "turbo" }), bad);
  assert.equal(bad.statusCode, 400);
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 0);

  const light = new FakeRes();
  await route.handler(req("/api/dsh-mneme/mode", "PUT", { mode: "light" }), light);
  const lightBody = JSON.parse(light.body);
  assert.equal(lightBody.mode, "light");
  assert.equal(lightBody.reload, "scheduled");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 1);

  const same = new FakeRes();
  await route.handler(req("/api/dsh-mneme/mode", "PUT", { mode: "light" }), same);
  assert.equal(JSON.parse(same.body).reload, "none");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 1, "saving the same mode again does not restart");
  app.api.dispose();
});

test("PUT /external-api: address/enable changes schedule reload; live token rotation does not", async () => {
  const world = sharedWorld();
  const app = mountApi(world, { restart: () => Promise.resolve() });
  const route = handler(app.routes, "/api/dsh-mneme/external-api");

  const on = new FakeRes();
  await route.handler(req("/api/dsh-mneme/external-api", "PUT", { enabled: true }), on);
  assert.equal(JSON.parse(on.body).reload, "scheduled");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 1);

  const same = new FakeRes();
  await route.handler(req("/api/dsh-mneme/external-api", "PUT", { enabled: true }), same);
  assert.equal(JSON.parse(same.body).reload, "none");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 1);

  registerStandaloneApi({ rotateToken: () => "live-token-0123456789abcdef" });
  try {
    const rotate = new FakeRes();
    await route.handler(req("/api/dsh-mneme/external-api", "PUT", { rotateToken: true }), rotate);
    const body = JSON.parse(rotate.body);
    assert.equal(body.applied, "live");
    assert.equal(body.reload, "none", "live rotation needs no restart");
  } finally {
    clearStandaloneApi();
  }
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 1);
  app.api.dispose();
});

test("PUT /external-api: rotating the token without a live server schedules a reload", async () => {
  const world = sharedWorld();
  const app = mountApi(world, { restart: () => Promise.resolve() });
  const rotate = new FakeRes();
  await handler(app.routes, "/api/dsh-mneme/external-api").handler(
    req("/api/dsh-mneme/external-api", "PUT", { rotateToken: true }),
    rotate
  );
  const body = JSON.parse(rotate.body);
  assert.equal(body.applied, "restart");
  assert.equal(body.reload, "scheduled");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 1);
  app.api.dispose();
});

test("POST /settings-pack: confirm with a flag change schedules reload; dry-run does not", async () => {
  const world = sharedWorld();
  const app = mountApi(world, { restart: () => Promise.resolve() });
  const route = handler(app.routes, "/api/dsh-mneme/settings-pack");
  const pack = { kind: "mneme-settings-pack", version: 1, featureFlags: { autoInject: false } };

  const dry = new FakeRes();
  await route.handler(req("/api/dsh-mneme/settings-pack", "POST", { pack }), dry);
  assert.equal(dry.statusCode, 200);
  assert.equal(JSON.parse(dry.body).dryRun, true);
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 0, "dry-run writes nothing and never restarts");

  const confirm = new FakeRes();
  await route.handler(req("/api/dsh-mneme/settings-pack", "POST", { pack, confirm: true }), confirm);
  assert.equal(confirm.statusCode, 200);
  const body = JSON.parse(confirm.body);
  assert.equal(body.dryRun, false);
  assert.equal(body.reload, "scheduled");
  assert.ok(body.features.pendingRestart.includes("autoInject"));
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 1);
  app.api.dispose();
});

test("restart waits for in-flight HTTP handlers before tearing the instance down", async () => {
  const world = sharedWorld();
  const app = mountApi(world, { restart: () => Promise.resolve() });

  // Hold a /profile PUT open (body never ends): it counts as an active handler.
  const heldReq = new EventEmitter();
  heldReq.url = "/api/dsh-mneme/profile";
  heldReq.method = "PUT";
  heldReq.headers = {};
  const heldRes = new FakeRes();
  const heldPromise = handler(app.routes, "/api/dsh-mneme/profile").handler(heldReq, heldRes);

  const modeRes = new FakeRes();
  await handler(app.routes, "/api/dsh-mneme/mode").handler(
    req("/api/dsh-mneme/mode", "PUT", { mode: "light" }),
    modeRes
  );
  assert.equal(JSON.parse(modeRes.body).reload, "scheduled");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.equal(app.restartCalls.length, 0, "the in-flight request must finish before restart");

  heldReq.emit("data", Buffer.from(JSON.stringify({ profile: "test" })));
  heldReq.emit("end");
  await heldPromise;
  await wait(20);
  assert.equal(app.restartCalls.length, 1);
  app.api.dispose();
});

test("a failing restart is logged with the error and never treated as success", async () => {
  const world = sharedWorld();
  const app = mountApi(world, {
    restart: () => Promise.reject(new Error("restart exploded"))
  });
  const res = new FakeRes();
  await handler(app.routes, "/api/dsh-mneme/features").handler(
    req("/api/dsh-mneme/features", "PUT", { autoDream: false }),
    res
  );
  assert.equal(JSON.parse(res.body).reload, "scheduled");
  await wait(LIVE_RELOAD_DEBOUNCE_MS + 80);
  assert.ok(app.warnings.some((w) => w.includes("automatic hot reload failed") && w.includes("restart exploded")));
  app.api.dispose();
});
