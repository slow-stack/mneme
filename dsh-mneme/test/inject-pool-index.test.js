// Issue #825：注入池与 BM25 语料两条每轮都跑的全表扫描，必须有覆盖索引兜住。
//
// 为什么需要测试而不是只写在注释里：这条改动的失效方式是**静默的**。
// memories 表把 embedding 向量和正文放在同一行（本机实测 embedding 列 97.3 MB、
// 正文平均 160 字节），所以任何 `SCAN memories` 都要为十几个标量列读掉整列向量。
// 索引一旦被删、或末尾的 `id` 被当成冗余去掉，查询仍然**正确返回**、测试仍然全绿，
// 只是从 4.4 ms 退回 70.7 ms（无 id）甚至 603.7 ms（两条索引并存却不 ANALYZE，
// 优化器挑错索引，比不加索引还慢）——没有任何红灯提示「你慢了一个数量级」。
//
// 因此这里锁的是**执行计划**，不是耗时：耗时随机器与库大小漂移，计划不会。
import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.js";

// 与 store.js 里 listInjectPool / listBm25Corpus 的 SQL 保持一致。
// 刻意在测试里重写一遍而不是导出常量：这两个口是「只取这些列」的契约本身，
// 若 store 那边改了列清单，这里的断言应当跟着被审视一次。
const INJECT_POOL_SQL = `SELECT id, type, source, importance, quality_score, last_accessed_at,
        created_at, updated_at, agent_scope, workspace_scope,
        archived, forgotten
   FROM memories
  WHERE archived = 0 AND forgotten = 0`;
const BM25_CORPUS_SQL = `SELECT id, title, content, updated_at FROM memories
   WHERE archived = 0 AND forgotten = 0
   ORDER BY updated_at DESC`;

const planOf = (store, sql) =>
  store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(" | ");

test("#825: 注入池查询走覆盖索引，不做全表扫描", () => {
  const store = createStore(":memory:");
  const plan = planOf(store, INJECT_POOL_SQL);
  assert.doesNotMatch(plan, /SCAN memories/,
    "注入池查询退化成全表扫描了：每轮注入都要为 12 个标量列读掉整列 embedding" +
    "（本机 97.3 MB）。应走 idx_memories_inject_pool");
  // COVERING 是关键字：没有它说明索引没有覆盖 SELECT 列表，SQLite 仍要回表读整行。
  // 最常见的成因是把索引末尾的 `id` 当成冗余删掉——那会让耗时从 4.4ms 退回 70.7ms。
  assert.match(plan, /COVERING INDEX/,
    "索引不再是 COVERING INDEX：SQLite 仍需回表读整行（含 embedding）。" +
    "检查 idx_memories_inject_pool 末尾的 `id` 列是否还在");
  store.close();
});

test("#825: BM25 语料查询走覆盖索引，且排序不建临时 B 树", () => {
  const store = createStore(":memory:");
  const plan = planOf(store, BM25_CORPUS_SQL);
  assert.doesNotMatch(plan, /SCAN memories/,
    "BM25 语料查询退化成全表扫描了：它每轮注入也跑一次");
  assert.match(plan, /COVERING INDEX/,
    "BM25 语料索引不再是 COVERING INDEX：它要 content 列，回表就会把 embedding 一起读出来");
  // updated_at DESC 在索引里承担 ORDER BY，缺了它 SQLite 会建临时 B 树重排全量行。
  assert.doesNotMatch(plan, /TEMP B-TREE/,
    "排序回退成临时 B 树了：idx_memories_bm25_corpus 的 `updated_at DESC` 是给" +
    "listBm25Corpus 的 ORDER BY 用的，删掉它排序要重来一遍");
  store.close();
});

test("#825: 两条索引并存时 ANALYZE 已执行，优化器不会挑错索引", () => {
  const store = createStore(":memory:");
  // sqlite_stat1 有行 = ANALYZE 跑过。没有统计时优化器凭内置启发式挑索引，
  // 实测会挑中 bm25_corpus 来跑注入池查询，把 70.7ms 变成 603.7ms（比不加还慢）。
  const stat = store.db.prepare(
    "SELECT count(*) AS c FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'"
  ).get();
  assert.equal(stat.c, 1, "schema 初始化应执行 ANALYZE，否则 sqlite_stat1 不存在");
  const rows = store.db.prepare("SELECT count(*) AS c FROM sqlite_stat1").get();
  assert.ok(rows.c > 0,
    "sqlite_stat1 为空：ANALYZE 没有真正产出统计。两条索引并存时缺统计会让" +
    "优化器挑错索引，注入池查询会比不加索引还慢一个数量级");
  store.close();
});

// #505 的回归防线。这条不是本 issue 引入的缺陷，而是**本 issue 差点造成的**：
// idx_memories_inject_pool 第一版的列序是 (archived, forgotten, type, ...)，于是
// 它替 #505 那条定向候选查询做了 seek，把该查询从 (type, TRIM(title)) 表达式索引的
// seek 换成「按类型扫全量再逐行 TRIM」——而那是每存一条记忆都要付一次的写路径。
// 修法是把 type 后置到索引末尾：仍覆盖该列，但不再参与 seek。
//
// 这条用例故意放在本文件而不是只留在 #505 自己那里：改索引列序的人会先跑这个文件。
test("#825: 注入池索引不得抢走 #505 定向候选的表达式索引", () => {
  const store = createStore(":memory:");
  const plan = planOf(store,
    "SELECT id FROM memories WHERE type = ? AND TRIM(title) = ? AND forgotten = 0 AND archived = 0");
  assert.match(plan, /idx_memories_type_trimmed_title/,
    "#505 的定向候选查询被别的索引抢走了，实得：" + plan + "。" +
    "最常见成因是把 type 放进 idx_memories_inject_pool 的 seek 前缀——" +
    "它必须留在索引末尾");
  store.close();
});

// 本 issue 最重要的一条回归防线。加索引本身没问题，问题在于 searchVector 的排序原先
// 只有 `b.score - a.score`：同分时谁先谁后完全由 SQLite 的扫描顺序决定，而扫描顺序
// 是索引的实现细节。加了 idx_memories_inject_pool 之后，benchmark 的 legacy 档（关
// BM25、纯向量）召回从 1.0 掉到 0.714——同一份数据、同样的分数，只是行序变了。
//
// 修法不是躲开索引，而是让排序不再依赖扫描顺序：用 rowid 做末位平局键。用 rowid 而
// 不是 id 是为复现旧行为——无索引全表扫描本来就是 rowid 升序，Array.sort 稳定，所以
// 旧实现同分时等价于 rowid 升序。id 是随机 UUID，拿它排等于凭空换赢家。
test("#825: 向量检索的同分结果按 rowid 稳定排序，不随索引存在与否改变", () => {
  const store = createStore(":memory:");
  // 分数必须完全相同（用同一个向量），才能测到平局路径
  const v = [1, 0, 0, 0];
  const ids = ["s1", "s2", "s3", "s4", "s5"];
  for (const id of ids) {
    store.save({ id, type: "decision", title: "t" + id, content: "c" + id, importance: 3 });
    store.setEmbedding(id, v);
  }
  const withIndexes = store.searchVector(v, { limit: 5, threshold: 0 }).map((m) => m.id);
  // 删索引后再算：旧实现下这两次必须一致，否则「有没有索引」就成了语义的一部分
  store.db.exec("DROP INDEX IF EXISTS idx_memories_inject_pool");
  store.db.exec("DROP INDEX IF EXISTS idx_memories_bm25_corpus");
  const withoutIndexes = store.searchVector(v, { limit: 5, threshold: 0 }).map((m) => m.id);
  assert.deepEqual(withIndexes, withoutIndexes,
    "向量检索的同分顺序随索引变；searchVector 的排序缺 rowid 平局键时就是这个症状");
  // 并且要等于插入顺序（rowid 升序），因为那是补平局键之前的历史行为
  assert.deepEqual(withIndexes, ids);
  store.close();
});
