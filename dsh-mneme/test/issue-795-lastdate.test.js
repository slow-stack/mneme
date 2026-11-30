// #795 复审（CodeRabbit）：两条 ——
//
// ① 没写出日记时不能推进 lastDate。
//    原来 `if (!collected.items.length)` 块里无条件写 `lastDate: today`，于是自动轮
//    当天再也不会重试——第 284 行的 `if (!manual && !roll.roll) return skip("already-written")`
//    会把它挡在门外。手动轮不受影响（manual 绕过那个闸门），所以这个 bug 只在自动轮
//    上现形，症状是「今天没日记」而不是报错。
//
// ② `skip()` 的 extra 必须进返回值。
//    原来只写进 audit 账本，返回值里没有。于是 `no-inbox-dir` 明明算出了推导目录，
//    面板只拿到 `{reason}`——用户既不知道是哪个目录、也不知道该去哪儿建。

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDiaryComposer } from "../src/diary/compose.js";

function fresh(name) {
  const dir = join(mkdtempSync(join(tmpdir(), "mneme-795b-")), name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 读 diaries/state.json。
 *
 * 桶目录名是 `projectKey(projectRoot)` 的产物（带 hash 后缀），反推不回路径，
 * 所以这里扫 diaries/ 下唯一的那个目录再读它旁边的 state.json——不能手拼
 * `proj-xxx`，那样文件根本不存在，断言会永远通过（我第一次就踩了这个坑）。
 */
function readBucketState(memoryDir) {
  const diaries = join(memoryDir, "diaries");
  if (!existsSync(diaries)) return { dirs: [], state: {} };
  const dirs = readdirSync(diaries, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  const p = join(diaries, "state.json");
  let state = {};
  if (existsSync(p)) {
    try { state = JSON.parse(readFileSync(p, "utf8")); } catch { state = {}; }
  }
  return { dirs, state };
}

/** 一行合格的 QQ inbox 记录（kind=message + decision.stage=dispatch/ok + 当天 ts）。 */
function inboxLine(text, ts) {
  return JSON.stringify({
    kind: "message",
    ts,
    frame: {
      message: [{ type: "text", data: { text } }],
      decision: { stage: "dispatch", ok: true }
    }
  });
}

function fakeCtx() {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: "test-provider", model: "test-model" }) },
    llm: {
      async *stream() {
        yield { type: "text-delta", text: "今天聊了很久，她说想早点睡，还说明天要早起背书。".repeat(6) };
      }
    }
  };
}

test("#795 复审：inbox 不可读且没有会话素材时，不推进 lastDate，且把目录交回调用方", async () => {
  const memoryDir = fresh("compose-inbox-problem");
  const missing = join(memoryDir, "no-such-inbox");
  // **必须预建 diaries/**：stateRoot 是 `join(root, "..")` 也就是 diaries/，
  // 而桶目录要到写正文时才 mkdir。第一次跑时 diaries/ 不存在 ⇒ writeState 的
  // writeFileSync 抛 ENOENT 被静默吞掉 ⇒ 无论修没修，state.json 都不存在，
  // 断言永远通过。真实用户机器上 diaries/ 早就有了（哪怕只有一个旧项目桶），
  // 预建它才是那台机器的形状。
  mkdirSync(join(memoryDir, "diaries"), { recursive: true });
  const composer = createDiaryComposer({
    ctx: fakeCtx(),
    config: { diaryEnabled: true, language: "zh", diaryInboxDir: missing },
    memoryDir,
    settings: null,
    now: () => new Date(2026, 10, 7, 10)
  });

  // 自动轮（rollover）+ 没有 session ⇒ 素材只能是 inbox，而 inbox 不存在。
  const result = await composer.compose({ trigger: "rollover", projectRoot: "D:\\proj-inbox-problem" });
  assert.equal(result.status, "skipped", "没写出日记就是 skip");
  assert.equal(result.reason, "no-inbox-dir", "原因要如实说是 inbox 那条");

  // ② extra 必须进返回值 —— 否则面板拿不到目录，用户不知道去哪儿修。
  assert.equal(result.inboxDir, missing, `推导出的目录要交回调用方，实际 ${JSON.stringify(result)}`);
  assert.equal(result.hasSession, false, "也要说明会话那条路同样没走通");

  // ① 核心断言：state 里不能出现「今天写过了」。
  //    桶目录名带 hash，所以从 diaries/ 反查，不手拼。
  const { state } = readBucketState(memoryDir);
  const entry = state[Object.keys(state)[0]] || {};
  assert.notEqual(entry.lastDate, "2026-11-07",
    `没写成就不许把 lastDate 推到今天——否则自动轮当天再也不重试。state=${JSON.stringify(state)}`);
});

test("#795 复审：inbox 修好后自动轮当天仍能补写（回归上面的 lastDate）", async () => {
  const memoryDir = fresh("compose-inbox-recover");
  const inboxDir = join(memoryDir, "inbox-recover");
  mkdirSync(inboxDir, { recursive: true });
  const projectRoot = "D:\\proj-inbox-recover";

  // 第一次：inbox 指向不存在的目录 ⇒ skip，且不推进 lastDate。
  const broken = createDiaryComposer({
    ctx: fakeCtx(),
    config: { diaryEnabled: true, language: "zh", diaryInboxDir: join(memoryDir, "still-missing") },
    memoryDir,
    settings: null,
    now: () => new Date(2026, 10, 7, 10)
  });
  const first = await broken.compose({ trigger: "rollover", projectRoot });
  assert.equal(first.status, "skipped");

  // 第二次：inbox 有了当天素材 ⇒ 自动轮必须还能写，而不是被 already-written 挡住。
  const ts = new Date(2026, 10, 7, 14).getTime();
  writeFileSync(
    join(inboxDir, "qq-inbox.jsonl"),
    [inboxLine("上午聊了复习计划和明天的安排", ts), inboxLine("晚上想早点睡", ts + 1000)].join("\n") + "\n",
    "utf8"
  );
  const fixed = createDiaryComposer({
    ctx: fakeCtx(),
    config: { diaryEnabled: true, language: "zh", diaryInboxDir: inboxDir },
    memoryDir,
    settings: null,
    now: () => new Date(2026, 10, 7, 15)
  });
  const second = await fixed.compose({ trigger: "rollover", projectRoot });

  assert.notEqual(second.reason, "already-written",
    `inbox 恢复后当天必须还能补写，实际 reason=${second.reason}`);
  assert.equal(second.status, "written", `第二次应当真的写出正文，实际 ${JSON.stringify(second)}`);
});
