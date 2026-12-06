// 锁住「合并 PR 时用关键字自动关 Issue」这条仓库习惯（2026-12-06 定）。
//
// 为什么需要一个测试，而不是只写在文档里：这条规则的失效方式是**静默**的。
// #801 的修复 PR #803 正文没写 Closes，于是 803 合并后 801 一直开着——CI 全绿、
// 评审全过、没有任何一个红灯提示「你漏了一句自动关」。追踪器此后谎报「这个 bug 还没修」，
// 而没人体感得到。文档只约束愿意读文档的人；测试约束所有人。
//
// 锁三件事：
// 1. `.github/pull_request_template.md` 存在且预置了 `Closes #`——模板是唯一一个
//    「每开一个 PR 就必然看到一次」的位置，规则放这里才有触达率。
// 2. 模板里三个关键字（Closes / Fixes / Resolves）都提到，避免有人以为只有一种写法。
// 3. CONTRIBUTING 的中英两段都写着这条规则，且英文段明确点出「散文写法不关 Issue」
//    ——这条最容易被写成「引用一下 issue」而失去约束力。
//
// 刻意**不**做 CI 硬闸门（PR 正文缺 Closes 就失败）：dependabot 的 bump PR (#802) 与
// release-prep 的发布 PR (#800) 本就没有对应 Issue，硬闸门会逼人为了过门去编一个 Issue，
// 那比漏关更糟。这里只保证「规则不会被悄悄删掉」。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.dirname(pkgRoot);
const templatePath = path.join(repoRoot, ".github", "pull_request_template.md");
const contributingPath = path.join(repoRoot, "CONTRIBUTING.md");

test("PR 模板存在，并预置 Closes # 行（合并即自动关 Issue）", () => {
  assert.equal(existsSync(templatePath), true,
    ".github/pull_request_template.md 必须存在：这是每个新 PR 都会看到的唯一位置，" +
      "规则写进 CONTRIBUTING 只覆盖愿意读文档的人");

  const template = readFileSync(templatePath, "utf8");
  // 用「行首 Closes #」而不是全文含 Closes：注释里也会出现这个词，
  // 全文匹配会让一个只留着注释、实际可填行被删掉的模板假绿。
  assert.match(template, /^Closes #/m,
    "模板必须有一行以 `Closes #` 开头的可填行。GitHub 只认正文里的关闭关键字，" +
      "放进 HTML 注释等于没写");
});

test("PR 模板不把关闭关键字说成只有三种写法", () => {
  const template = readFileSync(templatePath, "utf8");
  // GitHub 认 close/fix/resolve 的单数、过去式与三单形式，共十几种写法。
  // 模板若声称「只认 Closes / Fixes / Resolves」，会把 close #123 这类
  // 完全有效的写法说成无效——这不是风格问题，是事实错误。
  for (const root of ["close", "fix", "resolve"]) {
    assert.match(template.toLowerCase(), new RegExp(`${root}[ds]?`),
      `模板应提到 ${root} 系列的关闭关键字，否则贡献者会以为只有一种写法有效`);
  }
  assert.doesNotMatch(template, /只认|only recognizes/i,
    "不要把可用写法收窄成固定几种：GitHub 认 close/fix/resolve 的各种词形，" +
      "说「只认这几种」会让合法写法被当成错误");
});

test("CONTRIBUTING 中英两段都写明自动关规则", () => {
  const contributing = readFileSync(contributingPath, "utf8");

  // 英文段：One PR per Issue 那条。要求它同时含有关键字与「散文不关」的警告。
  const enEntry = /^\s*2\.\s*\*\*One PR per Issue[^\n]*\n?/m.exec(contributing);
  assert.ok(enEntry, "CONTRIBUTING 英文段应保留「One PR per Issue」这一条规则");

  const enWhole = contributing.slice(0, contributing.indexOf("# 贡献指南"));
  assert.match(enWhole, /Closes #N|`Closes #N`/,
    "英文段必须写出 `Closes #N` 的确切写法：只说「引用 Issue」不算规则");
  assert.match(enWhole, /does \*\*not\*\* close|does not close/,
    "英文段必须点出散文式引用不会关闭 Issue——这正是 #803 漏关 #801 的形态");

  // 中文段：对应的「一个 PR 对一个 Issue」。
  const zhWhole = contributing.slice(contributing.indexOf("# 贡献指南"));
  assert.match(zhWhole, /Closes #N|`Closes #N`/,
    "中文段必须写出 `Closes #N` 的确切写法，与英文段保持同一口径");
  assert.match(zhWhole, /不会\*\*关|不会关/,
    "中文段必须点出「修复 #N」这类散文不会关 Issue");
});

test("模板与 CONTRIBUTING 对「故意不关 Issue」的口径一致", () => {
  const template = readFileSync(templatePath, "utf8");
  const contributing = readFileSync(contributingPath, "utf8");

  // CONTRIBUTING 明确留了例外：确实想保留 Issue 开启，写明原因即可。
  // 模板若只说「硬要求，只有纯文档/纯 typo 才能留空」，作者要合规就得
  // 关掉一个本该保留的 Issue——比漏关更糟。两处口径必须一致。
  const contributionAllowsKeepingOpen = /故意保留|故意不关|故意留着不关|leave it open on purpose/i.test(contributing);
  assert.equal(contributionAllowsKeepingOpen, true,
    "CONTRIBUTING 应写明可以故意保留 Issue 开启（否则 PR 作者无从知道这个选项）");

  // 例外与理由必须分别断言。合成一条 /A|B|说明原因/ 的话，模板只要写着
  // 「留空时说明原因」就能过——那是 typo/纯文档的场景，跟「故意保留 Issue
  // 开启」是两回事，例外其实没写也会被判一致。
  assert.match(template, /故意保留 Issue 开启|故意保留|keep (the|an) Issue open on purpose/i,
    "模板必须明确写出「确实要故意保留 Issue 开启」这个例外本身：只说「留空时说明原因」" +
      "覆盖的是 typo/纯文档，作者看不出可以主动留着 Issue 不关");
  assert.match(template, /写明原因|说明原因|explain/i,
    "模板要求保留 Issue 开启时说明原因：没有理由的「不关」和漏关无法区分");
});

test("模板不把多个 Issue 引用挤在一行（与 One PR per Issue 一致）", () => {
  const template = readFileSync(templatePath, "utf8");
  const body = template.replace(/<!--[\s\S]*?-->/g, "");
  // 仓库规则是一个 PR 对一个 Issue；模板正文里出现「Closes #123, Closes #124」
  // 这种一行多关，会与 CONTRIBUTING 的 One PR per Issue 直接打架。
  const line = /^Closes #.*$/m.exec(body);
  assert.ok(line, "正文里应有一行可填的 Closes #");
  assert.doesNotMatch(line[0], /,\s*(Closes|Fixes|Resolves)\s*#/i,
    "不要在一条 Closes 行里用逗号串多个 Issue：本仓库是一个 PR 对一个 Issue，" +
      "要关多个就该拆成多个 PR");
});

test("模板不把关闭关键字放在注释里（注释里的关键字 GitHub 不执行）", () => {
  const template = readFileSync(templatePath, "utf8");
  // 去掉 HTML 注释与代码围栏里的内容，剩下的正文里仍必须有关键字行。
  const body = template
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[\s\S]*?```/g, "");
  assert.match(body, /^Closes #/m,
    "去掉注释后正文里就没有 `Closes #` 了：GitHub 解析 PR 正文时看不见注释，" +
      "这种模板会让每个 PR 都以为写了、实际一个都没关");
});
