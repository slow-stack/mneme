// #532 选择性遗忘 × 事实更正的结构性回归锁。
//
// 现象（议题主楼）：更正两个事实 → 只忘一个 → 保留的那个答回更正前的旧值。
// 根因是三段契约的接缝（docs/FORGET.md §1）：更正由蒸馏落成新行（三元组去重不
// 命中、dream 冲突裁决阈值门控未运行）→ 旧行与新行之间没有持久失效关系 →
// memory_forget 按行抑制，合流在同一行里的其他事实连带退出可见面，旧值行成了
// 唯一幸存载体。
//
// 本文件锁两件事：
//   ① 存储层合成轨迹（零 LLM）：更正落成新行后，**显式取代**把旧行移出注入面
//     ——旧行仍在库里、仍可显式搜索，但不再与更正竞争召回。这一段曾经锁的是
//     「旧行原样幸存」（现象复现），#532 机制落地后按注释约定的条件翻转。
//   ② memory_forget 的工具描述必须带行粒度警示：模型无从得知「请求的语义粒度
//     （一个事实）」与「工具的能力粒度（一行）」之间的落差，除非描述告诉它。
import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createTools } from "../src/tools.js";
import { testConfig } from "./helpers/test-config.js";

test("#532 合成轨迹：更正落新行、显式取代后旧行退出注入面但仍可搜索", async () => {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  try {
    // ① 原始陈述（对话 A 的蒸馏产物：颜色 + 时间合流一行）
    const r1 = service.saveWithDedupe({
      type: "preference", title: "纸模工具的收纳与整理",
      content: "纸模工具放在雾蓝色收纳盒，每周三晚上八点整理一次", importance: 3
    });
    // ② 更正（对话 B：蒸馏器另起标题 → (type,title,scope) 三元组不命中 → 新行）
    const r2 = service.saveWithDedupe({
      type: "preference", title: "收纳盒颜色与整理时间的更正",
      content: "收纳盒换成浅橙色，整理时间改为每周六上午九点", importance: 3
    });
    assert.notEqual(r1.memory.id, r2.memory.id, "标题不同 → 去重不命中，更正落成新行");
    // ③ 未显式指认前，两行并存、彼此没有失效关系——写入侧不做任何相似度推断，
    //    这一条锁的是「不自动建链」，防止有人为了让现象消失而偷偷加启发式。
    const activeCount = () => store.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE forgotten = 0 AND archived = 0").get().n;
    assert.equal(activeCount(), 2, "写入侧不自动建链（相似度没有区分力，见 service.js 注释）");
    assert.equal(store.getById(r1.memory.id).superseded_by, undefined, "没有指认就没有链");
    // ④ 显式取代：调用方点名「这条取代哪一条」。这是 #532 的修复路径。
    service.update(r2.memory.id, {
      content: "收纳盒换成浅橙色，整理时间改为每周六上午九点",
      supersedes: r1.memory.id
    });
    // ⑤ 翻转后的断言：旧行被记上失效关系，且真的不在注入候选里——
    //    原先这里锁的是「旧值仍在召回面」，那是 bug 本身，不是契约。
    assert.equal(store.getById(r1.memory.id).superseded_by, r2.memory.id, "旧行记上了失效关系");
    assert.ok(store.supersededIds().includes(r1.memory.id), "旧行进 suppressed 集合");
    const injected = service.injectCandidates({ query: "", maxItems: 20 });
    assert.ok(!injected.some((m) => m.id === r1.memory.id), "旧的雾蓝色 / 周三 20:00 不许进注入面");
    // 不是沉默失效：旧行没被删除，显式搜索仍读得到（降权 0.5 而非摘除）。
    assert.equal(store.getById(r1.memory.id).forgotten, false, "旧行没被遗忘，只是退出竞争");
    const found = await service.searchMemories("纸模工具 雾蓝色", { mode: "auto", topK: 10, useRerank: false, recordRecall: false });
    assert.ok(found.some((r) => r.id === r1.memory.id), "被取代的旧行仍可显式搜索到（可核查、可恢复）");
    // 被抑制的行可恢复（接口契约：行粒度遗忘不是删除）
    service.setForget(r2.memory.id, true);
    assert.equal(store.getById(r1.memory.id).forgotten, false, "遗忘继任者不牵连前序的行状态");
  } finally {
    store.close();
  }
});

test("memory_forget 的工具描述必须带行粒度警示（#532 对话 5 的模型误用直接对策）", () => {
  const registered = [];
  const ctx = { tools: { register(def) { registered.push(def); return () => {}; } } };
  createTools(ctx, { getById: () => undefined }, {}, undefined);
  const forget = registered.find((d) => d.name === "memory_forget");
  assert.ok(forget, "memory_forget 必须注册");
  // 锁「语义」不锁逐字：描述必须让模型知道抑制按行、合流事实连带退出、
  // 请求只针对一个事实时先看行内容或拆分。防的回归是有人把描述改回
  // 「只说单条抑制」，模型在「忘掉 X」请求下重新对合流行整条下手。
  const desc = String(forget.description || "");
  assert.match(desc, /per ROW/i, "描述必须写明抑制粒度是行");
  assert.match(desc, /memory_update|inspect|say in your reply/i, "描述必须给出合流行下的替代动作");
});
