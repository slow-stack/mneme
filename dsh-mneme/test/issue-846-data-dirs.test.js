// #846：dsh.dataDirs v3 自述声明。
//
// 这组测试把 package.json 的声明与 src/paths.js 的真实解析结果钉在一起：
// 协议只认它自己的字段，所以声明必须照着实现的默认值、环境变量别名与兼容
// 顺序写；任何一边改了默认路径、别名或字段含义，这里就会红。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute, resolve, sep } from "node:path";

import {
  mnemeHome,
  legacyHome,
  defaultMemoryDir,
  legacyMemoryDir,
  resolveMemoryDir,
  resolveRuntimeDir,
  resolveModelCacheDir
} from "../src/paths.js";
import { resolveDocumentDir } from "../src/document.js";
import { createDocumentIndex } from "../src/document-index.js";
import { diaryRoot } from "../src/diary/dir.js";

const PKG = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const AREAS = PKG.dsh.dataDirs;
const BY_ID = Object.fromEntries(AREAS.map((a) => [a.id, a]));
const HOME_AREA = BY_ID["mneme-home"];
const CHILD = Object.fromEntries(HOME_AREA.children.map((a) => [a.id, a]));

/** 按协议 v3 的字段语义把声明解析成目录（只实现本声明用到的那部分）。 */
function resolveDeclared(area, { env = {}, home, settings = {}, parent = null, parentRoot = "osHome" } = {}) {
  const rootName = area.root || (parent ? parentRoot : "osHome");
  const rootDir =
    rootName === "dshHome"
      ? env.DSH_HOME && env.DSH_HOME.trim()
        ? resolve(home, env.DSH_HOME.trim())
        : join(home, ".dsh")
      : home;

  // env 先于 resolve：第一个非空变量定胜负；相对路径相对用户主目录。
  for (const name of area.env || []) {
    const value = env[name];
    if (typeof value === "string" && value.trim() !== "") return resolve(home, value.trim());
  }
  if (area.resolve?.fromSetting) {
    const value = settings[area.resolve.fromSetting];
    if (typeof value === "string" && value.trim() !== "") {
      const raw = value.trim();
      if (raw.startsWith("~/") || raw.startsWith("~\\")) return join(home, raw.slice(2));
      return isAbsolute(raw) ? raw : resolve(home, raw);
    }
  }
  // path 退路：children 里的子区域相对父目录（除非显式换了根）。
  if (parent && (!area.root || area.root === parentRoot)) return join(parent, area.path);
  return join(rootDir, area.path);
}

function resolveTree({ env = {}, home, settings = {} } = {}) {
  const parent = resolveDeclared(HOME_AREA, { env, home, settings });
  const out = { "mneme-home": parent };
  for (const child of HOME_AREA.children) {
    out[child.id] = resolveDeclared(child, { env, home, settings, parent, parentRoot: "osHome" });
  }
  for (const id of ["mneme-legacy-memory", "mneme-legacy-runtime", "mneme-legacy-models"]) {
    out[id] = resolveDeclared(BY_ID[id], { env, home, settings });
  }
  return out;
}

function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), "mneme-846-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("#846 声明结构与协议字段：v3、7 个区域、id 全树唯一", () => {
  assert.equal(PKG.dsh.dataDirsVersion, 3);
  assert.equal(AREAS.length, 4);
  const ids = [];
  const walk = (list) => {
    for (const a of list) {
      ids.push(a.id);
      if (a.children) walk(a.children);
    }
  };
  walk(AREAS);
  assert.deepEqual(ids.sort(), [
    "mneme-home",
    "mneme-legacy-memory",
    "mneme-legacy-models",
    "mneme-legacy-runtime",
    "mneme-memory",
    "mneme-models",
    "mneme-runtime"
  ]);
  assert.equal(new Set(ids).size, ids.length);
  for (const area of [...AREAS, ...HOME_AREA.children]) {
    assert.ok(["config", "assets", "cache"].includes(area.role));
    assert.doesNotMatch(area.path, /^([/\\]|[A-Za-z]:|~|@\$)|(^|\/)\.\.?(\/|$)|\/$/);
    if (area.allowOutsideHome) assert.ok(area.id, "allowOutsideHome 必须有手写 id");
    if (area.consistency) assert.equal(area.consistency, "sqlite-wal");
  }
});

test("#846 主记忆库声明：环境变量别名、fromSetting、sqlite-wal、不设 exclude", () => {
  const m = CHILD["mneme-memory"];
  assert.equal(m.path, "memory");
  assert.deepEqual(m.env, ["MNEME_MEMORY_DIR", "DSH_MNEME_MEMORY_DIR"]);
  assert.deepEqual(m.resolve, { fromSetting: "memoryDir" });
  assert.equal(m.role, "assets");
  assert.notEqual(m.backup, "skip", "主库必须进备份");
  assert.equal(m.consistency, "sqlite-wal");
  assert.equal(m.allowOutsideHome, true);
  assert.equal("exclude" in m, false, "主库不设任何静态排除规则");
  assert.equal(m.exclude, undefined);
  const homeArea = BY_ID["mneme-home"];
  assert.deepEqual(homeArea.env, ["MNEME_HOME", "DSH_MNEME_HOME"]);
  assert.equal(homeArea.backup, "skip", "父区域只作容器，自身不进包");
  assert.equal(homeArea.allowOutsideHome, true);
});

test("#846 不设任何 exclude：索引与原子写临时文件都随区域进备份", (t) => {
  // 按协议 v3，exclude 是按文件名 glob 匹配的静态排除规则；这里用最小 glob
  // 求值器核对：只要声明里出现能命中这些路径的模式，就说明用户正文可能被漏备。
  const excludedByDeclaration = (area, relativePath) => {
    const patterns = Array.isArray(area.exclude) ? area.exclude : [];
    const base = relativePath.split("/").pop();
    return patterns.some((glob) => {
      const re = new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
      return re.test(relativePath) || re.test(base);
    });
  };
  const mustStayInBackup = [
    "documents/index.md",
    "managed/index.md",
    "report.tmp-final",
    "notes/report.tmp-final",
    "memory.db.tmp-1234-abcd",
    "diaries/2026-12-28.md"
  ];

  for (const id of ["mneme-memory", "mneme-legacy-memory"]) {
    const area = id === "mneme-memory" ? CHILD[id] : BY_ID[id];
    assert.equal(area.role, "assets", `${id} 是进备份的区域`);
    assert.notEqual(area.backup, "skip", `${id} 不得跳过备份`);
    assert.equal("exclude" in area, false, `${id} 不设 exclude 字段`);
    assert.equal(area.exclude, undefined, `${id} 没有任何静态排除模式`);
    for (const relativePath of mustStayInBackup) {
      assert.equal(
        excludedByDeclaration(area, relativePath),
        false,
        `${id} 的声明规则不得排除 ${relativePath}`
      );
    }
  }
  const allDeclaredRules = [...AREAS, ...HOME_AREA.children].flatMap((a) => a.exclude ?? []);
  assert.deepEqual(allDeclaredRules, [], "整棵声明树不含任何静态排除规则");

  // 真实解析与真实索引写入：documentDir 为空时机器索引才在 documents/index.md；
  // 配置成 managed 后索引移到 managed/index.md，documents/index.md 可以是用户正文。
  const memoryDir = join(tempHome(t), "memory");
  const userDoc = join(memoryDir, "documents", "index.md");
  const userBody = "# 用户正文\n\n这是独立文档，不是任何机器索引。\n";
  mkdirSync(join(memoryDir, "documents"), { recursive: true });
  writeFileSync(userDoc, userBody, "utf8");

  assert.equal(resolveDocumentDir(memoryDir, ""), join(memoryDir, "documents"));
  assert.equal(createDocumentIndex(resolveDocumentDir(memoryDir, "")).filePath, userDoc);
  const managedDir = resolveDocumentDir(memoryDir, "managed");
  assert.equal(managedDir, join(memoryDir, "managed"));
  const index = createDocumentIndex(managedDir, "zh");
  assert.equal(index.filePath, join(memoryDir, "managed", "index.md"));

  const rows = [{
    id: "d1", title: "独立文档", content: "摘要正文不进索引", doc_path: userDoc, updated_at: "2026-12-28T00:00:00.000Z"
  }];
  assert.equal(index.sync(rows).ok, true);
  const indexText = readFileSync(index.filePath, "utf8");
  assert.ok(indexText.includes("整文件机器所有"), "managed/index.md 才是机器索引");
  assert.ok(indexText.includes(userDoc) && /\bd1\b.*external/.test(indexText), "索引只登记指针行，正文在外");
  assert.ok(!indexText.includes("这是独立文档"), "机器索引不复制用户正文");
  assert.equal(readFileSync(userDoc, "utf8"), userBody, "同步机器索引不碰 documents/index.md 的用户正文");

  // 机器索引删掉后能从指针行逐字节重建；用户正文仍在原处，
  // 且声明不设任何 exclude，恢复备份时不会被静态规则丢掉。
  rmSync(index.filePath);
  assert.equal(existsSync(index.filePath), false);
  assert.equal(index.sync(rows).ok, true);
  assert.equal(readFileSync(index.filePath, "utf8"), indexText);
  assert.equal(readFileSync(userDoc, "utf8"), userBody);
});

test("#846 相对路径边界：documentDir 的 .. 可越出 memoryDir，diaryDir 相对路径不落在 memoryDir 下", (t) => {
  const memoryDir = join(tempHome(t), "memory");

  // documentDir 的相对值执行 resolve(memoryDir, raw)，解析后仍在 memoryDir 内才随区域备份。
  assert.equal(resolveDocumentDir(memoryDir, "../outside"), resolve(memoryDir, "..", "outside"));
  assert.ok(!resolveDocumentDir(memoryDir, "../outside").startsWith(memoryDir + sep), "../outside 解析到 memoryDir 外");
  assert.ok(resolveDocumentDir(memoryDir, "notes").startsWith(memoryDir + sep), "notes 解析到 memoryDir 内");

  // diaryRoot：为空时默认 <memoryDir>/diaries；配置了相对值就原样返回，落在进程 cwd 下。
  assert.equal(diaryRoot({ memoryDir, configured: "" }), join(memoryDir, "diaries"));
  assert.equal(diaryRoot({ memoryDir, configured: "notes" }), "notes");
  assert.equal(isAbsolute(diaryRoot({ memoryDir, configured: "notes" })), false);
  assert.equal(diaryRoot({ memoryDir, configured: "../outside" }), "../outside");
});

test("#846 默认环境：声明路径与 paths.js 真实解析逐项一致", (t) => {
  const home = tempHome(t);
  const env = {};
  const d = resolveTree({ env, home });
  assert.equal(d["mneme-home"], join(home, ".mneme"));
  assert.equal(d["mneme-home"], mnemeHome({ env, home }));
  assert.equal(d["mneme-memory"], join(home, ".mneme", "memory"));
  assert.equal(d["mneme-memory"], defaultMemoryDir({ env, home }));
  assert.equal(d["mneme-runtime"], join(home, ".mneme", "runtime"));
  assert.equal(d["mneme-runtime"], resolveRuntimeDir({ env, home }));
  assert.equal(d["mneme-models"], join(home, ".mneme", "models"));
  assert.equal(d["mneme-models"], resolveModelCacheDir({ env, home }));

  // 旧家默认 ~/.dsh：声明覆盖旧库与旧缓存，实际解析也在同一处。
  assert.equal(legacyHome({ env, home }), join(home, ".dsh"));
  assert.equal(d["mneme-legacy-memory"], join(home, ".dsh", "memory"));
  assert.equal(d["mneme-legacy-memory"], legacyMemoryDir({ env, home }));
  assert.equal(d["mneme-legacy-runtime"], join(home, ".dsh", "mneme", "runtime"));
  assert.equal(d["mneme-legacy-models"], join(home, ".dsh", "mneme", "models"));
});

test("#846 MNEME_HOME / DSH_MNEME_HOME：父区域与未自带覆盖的子区域一起搬家", (t) => {
  const home = tempHome(t);
  const alt = join(home, "moved-home");
  for (const env of [{ MNEME_HOME: alt }, { MNEME_HOME: "  ", DSH_MNEME_HOME: alt }]) {
    const d = resolveTree({ env, home });
    assert.equal(d["mneme-home"], alt);
    assert.equal(d["mneme-home"], mnemeHome({ env, home }));
    assert.equal(d["mneme-memory"], join(alt, "memory"));
    assert.equal(d["mneme-memory"], defaultMemoryDir({ env, home }));
    assert.equal(d["mneme-runtime"], join(alt, "runtime"));
    assert.equal(d["mneme-runtime"], resolveRuntimeDir({ env, home }));
    assert.equal(d["mneme-models"], join(alt, "models"));
    assert.equal(d["mneme-models"], resolveModelCacheDir({ env, home }));
  }
});

test("#846 记忆库环境变量与 memoryDir 设置：与 resolveMemoryDir 同结果", (t) => {
  const home = tempHome(t);
  const viaEnv = join(home, "custom", "env-memory");
  const viaAlias = join(home, "custom", "alias-memory");
  const viaCfg = join(home, "custom", "cfg-memory");

  let d = resolveTree({ env: { MNEME_MEMORY_DIR: viaEnv }, home });
  assert.equal(d["mneme-memory"], viaEnv);
  assert.equal(resolveMemoryDir("", { env: { MNEME_MEMORY_DIR: viaEnv }, home }).dir, viaEnv);

  d = resolveTree({ env: { MNEME_MEMORY_DIR: " ", DSH_MNEME_MEMORY_DIR: viaAlias }, home });
  assert.equal(d["mneme-memory"], viaAlias);
  assert.equal(
    resolveMemoryDir("", { env: { MNEME_MEMORY_DIR: " ", DSH_MNEME_MEMORY_DIR: viaAlias }, home }).dir,
    viaAlias
  );

  d = resolveTree({ env: {}, home, settings: { memoryDir: viaCfg } });
  assert.equal(d["mneme-memory"], viaCfg);
  assert.equal(resolveMemoryDir(viaCfg, { env: {}, home }).dir, viaCfg);
});

test("#846 DSH_HOME 下的旧库与旧缓存：与 legacyHome 派生路径一致", (t) => {
  const home = tempHome(t);
  const dsh = join(home, "custom-dsh");
  const env = { DSH_HOME: dsh };

  // 旧库还没有 memory.db：实际用新家默认库；声明同时列出新家与旧家两条路径。
  assert.equal(resolveMemoryDir("", { env, home }).dir, join(home, ".mneme", "memory"));
  let d = resolveTree({ env, home });
  assert.equal(d["mneme-legacy-memory"], legacyMemoryDir({ env, home }));
  assert.equal(d["mneme-legacy-memory"], join(dsh, "memory"));
  assert.equal(legacyHome({ env, home }), dsh);

  // 旧库与旧缓存真的存在：实际解析落到旧家，声明里的三条旧路径逐一对上。
  mkdirSync(join(dsh, "memory"), { recursive: true });
  writeFileSync(join(dsh, "memory", "memory.db"), "legacy");
  mkdirSync(join(dsh, "mneme", "runtime"), { recursive: true });
  mkdirSync(join(dsh, "mneme", "models"), { recursive: true });
  d = resolveTree({ env, home });
  const resolved = resolveMemoryDir("", { env, home });
  assert.equal(resolved.dir, join(dsh, "memory"));
  assert.equal(resolved.source, "legacy");
  assert.equal(d["mneme-legacy-memory"], resolved.dir);
  assert.equal(d["mneme-legacy-runtime"], resolveRuntimeDir({ env, home }));
  assert.equal(d["mneme-legacy-runtime"], join(dsh, "mneme", "runtime"));
  assert.equal(d["mneme-legacy-models"], resolveModelCacheDir({ env, home }));
  assert.equal(d["mneme-legacy-models"], join(dsh, "mneme", "models"));
});

test("#846 已知口径差：env 与 memoryDir 同时设置且不同，协议取 env、mneme 取配置", (t) => {
  // v3 规定 env > resolve，而 resolveMemoryDir 先看配置再看 env。声明无法改变
  // 协议顺序，只能在 docs/DIRECTORIES.md 里写明这条边界；这里钉住现状。
  const home = tempHome(t);
  const viaEnv = join(home, "env-wins");
  const viaCfg = join(home, "cfg-wins");
  const env = { MNEME_MEMORY_DIR: viaEnv };
  const d = resolveTree({ env, home, settings: { memoryDir: viaCfg } });
  assert.equal(d["mneme-memory"], viaEnv);
  assert.equal(resolveMemoryDir(viaCfg, { env, home }).dir, viaCfg);
  assert.notEqual(d["mneme-memory"], resolveMemoryDir(viaCfg, { env, home }).dir);
});
