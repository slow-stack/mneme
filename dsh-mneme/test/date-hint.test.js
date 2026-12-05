// 模型可见时间线索：注入行与三个工具回执都要带「这条有多旧」，且时钟可注入（否则
// 断言会随日历腐烂）。
//
// 为什么单独开一份：这三处（inject.js / tools.js / lang.js）在仓库里从来没有测试
// 断言过渲染串（ops_grep 在 252 个测试文件里对 `updated: ` 零命中），所以改动它们
// 时测试不会红——反过来说，新加的行为也没人钉住。本文件专门钉这个面。
//
// #801 起这里给的是**相对时间**（`3 小时前`）而不是 `YYYY-MM-DD`：日期串从 UTC ISO
// 串切前十位得来，而读它的模型活在宿主本地时区里，UTC+8 的凌晨会把十几分钟前的事
// 标成前一天。断言因此不能再拿 `created_at.slice(0, 10)` 当期望值——那正是被测逻辑
// 本身，同源断言只会证明代码等于自己。
import test from "node:test";
import assert from "node:assert/strict";
import { parseTime, formatAgo, formatTimeAgo, formatMemoryAge } from "../src/date-hint.js";
import { STR } from "../src/lang.js";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createTools } from "../src/tools.js";
import { createInjector } from "../src/inject.js";
import { createSettings } from "../src/settings.js";
import { testConfig } from "./helpers/test-config.js";

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

test("parseTime：字符串与 Date 收下，其余一律 null（0 是 1970，不能拿它当「坏值」）", () => {
  assert.equal(parseTime("2026-11-11T10:29:45.703Z"), Date.UTC(2026, 10, 11, 10, 29, 45, 703));
  // 带偏移的串按它自己的偏移解析，不是切前 10 位。
  assert.equal(parseTime("2026-10-05T09:30:00+08:00"), Date.UTC(2026, 9, 5, 1, 30, 0));
  assert.equal(parseTime(new Date(Date.UTC(2026, 10, 11))), Date.UTC(2026, 10, 11));
  for (const bad of ["", "   ", null, undefined, "昨天", "not-a-date", 20261111, {}, []]) {
    assert.equal(parseTime(bad), null, `坏值应当返回 null：${String(bad)}`);
  }
  assert.equal(parseTime(new Date("nope")), null);
  // Date 自己会补日：「2026-11」→ 11-01。这条不是我们要支持的输入，但别把
  // 它当坏值断言——真坏值是上面那批解析失败的。
  assert.equal(parseTime("2026-11"), Date.UTC(2026, 10, 1));
});

test("formatAgo：粒度随跨度变粗，负数落进「刚刚」（不报「-2 小时前」）", () => {
  assert.equal(formatAgo(0), "刚刚");
  assert.equal(formatAgo(59 * 1000), "刚刚");
  assert.equal(formatAgo(1 * MIN), "1 分钟前");
  assert.equal(formatAgo(59 * MIN), "59 分钟前");
  assert.equal(formatAgo(1 * HOUR), "1 小时前");
  assert.equal(formatAgo(23 * HOUR), "23 小时前");
  assert.equal(formatAgo(1 * DAY), "1 天前");
  assert.equal(formatAgo(29 * DAY), "29 天前");
  assert.equal(formatAgo(30 * DAY), "1 个月前");
  assert.equal(formatAgo(300 * DAY), "10 个月前");
  assert.equal(formatAgo(365 * DAY), "1 年前");
  // 364 天按 30 天/月算是 12 个月，越过「不到一年」的边界 → 落到年分支。
  assert.equal(formatAgo(364 * DAY), "1 年前");
  assert.equal(formatAgo(3 * 365 * DAY), "3 年前");
  // 未来时间（时钟回拨、occurred_at 写成明天）不能让整行消失，按 0 走。
  assert.equal(formatAgo(-5 * HOUR), "刚刚");
  assert.equal(formatAgo(Number.NaN), "");
  assert.equal(formatAgo(Number.POSITIVE_INFINITY), "");
});

test("formatAgo：英文一套，不混中文", () => {
  assert.equal(formatAgo(0, "en"), "just now");
  assert.equal(formatAgo(5 * MIN, "en"), "5 min ago");
  assert.equal(formatAgo(5 * HOUR, "en"), "5 h ago");
  assert.equal(formatAgo(5 * DAY, "en"), "5 d ago");
  assert.equal(formatAgo(60 * DAY, "en"), "2 mo ago");
  assert.equal(formatAgo(400 * DAY, "en"), "1 y ago");
});

test("formatTimeAgo：坏值返回空串而不是占位符", () => {
  const now = Date.UTC(2026, 11, 5, 12, 0, 0);
  assert.equal(formatTimeAgo("2026-12-05T09:00:00Z", now), "3 小时前");
  assert.equal(formatTimeAgo("", now), "");
  assert.equal(formatTimeAgo(null, now), "");
  assert.equal(formatTimeAgo("nope", now), "");
});

test("formatMemoryAge：occurred_at 优先，缺省回落 created_at", () => {
  const now = Date.UTC(2026, 11, 5, 12, 0, 0);
  assert.equal(
    formatMemoryAge({ occurred_at: "2026-10-05T09:30:00+08:00", created_at: "2026-12-05T11:00:00Z" }, now),
    "2 个月前",
  );
  assert.equal(formatMemoryAge({ created_at: "2026-12-03T12:00:00Z" }, now), "2 天前");
  // occurred_at 形状不对时不能让整条丢掉年龄——回落 created_at。
  assert.equal(formatMemoryAge({ occurred_at: "not-a-date", created_at: "2026-12-03T12:00:00Z" }, now), "2 天前");
  assert.equal(formatMemoryAge({ occurred_at: null, created_at: "2026-12-03T12:00:00Z" }, now), "2 天前");
  assert.equal(formatMemoryAge({}, now), "");
  assert.equal(formatMemoryAge(null, now), "");
});

// 日期位是「可选参数」：不传时渲染必须与加日期前逐字节相同。老调用方（含
// test/graph-inject-budget.test.js 的三参调用）因此不受影响。
test("两个行模板：不传日期时输出与加日期前逐字节一致", () => {
  assert.equal(STR.entryLine.zh("preference", "", "标题", "正文"), "- [preference] 标题：正文");
  assert.equal(STR.entryLine.en("preference", "[verified] ", "Title", "body"), "- [preference] [verified] Title: body");
  assert.equal(STR.graphHintLine.zh("entity", "某某", "内容"), "- [线索/entity] 某某：内容");
  assert.equal(STR.graphHintLine.en("technology", "Foo", "bar"), "- [hint/technology] Foo: bar");
});

test("两个行模板：日期位落在类型括号之后、标题之前（放什么由调用方决定）", () => {
  // 模板对第 5/4 参只做「有就插一个空格」，内容格式换了它不用跟着改。
  assert.equal(STR.entryLine.zh("preference", "", "标题", "正文", "3 小时前"), "- [preference] 3 小时前 标题：正文");
  assert.equal(STR.entryLine.en("decision", "", "Title", "body", "3 h ago"), "- [decision] 3 h ago Title: body");
  // 前缀 `- [type] ` 不能被日期位抢走：线索行的引导语/前缀断言依赖它。
  assert.ok(STR.graphHintLine.zh("entity", "某某", "内容", "3 小时前").startsWith("- [线索/entity] "));
  assert.equal(STR.graphHintLine.zh("entity", "某某", "内容", "3 小时前"), "- [线索/entity] 3 小时前 某某：内容");
});

function setupTools() {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const registered = [];
  const ctx = { tools: { register(def) { registered.push(def); return () => {}; } } };
  createTools(ctx, service, {}, null);
  const byName = (n) => registered.find((t) => t.name === n);
  return { store, service, byName };
}

// 工具回执里的时间是相对时间。断言「不含 `created: 20`」这一条是关键：日期串恰好
// 以 20 开头（2026-…），出现它就说明还在切 UTC。
const FRESH_CREATED = /created: (刚刚|\d+ 分钟前)/;

test("memory_search / memory_list / memory_get 三个回执都带 created 与 updated，且是相对时间", async () => {
  const { store, service, byName } = setupTools();
  try {
    const saved = service.saveWithDedupe({ type: "preference", title: "时间线索", content: "条目正文" }).memory;

    const search = byName("memory_search");
    const searchText = search.output.render({}, await search.execute({ query: "条目正文" }))[0].text;
    assert.match(searchText, FRESH_CREATED, "search 回执要带 created（原只有 updated）");
    assert.match(searchText, /updated: (刚刚|\d+ 分钟前)/, "search 回执的 updated 不能丢");
    assert.doesNotMatch(searchText, /created: 20\d\d-/, "不能又退回 UTC 日期串");

    const list = byName("memory_list");
    const listText = list.output.render({}, await list.execute({}))[0].text;
    assert.match(listText, FRESH_CREATED, "list 回执要带 created");

    // memory_get 改动前连 updated 都不给——模型取全文时彻底丢时间。
    const get = byName("memory_get");
    const getText = get.output.render({}, await get.execute({ id: saved.id }))[0].text;
    assert.match(getText, FRESH_CREATED, "get 回执要带 created");
    assert.match(getText, /updated: (刚刚|\d+ 分钟前)/, "get 回执要带 updated（改动前缺）");
    assert.doesNotMatch(getText, /created: 20\d\d-/, "不能又退回 UTC 日期串");
  } finally {
    store.close();
  }
});

test("工具回执的语言跟着 config.language 走，不硬编码中文", async () => {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const registered = [];
  const ctx = { tools: { register(def) { registered.push(def); return () => {}; } } };
  createTools(ctx, service, { language: "en" }, null);
  try {
    service.saveWithDedupe({ type: "preference", title: "age", content: "english body" });
    const get = registered.find((t) => t.name === "memory_get");
    const list = registered.find((t) => t.name === "memory_list");
    const listText = list.output.render({}, await list.execute({}))[0].text;
    assert.match(listText, /created: (just now|\d+ min ago)/, `英文档要出英文，实际：${listText}`);
    assert.doesNotMatch(listText, /刚刚|分钟前/);
    assert.ok(get, "memory_get 仍要注册");
  } finally {
    store.close();
  }
});

function setupInjector(extraConfig = {}, clock = null) {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const contexts = [];
  const ctx = { systemPrompt: { context(def) { contexts.push(def); } } };
  const settings = createSettings(store.db);
  const args = [ctx, service, settings, { maxInjectedItems: 3, importanceThreshold: 3, ...extraConfig }];
  // 第 9 参是时钟；不注入时退到真实时钟（本文件里那几条只验「有年龄」的场景）。
  if (clock) args.push(null, null, null, null, clock);
  createInjector(...args);
  return { store, service, contexts, render: () => contexts[0].text({}) };
}

// 注入行是消费方唯一无条件可见的文本：不给时间，模型只能拿 updated_at 猜年龄。
test("注入行给相对时间，occurred_at 优先于 created_at", () => {
  const occurred = "2026-10-05T09:30:00+08:00"; // = 2026-10-05T01:30:00Z
  const occurredMs = Date.UTC(2026, 9, 5, 1, 30, 0);
  const { store, service, render } = setupInjector({}, () => occurredMs + 3 * HOUR);
  try {
    service.saveWithDedupe({
      type: "decision", title: "带发生时间的决策", content: "正文", importance: 5, occurred_at: occurred,
    });
    const text = render();
    assert.ok(text.includes("- [decision] 3 小时前 带发生时间的决策"),
      `注入行要用 occurred_at 算年龄，实际：${text}`);
    // created_at 是真实「现在」，若被当成年龄来源会渲染成「刚刚」。
    assert.ok(!text.includes("decision] 刚刚"), "occurred_at 存在时不应再拿 created_at 顶替");
  } finally {
    store.close();
  }
});

test("注入行：无 occurred_at 时回落 created_at", () => {
  const nowMs = Date.UTC(2026, 11, 5, 12, 0, 0);
  const { store, service, render } = setupInjector({}, () => nowMs);
  try {
    const saved = service.saveWithDedupe({ type: "project", title: "无发生时间", content: "正文", importance: 5 }).memory;
    // created_at 由 store 落库时铸造，不接受调用方传值 —— 只能事后改。
    store.db.prepare("UPDATE memories SET created_at = ? WHERE id = ?").run("2026-12-03T12:00:00.000Z", saved.id);
    const text = render();
    assert.ok(text.includes("- [project] 2 天前 无发生时间"), `注入行要回落 created_at，实际：${text}`);
  } finally {
    store.close();
  }
});

// 这条是 #801 的正面证据：UTC+8 凌晨写入、UTC 日期是前一天，相对时间不再暴露那个
// 错误日期。用固定时钟钉死，不随运行日历漂移。
test("#801：UTC+8 凌晨写入的条目不再显示成前一天的日期", () => {
  // 本地 2026-12-05 01:21（+08:00）= UTC 2026-12-04T17:21Z。UTC 切片会得到 12-04。
  const createdAtMs = Date.UTC(2026, 11, 4, 17, 21, 15, 400);
  const nowMs = createdAtMs + 14 * MIN; // 本地 01:35:15.4，正好十四分钟后
  const { store, service, render } = setupInjector({}, () => nowMs);
  try {
    const saved = service.saveWithDedupe({ type: "history", title: "凌晨写的一条", content: "正文", importance: 5 }).memory;
    store.db.prepare("UPDATE memories SET created_at = ? WHERE id = ?").run(new Date(createdAtMs).toISOString(), saved.id);
    const text = render();
    assert.ok(text.includes("- [history] 14 分钟前 凌晨写的一条"), `实际：${text}`);
    assert.ok(!text.includes("2026-12-04"), "UTC 日期串不能再出现在注入行里（模型会照着说「昨天」）");
  } finally {
    store.close();
  }
});

// 时间前缀与注入行的相对年龄必须出自同一个时钟。各读各的 Date.now() 时，「当前
// 时间 09:00」与「3 小时前」可能来自两次不同采样，跨秒边界读起来前后颠倒；更要命
// 的是测试没法钉——真实时钟每次都不一样。用 2020 年的时间点，跑错时钟一眼就红。
test("时间前缀用的是注入进来的时钟，不是真实时钟", () => {
  const at = new Date(2020, 0, 2, 3, 4, 5).getTime(); // 本地时间轴上的固定点
  const { store, render } = setupInjector({ injectTimePrefix: true }, () => at);
  try {
    const text = render();
    const pad = (n) => String(n).padStart(2, "0");
    const d = new Date(at);
    const expected = `[当前时间: ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `;
    assert.ok(text.includes(expected), `时间前缀要跟着注入的时钟走，实际：${text}`);
    assert.ok(text.includes(`${pad(d.getHours())}:${pad(d.getMinutes())}]`), `时分同样来自注入的时钟，实际：${text}`);
  } finally {
    store.close();
  }
});

// 降级标题行（预算不足时只留标题）是另一段代码，漏改就会在同一块里出现「有时间」
// 与「没时间」两种行，模型会以为后者是特殊条目。
test("预算不足的降级标题行也带年龄", () => {
  const nowMs = Date.UTC(2026, 11, 5, 12, 0, 0);
  const { store, service, render } = setupInjector(
    { maxInjectedItems: 5, importanceThreshold: 3, injectContentMaxChars: 1400 },
    () => nowMs,
  );
  try {
    // 两条超长正文 → 高重要度那条先渲染并吃掉预算，低一档的只能退化成标题行。
    // 不能挑 pin 类型（constraint/preference）：pin 池不参与塌缩预算，永远不会降级
    // ——踩过一次，测试因此假绿。也不能让两条同重要度：平局按 updated_at DESC 排，
    // 后插入的那条会先渲染，到底谁降级就不确定了。配置键是 injectContentMaxChars
    // （inject.js:187），不是 maxContent。
    const long = "长".repeat(2000);
    const first = service.saveWithDedupe({ type: "project", title: "占满预算", content: long, importance: 5 }).memory;
    const second = service.saveWithDedupe({ type: "project", title: "被降级", content: long, importance: 3 }).memory;
    for (const m of [first, second]) {
      store.db.prepare("UPDATE memories SET created_at = ? WHERE id = ?").run("2026-12-03T12:00:00.000Z", m.id);
    }
    const text = render();
    assert.ok(text.includes("2 天前 占满预算"), `满行带年龄，实际：${text.slice(0, 400)}`);
    // 降级行必须逐字匹配「类型 + 年龄 + 标题 + 重要性」，且整行就到重要性结尾。
    const degraded = "- [project] 2 天前 被降级（重要性 3）";
    assert.ok(text.split("\n").includes(degraded),
      `降级标题行要带年龄且不带正文，实际块：\n${text.slice(0, 600)}`);
  } finally {
    store.close();
  }
});

// 两条同龄记忆必须显示同一个年龄：逐条各采一次时钟时，第一条「刚刚」、第二条已经
// 跳到「2 分钟前」，同一块文本内部就自相矛盾。这里用**递增**时钟把这件事挑明——
// 返回固定值的时钟抓不到它，因为每次采样都一样。
// 顺带钉住次数：整块只该采一次（render 一次、前缀复用），采多次就是逐条采的征兆。
test("#801：一整块只采一次时钟，两条同龄记忆不会一个「刚刚」一个「2 分钟前」", () => {
  const base = Date.UTC(2026, 11, 5, 4, 0, 0);
  let calls = 0;
  const clock = () => base + (calls++) * 2 * MIN;
  const { store, service, render } = setupInjector({ injectTimePrefix: true }, clock);
  try {
    const a = service.saveWithDedupe({ type: "project", title: "甲", content: "正文甲", importance: 4 }).memory;
    const b = service.saveWithDedupe({ type: "decision", title: "乙", content: "正文乙", importance: 4 }).memory;
    // 两条同一时刻落库（store.save 自己铸 created_at，造同龄只能事后改）。
    const same = "2026-12-05T04:00:00.000Z";
    store.db.prepare("UPDATE memories SET created_at = ? WHERE id IN (?, ?)").run(same, a.id, b.id);
    calls = 0;
    const text = render();
    assert.equal(calls, 1, "整块只该采一次时钟，实际采了 " + calls + " 次");
    assert.ok(text.includes("- [project] 刚刚 甲"), "第一条要显示「刚刚」，实际块：\n" + text);
    assert.ok(text.includes("- [decision] 刚刚 乙"), "第二条也要「刚刚」（逐条采样会跳到 2 分钟前），实际块：\n" + text);
  } finally {
    store.close();
  }
});

// 宿主热重载会在同一个 ctx.tools 上再调一次 createTools：名字撞了走跳过分支，
// 旧执行器继续活着。语言因此不能闭死在那一层闭包里，要存进 registration 现读。
test("工具回执的语言在热重载后跟着新 config 走，不会留在启动时那档", async () => {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config: testConfig({}) });
  const registered = [];
  const ctx = { tools: { register(def) { registered.push(def); return () => {}; } } };
  createTools(ctx, service, { language: "zh" }, null);
  try {
    service.saveWithDedupe({ type: "preference", title: "lang", content: "hot reload body" });
    const list = registered.find((t) => t.name === "memory_list");
    const before = list.output.render({}, await list.execute({}))[0].text;
    assert.match(before, /刚刚|分钟前/, "首轮应是中文，实际：" + before);
    // 第二次装配被「already registered」挡掉，registry 里仍是首轮那个执行器。
    const countBefore = registered.length;
    createTools(ctx, service, { language: "en" }, null);
    assert.equal(registered.length, countBefore, "同名工具应走跳过分支，不该重复注册");
    const after = list.output.render({}, await list.execute({}))[0].text;
    assert.match(after, /created: (just now|\d+ min ago)/, "热重载后旧执行器要改说英文，实际：" + after);
    assert.doesNotMatch(after, /刚刚|分钟前/);
  } finally {
    store.close();
  }
});
