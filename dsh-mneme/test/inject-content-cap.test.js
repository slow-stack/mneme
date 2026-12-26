// Issue #164① 注入截断修复测试。
// 覆盖：截断带尾部提示（上限/原长/memory_get id 指引，不再静默）/ 短正文无
// 提示 / 上限可配（injectContentMaxChars）/ 块预算随上限放大（调大上限不被
// 1500 旧闸卡死）/ _full_content 压缩注入路径不加提示 / 默认 300 与既有行为
// 对齐（ellipsis 仍在、全文不整段进入）。
import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createInjector } from "../src/inject.js";
import { createSettings } from "../src/settings.js";
import { testConfig } from "./helpers/test-config.js";

function setup(over = {}) {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const settings = createSettings(store.db);
  const contexts = [];
  const ctx = {
    systemPrompt: {
      context(def) {
        contexts.push(def);
        return () => {};
      }
    }
  };
  const config = { maxInjectedItems: 3, importanceThreshold: 3, ...over };
  const injector = createInjector(ctx, service, settings, config);
  return { store, service, contexts, injector };
}

test("truncated entry carries a non-silent tail hint with limit/length/memory_get", () => {
  const { contexts, service } = setup();
  const long = "超长正文内容。".repeat(200); // ~1400 chars
  const mem = service.saveWithDedupe({ type: "preference", title: "长记忆", content: long, importance: 5 }).memory;
  const text = contexts[0].text({});
  assert.ok(text.includes("…"), "ellipsis present");
  assert.ok(text.includes(`memory_get "${mem.id}"`), "hint carries memory_get id");
  assert.ok(text.includes("上限 300"), "hint carries the limit");
  assert.ok(text.includes(`原 ${long.length} 字符`), "hint carries original length");
});

test("short content gets no hint", () => {
  const { contexts, service } = setup();
  service.saveWithDedupe({ type: "preference", title: "短记忆", content: "中文交流", importance: 5 });
  const text = contexts[0].text({});
  assert.ok(!text.includes("已截断"), "no truncation hint on short content");
});

test("injectContentMaxChars raises the cap and the hint reports the new limit", () => {
  const { contexts, service } = setup({ injectContentMaxChars: 800 });
  const long = "字".repeat(1000);
  service.saveWithDedupe({ type: "preference", title: "长记忆", content: long, importance: 5 });
  const text = contexts[0].text({});
  assert.ok(text.includes("字".repeat(800)), "content injected up to the new cap");
  assert.ok(!text.includes("字".repeat(801)), "content beyond the new cap is cut");
  assert.ok(text.includes("上限 800"), "hint reports the configured limit");
});

test("block budget scales with the cap (raised cap is not defeated by the 1500 gate)", () => {
  const { contexts, service } = setup({ injectContentMaxChars: 1000, maxInjectedItems: 2 });
  const body = "块".repeat(900);
  service.saveWithDedupe({ type: "preference", title: "甲", content: body, importance: 5 });
  service.saveWithDedupe({ type: "preference", title: "乙", content: body, importance: 5 });
  const text = contexts[0].text({});
  assert.ok(text.includes("甲"), "first entry full");
  assert.ok(text.includes("块".repeat(900)), "first entry body not collapsed by stale block gate");
  assert.ok(text.includes("乙"), "second entry still rendered");
});

test("_full_content (sleep-compressed) path obeys the cap and says so (#266 评审)", () => {
  const { store, contexts, service } = setup();
  const mem = service.saveWithDedupe({ type: "preference", title: "压缩记忆", content: "占位", importance: 5 }).memory;
  // 模拟 sleep 降级：content=压缩摘要（400 字符 > 默认 300 上限），原文入库 _full_content
  const summary = "压缩摘要。".repeat(80);
  store.db.prepare("UPDATE memories SET content=?, _full_content=? WHERE id=?")
    .run(summary, "原始长文".repeat(100), mem.id);
  const text = contexts[0].text({});
  // 「降级过」不等于「天然够短」：原先这条早返回的唯一效果就是绕过上限，现在统一截断。
  assert.ok(!text.includes(summary), "oversized summary is not injected whole");
  assert.ok(text.includes("压缩摘要。".repeat(60)), "the part inside the cap is still there (300 chars)");
  assert.ok(text.includes("已截断"), "the cut is reported, never silent");
});

test("default cap stays 300 (ellipsis regression of Bug6)", () => {
  const { contexts, service } = setup();
  const long = "x".repeat(2000);
  service.saveWithDedupe({ type: "preference", title: "长记忆", content: long, importance: 5 });
  const text = contexts[0].text({});
  assert.ok(text.includes("x".repeat(300)));
  assert.ok(!text.includes("x".repeat(301)));
});

// #532 方向 2：同标题合并把更正追加在尾部，只留开头的截断会让注入面上只剩旧值。
// 这一组锁「尾段（最新值）必须活过截断」，而不是锁某个具体字数。
test("#532 同标题合并的长行：截断后最新值（尾段）仍在注入面", () => {
  const { contexts, service } = setup();
  // 旧值够长，保证 300 的预算按「只留开头」时一定切不到尾段。
  // 逐句不同而不是重复同一句：写入侧会把重复段落压掉，重复串撑不出长度。
  const oldValue = "纸模工具平时放在工作台左侧的雾蓝色三层收纳盒里。"
    + "上层放刀片和切割垫，中层放胶水和镊子，底层放还没拆封的备用刀头。"
    + "每周三晚上八点会把三层全部倒出来清点一遍，缺什么就记在台历上。"
    + "那款收纳盒是搬家前在城东那家文具店买的，当时挑了最耐脏的颜色。"
    + "用了两年多，边角已经磨出白痕，不过卡扣还很紧，抽屉也不会自己滑出来。"
    + "盒盖上贴着一张手写标签，写着每个格子该放什么，字迹已经有点褪色。"
    + "备用的刀头按型号分装在四个小自封袋里，袋口用马克笔标了角度和编号。"
    + "切割垫卷起来立在收纳盒旁边的书架上，避免长期压着变形翘边。"
    + "胶水都倒立插在中间层的隔板孔里，这样不容易干，也不会漏到底层去。"
    + "整套东西加起来占了工作台左侧大约三分之一的台面，右边留给电脑和外接屏。";
  const newValue = "收纳盒换成浅橙色，整理时间改为每周六上午九点。";
  const mem = service.saveWithDedupe({ type: "preference", title: "纸模收纳", content: oldValue, importance: 5 }).memory;
  // 走真实合并路径：同标题再存一次 → appendContent 把新值追加到尾部
  service.saveWithDedupe({ type: "preference", title: "纸模收纳", content: newValue, importance: 5 });
  const merged = service.getById(mem.id);
  assert.ok(merged.content.includes(newValue), "前提：合并后新值在尾部");
  assert.ok(merged.content.length > 300, "前提：合并后超过注入上限");

  const text = contexts[0].text({});
  assert.ok(text.includes("浅橙色"), "最新值（浅橙色）必须活过截断——否则模型答回雾蓝色");
  assert.ok(text.includes("每周六上午九点"), "时间更正同样必须可见");
  assert.ok(!text.includes("雾蓝色三层收纳盒里，上层放刀片和切割垫，中层放胶水和镊子，底层放备用刀头"),
    "旧值被折进省略号，不能整段占满预算");
  assert.ok(text.includes("已截断"), "截断仍然如实上报，不是静默截断");
});

test("#532 头尾保留不越界：无分隔符的长正文退化回原行为（只留开头）", () => {
  const { contexts, service } = setup();
  const long = "甲".repeat(1000) + "乙";
  service.saveWithDedupe({ type: "preference", title: "无分隔符长文", content: long, importance: 5 });
  const text = contexts[0].text({});
  assert.ok(text.includes("甲".repeat(300)), "无分隔符时行为与从前逐字节一致");
  assert.ok(!text.includes("乙"), "尾部不会被无端捞进来");
});

test("#532 尾段自己就超预算：整段让给最新值，不拼残头", () => {
  const { contexts, service } = setup();
  const oldValue = "旧值。".repeat(100);
  const newValue = "新值足够长。".repeat(80); // 480 字符 > 300
  const mem = service.saveWithDedupe({ type: "preference", title: "超长更正", content: oldValue, importance: 5 }).memory;
  service.saveWithDedupe({ type: "preference", title: "超长更正", content: newValue, importance: 5 });
  const merged = service.getById(mem.id);
  const tailOnly = merged.content.slice(merged.content.lastIndexOf("\n\n---\n") + 5).replace(/^\s+/, "");
  const text = contexts[0].text({});
  assert.ok(text.includes(tailOnly.slice(0, 200)), "最新值占满预算（不浪费在残头上）");
  assert.ok(!text.includes("旧值。".repeat(30)), "旧值不再占预算");
});
