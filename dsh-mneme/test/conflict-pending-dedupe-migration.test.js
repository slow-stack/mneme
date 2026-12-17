import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store.js";

// 回归（issue #605）：conflict_pending 的未决重复行去重迁移。
//
// 这段代码会改动**存量库**，出错的后果不是"面板上多一行"，而是整个 open 直接抛
// UNIQUE、插件起不来。所以要盖三件事：
//   1. 存量重复行（同一对未决 3 行）在 open 时被合并成 1 行未决，不抛错；
//   2. 被合并掉的行不删，写 superseded_by 指向留下的那行（rowid 最小），可追溯；
//   3. 迁移之后部分唯一索引真的在拦重复——再插一行同对未决必须撞约束；
//      而**已裁决**的同对重复必须仍然允许（人工裁决后重新入队那条路径）。

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), "mneme-605-mig-"));
  return join(dir, "legacy.db");
}

// 造一个"旧版本库"：先让 createStore 建全表，再手工拆掉唯一索引、灌入重复行。
function makeLegacyDbWithDuplicates(path) {
  const store = createStore(path);
  store.close();

  const raw = new DatabaseSync(path);
  raw.exec("DROP INDEX IF EXISTS idx_conflict_pending_pair_unresolved");
  // 旧版本库不可能有这条迁移记录——抹掉它，才是"升级前就存在重复行"的真实形态。
  // 留着记录会让下次 open 跳过去重、直接在建索引处炸掉（正是这条用例要防的事）。
  raw.prepare("DELETE FROM applied_migrations WHERE id = ?").run("2026-12-conflict-pending-unresolved-pair-unique");
  const insert = raw.prepare(
    `INSERT INTO conflict_pending (id, run_id, memory_a, memory_b, reason, created_at)
     VALUES (?, 'run-legacy', 'mem-a', 'mem-b', 'similar', ?)`
  );
  insert.run("cp-1", "2026-11-02T07:45:00.000Z");
  insert.run("cp-2", "2026-11-02T07:45:00.001Z");
  insert.run("cp-3", "2026-11-02T07:45:00.002Z");
  raw.close();
}

test("sleep #605: legacy duplicate unresolved pairs collapse to one on open", () => {
  const path = tmpDb();
  makeLegacyDbWithDuplicates(path);

  const store = createStore(path); // 修复前：这里会抛 UNIQUE constraint failed
  const pending = store.listConflictPending({ includeResolved: false, limit: 50 });
  assert.equal(pending.length, 1, `exactly one unresolved row must survive, got ${pending.length}`);
  assert.equal(pending[0].id, "cp-1", "the lowest rowid row is the one kept");

  // 被合并掉的行没被删：总数仍是 3，另外两行指向 cp-1。
  const raw = new DatabaseSync(path);
  const all = raw.prepare("SELECT id, superseded_by FROM conflict_pending ORDER BY id").all();
  raw.close();
  assert.equal(all.length, 3, "merged duplicates must be kept, not deleted");
  assert.deepEqual(
    all.map((r) => [r.id, r.superseded_by]),
    [["cp-1", null], ["cp-2", "cp-1"], ["cp-3", "cp-1"]],
    "every merged row must point at the surviving row"
  );

  store.close();
});

test("sleep #605: the partial unique index blocks new duplicates but allows re-entry after resolution", () => {
  const path = tmpDb();
  const store = createStore(path);

  const first = store.saveConflictPending({ run_id: "r1", memory_a: "a", memory_b: "b", reason: "similar" });
  assert.equal(first.fresh, true, "the first park is fresh");
  const second = store.saveConflictPending({ run_id: "r2", memory_a: "a", memory_b: "b", reason: "similar" });
  assert.equal(second.fresh, false, "parking the same unresolved pair again is not fresh");
  assert.equal(second.id, first.id, "it must return the existing row, not insert a second");
  assert.equal(store.countConflictPending(), 1, "no duplicate row may be created");

  // 数据库层的闸门是真的在拦，不只是靠函数里的判断。
  const raw = new DatabaseSync(path);
  assert.throws(
    () => raw.prepare(
      `INSERT INTO conflict_pending (id, memory_a, memory_b, reason, created_at)
       VALUES ('cp-forced', 'a', 'b', 'similar', '2026-12-17T00:00:00.000Z')`
    ).run(),
    /UNIQUE|constraint/i,
    "a raw duplicate insert must hit the partial unique index"
  );
  raw.close();

  // 裁决之后同对重复必须被允许——否则「裁决后一侧又被改过就重新入队」这条路会断。
  // 但这条路径有前置条件：必须真的有一侧在裁决之后被改过（updated_at > resolved_at），
  // 否则 saveConflictPending 会判「没变过」直接返回 undefined，那不是约束在拦。
  const memA = store.save({ type: "history", title: "a", content: "alpha" });
  const memB = store.save({ type: "history", title: "b", content: "beta" });
  const parked = store.saveConflictPending({ run_id: "r0", memory_a: memA.id, memory_b: memB.id, reason: "similar" });
  store.resolveConflictPending(parked.id, { winner: memA.id });
  store.update(memA.id, { content: "alpha changed after review" });

  const reParked = store.saveConflictPending({ run_id: "r3", memory_a: memA.id, memory_b: memB.id, reason: "similar" });
  assert.equal(reParked?.fresh, true, "a resolved pair may be parked again once a side changed");
  assert.notEqual(reParked.id, parked.id, "the re-entry is a new row, the resolved one stays as history");
  assert.equal(store.countConflictPending(), 2, "both unresolved pairs are counted (a/b from r1, plus the re-entry)");

  store.close();
});

test("sleep #605: migration is idempotent and recorded once", () => {
  const path = tmpDb();
  makeLegacyDbWithDuplicates(path);
  createStore(path).close();

  // 第二次 open：迁移已登记，不该再动 superseded_by，也不该抛错。
  const store = createStore(path);
  const raw = new DatabaseSync(path);
  const rows = raw.prepare("SELECT id, superseded_by FROM conflict_pending ORDER BY id").all();
  const applied = raw.prepare(
    "SELECT COUNT(*) AS n FROM applied_migrations WHERE id = ?"
  ).get("2026-12-conflict-pending-unresolved-pair-unique");
  raw.close();
  assert.equal(applied.n, 1, "the migration must be recorded exactly once");
  assert.deepEqual(rows.map((r) => r.superseded_by), [null, "cp-1", "cp-1"], "state is stable across reopens");
  assert.equal(store.countConflictPending(), 1);
  store.close();
});

// 这条盖的是事务边界本身：去重、登记、建索引三件事必须同生共死。
//
// 分开做的话，建索引失败时去重与登记已经落盘，下一次 open 看到 applied_migrations
// 有记录就跳过去重、直接在建索引处再炸一次——库从此永久打不开，且没有任何自愈路径。
// 所以这里要证明：建索引失败时迁移记录**没有**被留下，修好障碍后重新 open 能自己走完。
//
// 触发方式：占一个与索引同名的 TABLE。SQLite 的索引与表共用一个命名空间，
// CREATE UNIQUE INDEX 会直接抛 "there is already a table named ..."。
test("sleep #605: a failed index build leaves no migration record, so the next open can retry", () => {
  const path = tmpDb();
  makeLegacyDbWithDuplicates(path);

  // 设置障碍：同名的 TABLE 占住索引名。
  const blocker = new DatabaseSync(path);
  blocker.exec("CREATE TABLE idx_conflict_pending_pair_unresolved (x INTEGER)");
  blocker.close();

  assert.throws(
    () => createStore(path),
    /already a table named|already exists/i,
    "the blocking table must make the index build fail"
  );

  // 关键断言：失败之后迁移记录不能留下。
  const after = new DatabaseSync(path);
  const applied = after.prepare(
    "SELECT COUNT(*) AS n FROM applied_migrations WHERE id = ?"
  ).get("2026-12-conflict-pending-unresolved-pair-unique");
  const dupes = after.prepare(
    "SELECT COUNT(*) AS n FROM conflict_pending WHERE resolved_at IS NULL AND superseded_by IS NULL"
  ).get();
  after.close();
  assert.equal(applied.n, 0, "a failed migration must not be recorded as applied");
  assert.equal(dupes.n, 3, "the dedupe UPDATE must roll back together with the index build");

  // 障碍移除后重新 open：迁移从头走一遍，自己修好。
  const fixer = new DatabaseSync(path);
  fixer.exec("DROP TABLE idx_conflict_pending_pair_unresolved");
  fixer.close();

  const store = createStore(path);
  assert.equal(store.countConflictPending(), 1, "the retry collapses the duplicates");
  const raw = new DatabaseSync(path);
  const appliedNow = raw.prepare(
    "SELECT COUNT(*) AS n FROM applied_migrations WHERE id = ?"
  ).get("2026-12-conflict-pending-unresolved-pair-unique");
  raw.close();
  assert.equal(appliedNow.n, 1, "the retry records the migration exactly once");
  store.close();
});
