import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createSleepScheduler } from "../src/dream/sleep.js";
import { testConfig } from "./helpers/test-config.js";

// 回归（issue #605）：两个进程同时对同一个库跑 sleep，同一对记忆会被各自判一遍，
// 两份裁决互相覆盖。进程内的 `running` 旗子只挡自己这一份调度器，挡不住第二个进程
// ——所以写者身份必须落在共享的 SQLite 里，用一条 CAS 语句决出胜负。
//
// 三个断言方向，缺一不可：
//   1. 有人持有时，第二个调度器**根本不调用 onRun**（省一次 LLM 调用只是副产品，
//      真正的目的是防止两侧同时写 conflict_pending）；
//   2. 持有者崩溃后（租约过期没释放），下一个进程必须能抢到——否则一次 kill -9
//      就永久锁死 sleep，比原来的重复判更糟；
//   3. 正常收工必须释放，否则"跑完就锁死"到 TTL 为止，每小时才跑一次的场景会
//      退化成每 5 分钟一次。

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), "mneme-605-"));
  return join(dir, "shared.db");
}

// 两个独立 store 指向同一个库文件 = 两个进程的等价物（各自的连接、各自的 leaseHolder）。
function twoProcesses() {
  const path = tmpDb();
  const a = createStore(path);
  const b = createStore(path);
  return { a, b };
}

function makeScheduler(store, { onRun }) {
  const service = createService({ store, mirror: null, config: testConfig({}) });
  return createSleepScheduler({
    service,
    config: testConfig({ sleepModeEnabled: true, sleepIdleMinutes: 0, sleepMinIntervalHours: 0 }),
    logger: { warn: () => {}, debug: () => {} },
    onRun,
    now: () => Date.now(),
    setTimeoutFn: () => 0,
    clearTimeoutFn: () => {}
  });
}

test("sleep #605: lease CAS — second holder is refused while the first is live", () => {
  const { a, b } = twoProcesses();
  const first = a.acquireSleepLease();
  assert.equal(first.ok, true, "first acquirer wins on an empty lease table");
  assert.equal(first.stolen, false);

  const second = b.acquireSleepLease();
  assert.equal(second.ok, false, "second acquirer must be refused while the lease is live");
  assert.equal(second.holder, first.holder, "refusal reports the incumbent holder");

  // 抢不到的一方也不能续期/释放别人的租约。
  assert.equal(b.heartbeatSleepLease().ok, false, "non-holder cannot renew");
  assert.equal(b.releaseSleepLease(), false, "non-holder cannot release");
  assert.equal(a.readSleepLease().holder, first.holder, "incumbent still owns the lease");

  a.releaseSleepLease();
  assert.equal(b.acquireSleepLease().ok, true, "lease is free again after a clean release");
  a.close();
  b.close();
});

test("sleep #605: an expired lease can be stolen (crash must not lock sleep forever)", async () => {
  const { a, b } = twoProcesses();
  assert.equal(a.acquireSleepLease({ ttlMs: 20 }).ok, true);
  await new Promise((r) => setTimeout(r, 40)); // 模拟持有者被 kill -9：没有任何 finally

  const stolen = b.acquireSleepLease();
  assert.equal(stolen.ok, true, "an expired lease must be acquirable");
  assert.equal(stolen.stolen, true, "the takeover is reported as a steal");
  assert.equal(a.heartbeatSleepLease().ok, false, "the dead holder can no longer renew");
  assert.equal(a.releaseSleepLease(), false, "the dead holder must not delete the new lease");
  assert.equal(b.readSleepLease().holder, b.sleepLeaseHolder());

  const events = b.listSleepLeaseEvents().map((e) => e.event);
  assert.ok(events.includes("expired-steal"), `takeover must be recorded, got ${events.join(",")}`);
  a.close();
  b.close();
});

test("sleep #605: a scheduler that loses the lease never calls onRun", async () => {
  const { a, b } = twoProcesses();
  a.acquireSleepLease(); // 另一个进程正在跑 sleep

  let runs = 0;
  const sched = makeScheduler(b, { onRun: async () => { runs++; return { ok: true }; } });
  const fired = await sched.maybeSchedule();

  assert.equal(fired, false, "a skipped round must report false (nothing ran)");
  assert.equal(runs, 0, "onRun must never be reached when the lease is held elsewhere");
  const events = b.listSleepLeaseEvents().map((e) => e.event);
  assert.ok(events.includes("skipped-busy"), `the skip must be recorded, got ${events.join(",")}`);
  assert.equal(b.readSleepLease().holder, a.readSleepLease().holder, "lease still belongs to the other process");

  await sched.dispose();
  a.close();
  b.close();
});

test("sleep #605: a scheduler releases the lease when its round finishes", async () => {
  const { a, b } = twoProcesses();
  let runs = 0;
  const sched = makeScheduler(a, { onRun: async () => { runs++; return { ok: true }; } });

  assert.equal(await sched.maybeSchedule(), true);
  assert.equal(runs, 1);
  assert.equal(a.readSleepLease(), null, "a finished round must leave no lease behind");
  // 释放之后另一个进程立刻就能进场——不能因为"跑完没放手"把下一轮拖到 TTL。
  assert.equal(b.acquireSleepLease().ok, true, "the next process can start immediately");

  await sched.dispose();
  a.close();
  b.close();
});

test("sleep #605: a failing round still releases the lease", async () => {
  const { a, b } = twoProcesses();
  const sched = makeScheduler(a, { onRun: async () => { throw new Error("boom"); } });

  assert.equal(await sched.maybeSchedule(), false);
  assert.equal(a.readSleepLease(), null, "a thrown round must not leave a stale lease");
  assert.equal(b.acquireSleepLease().ok, true, "the next process can start after a failure");

  await sched.dispose();
  a.close();
  b.close();
});
