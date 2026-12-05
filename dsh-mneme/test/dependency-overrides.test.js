// 这些 overrides 存在的唯一理由是一批依赖告警，而告警的判据是**已提交的
// lockfile**——所以这里锁的是 lockfile 的解析结果，不是 node_modules 里装了什么。
// 2026-10-31 的现场：同一条 lockfile 在 08:36 是绿的，04:42 那次 push 却是红的，
// 中间没有任何依赖变更——上游在 23:09 发了两条新公告（glob 超时后仍继续遍历、
// minimatch globparts 放大 DoS）。换句话说，这个文件里的断言会**因为上游多一条公告
// 而变红**，那是它应该做的事：红在本地，比红在 main 上便宜。
//
// 依赖链只有一条，且全部是 devDependency：
//   c8@12 → test-exclude@8 → glob + minimatch
//   glob/c8 → foreground-child → cross-spawn
// 上游包都已经是 npm 上的最新版、其 deps 仍写旧范围，所以只能在本仓库抬 pin。
// 一旦上游跟上、这条链不再解析到旧版本，下面的 overrides 断言就会失败——那时应当
// 删掉对应的 overrides，而不是把断言删掉。
//
// FLOORS 是**公告给出的首修版本**，不是「我们现在装到哪」。写成当前 pin 会让
// 「把 pin 退回上一版漏洞区间」这件事在全量测试里不留痕迹——2026-12 那轮
// glob 14.0.3 / minimatch 11.0.3 就是这样漏过去的，评审才补上这一条。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(join(PKG_ROOT, "package-lock.json"), "utf8"));

// 公告给出的修复下限。低于它 = 扫描器会在 main 上红，这里先红。
// cross-spawn 有三条公告，取最高的那个首修版本（7.1.1）：7.1.0 只盖住
// GHSA-ghv9-86vm-4v8m（critical）与 GHSA-m6qr-m48x-3xhh，盖不住 GHSA-w3gc-668g-rf8f。
const FLOORS = {
  glob: { fixed: [14, 0, 6], cve: "CVE-2026-137196 / GHSA-qxr8-q827-836c" },
  minimatch: { fixed: [11, 0, 7], cve: "CVE-2026-140008 / GHSA-cf2h-pxjq-68xw" },
  "cross-spawn": {
    fixed: [7, 1, 1],
    cve: "CVE-2026-137197 / GHSA-w3gc-668g-rf8f（另有 137198/137199 两条）",
  },
};

function parseVersion(v) {
  return String(v).split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
}

function gte(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

// 遍历式断言有个固有盲点：把 FLOORS 里的一条删掉，剩下的照样全绿，而漏检的那个包
// 退回漏洞版本也不会有任何声音。所以名单本身要单独钉死——这是这套守卫唯一的自我防线。
test("守卫名单覆盖全部三条公告，删项会红", () => {
  assert.deepEqual(
    Object.keys(FLOORS).sort(),
    ["cross-spawn", "glob", "minimatch"],
    "FLOORS 必须同时覆盖 glob / minimatch / cross-spawn；删掉任一项等于让那个包静默失去保护",
  );
});

test("glob / minimatch / cross-spawn 在 lockfile 里都解析到公告的修复下限之上", () => {
  for (const [name, { fixed, cve }] of Object.entries(FLOORS)) {
    const entry = lock.packages[`node_modules/${name}`];
    assert.ok(entry, `lockfile 里应当有 node_modules/${name}`);
    const actual = parseVersion(entry.version);
    assert.ok(
      gte(actual, fixed),
      `${name} 解析成 ${entry.version}，低于 ${cve} 的修复下限 ${fixed.join(".")}——扫描器会在 main 上红`,
    );
  }
});

// overrides 必须是**精确版本**，不能是 ^ / ~ 范围。
// 范围等于把选择权交回解析器：下一次上游发版，lockfile 会在某个「只更新 lockfile」
// 的 PR 里悄悄漂走，而红绿灯本该由人决定。brace-expansion 那次（PR #345）就是精确号。
test("overrides 是精确版本号，不是范围", () => {
  for (const name of Object.keys(FLOORS)) {
    const pin = pkg.overrides?.[name];
    assert.equal(typeof pin, "string", `package.json overrides 里应当钉住 ${name}`);
    assert.ok(
      /^\d+\.\d+\.\d+$/.test(pin),
      `${name} 的 override 应写精确版本（如 14.0.7），实际是 ${JSON.stringify(pin)}`,
    );
  }
});

// override 写了却没真正生效，是这套 pin 最容易犯的静默失败：改了 package.json
// 忘了刷 lockfile，测试照样绿，装出来还是旧版。
// 这里遍历**全部** overrides，不只是 FLOORS 里的三个：adm-zip 与 brace-expansion
// 是更早钉上去的，它们 stale 了同样会静默装旧版，没有理由不一起守。
test("每个 override 都真的落进 lockfile（写了没生效会静默失效）", () => {
  const overrides = Object.entries(pkg.overrides ?? {});
  assert.ok(overrides.length > 0, "package.json 应当有 overrides");
  for (const [name, pin] of overrides) {
    // npm 的 overrides 可以写嵌套路径，那时 lockfile 里不一定有顶层的
    // node_modules/<name>。这里全部是顶层简单名，所以找不到就该报出来，
    // 而不是静默跳过——跳过正是这条要防的失败。
    const entry = lock.packages[`node_modules/${name}`];
    assert.ok(
      entry,
      `overrides 里钉了 ${name}，但 lockfile 没有 node_modules/${name}——要么被解析到嵌套位置，要么压根没生效`,
    );
    assert.equal(
      entry.version,
      pin,
      `${name} 的 override 是 ${pin}，但 lockfile 解析成 ${entry.version}——改完 package.json 要刷 lockfile`,
    );
  }
});

// 钉版本是权宜之计，不是永久配置：这条链还在（c8 → test-exclude → glob）就说明
// 上游仍会解析到旧范围，overrides 必须留着。上游哪天收了，这条会红，提示来删 pin。
test("devDependency 链仍在：c8 → test-exclude → glob", () => {
  const c8 = lock.packages["node_modules/c8"];
  assert.ok(c8, "lockfile 里应当有 c8");
  assert.ok(c8.dependencies?.["test-exclude"], "c8 仍应依赖 test-exclude");
  const testExclude = lock.packages["node_modules/test-exclude"];
  assert.ok(testExclude, "lockfile 里应当有 test-exclude");
  assert.ok(
    testExclude.dependencies?.glob,
    "test-exclude 仍应依赖 glob——它一旦不再依赖，glob/minimatch 两条 overrides 就可以删了",
  );
});

// cross-spawn 的来源链与 glob 那条不同：它不挂在 test-exclude 上，而是
//   c8 → foreground-child → cross-spawn
// 所以单独一条。这里必须钉住具体的 consumer（c8），不能只问「有没有谁依赖
// foreground-child」——现查 lockfile 里 consumer 只有 c8 一家，但笼统地问一句
// 「存在某个 consumer」，将来 c8 掉了依赖、别处又冒出一个无关的 consumer 时，
// 这条照样绿，而 cross-spawn 的 override 早已无人需要、该删了。
test("devDependency 链仍在：c8 → foreground-child → cross-spawn", () => {
  const c8 = lock.packages["node_modules/c8"];
  assert.ok(c8, "lockfile 里应当有 c8");
  assert.ok(
    c8.dependencies?.["foreground-child"],
    "c8 仍应依赖 foreground-child——这条断了，cross-spawn 的 override 就可以删了",
  );
  const fgChild = lock.packages["node_modules/foreground-child"];
  assert.ok(fgChild, "lockfile 里应当有 foreground-child");
  assert.ok(
    fgChild.dependencies?.["cross-spawn"],
    "foreground-child 仍应依赖 cross-spawn——它一旦不再依赖，cross-spawn 的 override 就可以删了",
  );
});
