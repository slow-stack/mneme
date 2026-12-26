import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import semver from "semver";
import { createScopeResolver } from "../src/scope.js";

// issue #836：适配 DSH 0.4.0-alpha.1。
//
// 0.4 的 @deepseek-ai/dsh-workspace 移除了 Workspace.path 与 Workspace.status()：
// 目录改挂在默认环境上，要经
//   registry.environments.mainDirectory(workspace.defaultEnvironmentId)
// 取回（0.4.0-alpha.1 src/environments.ts：mainDirectory(id) → this.require(id) →
// mainDirectoryOf(environment) = environment.resources[0].path）。
//
// 本文件按 0.4 真实源码的形状（类 + this.require(id)）搭宿主，钉住两件事：
//   1. 0.4 形状能取回 canonical 目录，不再静默回退 header.cwd；
//   2. ≤0.3 的 { path, sessionIds } 旧形状逐字节不变。
// 另附 package.json 的 engines.dsh / 四个宿主 peer 范围：按 dsh-app-boot 0.4 的
// 兼容预检口径（semver.satisfies(..., { includePrerelease: true })，有 engines.dsh
// 时只看它）验证 0.4.0-alpha.1 过闸、0.5 预发布仍被挡；cordis / schemastery 两个
// peer 另按默认口径核（0.4 宿主实装的是预发布 4.2.2-alpha.4 / 3.20.2-alpha.4）。

const EXEC = { agent: { session: { id: "s1", header: { agentPreset: "coder", cwd: "D:\\raw" } } } };

function loggerSpy() {
  const warnings = [];
  return { warnings, logger: { warn: (m) => warnings.push(String(m)) } };
}

class EnvironmentUnknownError extends Error {
  constructor(id) {
    super(`unknown environment: ${id}`);
    this.code = "ENVIRONMENT_UNKNOWN";
  }
}

// 复刻 0.4 的 Environments：mainDirectory 依赖 this.require(id)。把方法摘下来单独
// 调用会丢 this 直接抛 TypeError——测试因此也能钉住「必须以方法形式调用」。
class FakeEnvironments {
  constructor(mainByEnv) {
    this.mainByEnv = mainByEnv;
  }
  require(id) {
    if (!Object.prototype.hasOwnProperty.call(this.mainByEnv, id)) throw new EnvironmentUnknownError(id);
    return { id, resources: [{ path: this.mainByEnv[id] }] };
  }
  mainDirectory(id) {
    return this.require(id).resources[0].path;
  }
}

// 0.4 的 Workspace：没有 path，只有 defaultEnvironmentId 与 sessionIds getter。
function workspace04(id, environmentId, sessionIds) {
  return {
    id,
    defaultEnvironmentId: environmentId,
    get sessionIds() {
      return sessionIds.slice();
    }
  };
}

function registry04(workspaces, envs) {
  return { list: () => workspaces, environments: new FakeEnvironments(envs) };
}

/** cordis 4 形状的 ctx：只有显式提供的属性可读，其余一律抛错。 */
function proxyCtx(provided) {
  return new Proxy(provided, {
    get(target, prop) {
      if (typeof prop === "symbol" || prop === "then" || String(prop).startsWith("_")) {
        return target[prop];
      }
      if (prop in target) return target[prop];
      throw new Error(`cannot get property "${String(prop)}" without inject`);
    }
  });
}

test("#836: 0.4 workspace resolves its default environment's main directory", () => {
  const ws = workspace04("w1", "env-1", ["s1"]);
  assert.equal("path" in ws, false, "0.4 Workspace has no path property");
  const { warnings, logger } = loggerSpy();
  const ctx = proxyCtx({
    reflect: { get: (name) => (name === "workspaceRegistry" ? registry04([ws], { "env-1": "C:\\canon" }) : undefined) },
    logger
  });
  const resolve = createScopeResolver({ ctx, config: { scopeEnabled: true }, logger });

  assert.deepEqual(resolve(EXEC), { agent_scope: "coder", workspace_scope: "C:\\canon" });
  assert.deepEqual(warnings, []);
});

test("#836: 0.4 membership miss falls back to header cwd without touching environments", () => {
  let mainDirectoryCalls = 0;
  const envs = new FakeEnvironments({ "env-1": "C:\\canon" });
  const real = envs.mainDirectory.bind(envs);
  envs.mainDirectory = (id) => {
    mainDirectoryCalls += 1;
    return real(id);
  };
  const registry = { list: () => [workspace04("w1", "env-1", ["other"])], environments: envs };
  const { warnings, logger } = loggerSpy();
  const ctx = { workspaceRegistry: registry, logger };
  const resolve = createScopeResolver({ ctx, config: { scopeEnabled: true }, logger });

  assert.deepEqual(resolve(EXEC), { agent_scope: "coder", workspace_scope: "D:\\raw" });
  assert.equal(mainDirectoryCalls, 0, "unrelated workspaces' environments must not be queried");
  assert.deepEqual(warnings, []);
});

test("#836: 0.4 dangling defaultEnvironmentId degrades to header cwd, warns once, never throws", () => {
  // 成员资格命中，但 defaultEnvironmentId 指向的环境记录不在（存储损坏/手工改过）：
  // 真实 mainDirectory 会抛 EnvironmentUnknownError，解析器必须吞掉并降级。
  const registry = registry04([workspace04("w1", "env-missing", ["s1"])], {});
  const { warnings, logger } = loggerSpy();
  const ctx = proxyCtx({ reflect: { get: (name) => (name === "workspaceRegistry" ? registry : undefined) }, logger });
  const resolve = createScopeResolver({ ctx, config: { scopeEnabled: true }, logger });

  assert.deepEqual(resolve(EXEC), { agent_scope: "coder", workspace_scope: "D:\\raw" });
  assert.deepEqual(resolve(EXEC), { agent_scope: "coder", workspace_scope: "D:\\raw" });
  assert.equal(warnings.length, 1, "warn once per resolver instance");
  assert.match(warnings[0], /workspaceRegistry lookup failed/);
});

test("#836: 0.4-shaped workspace on a registry without environments degrades silently", () => {
  // 形状不全（既没有 path 也没有 environments）：不是故障，不刷 warn，回退 cwd。
  const registry = { list: () => [workspace04("w1", "env-1", ["s1"])] };
  const { warnings, logger } = loggerSpy();
  const ctx = { workspaceRegistry: registry, logger };
  const resolve = createScopeResolver({ ctx, config: { scopeEnabled: true }, logger });

  assert.deepEqual(resolve(EXEC), { agent_scope: "coder", workspace_scope: "D:\\raw" });
  assert.deepEqual(warnings, []);
});

test("#836: 0.4 blank main directory falls back to header cwd", () => {
  const registry = registry04([workspace04("w1", "env-1", ["s1"])], { "env-1": "   " });
  const { warnings, logger } = loggerSpy();
  const ctx = { workspaceRegistry: registry, logger };
  const resolve = createScopeResolver({ ctx, config: { scopeEnabled: true }, logger });

  assert.deepEqual(resolve(EXEC), { agent_scope: "coder", workspace_scope: "D:\\raw" });
  assert.deepEqual(warnings, []);
});

test("#836: <=0.3 registry keeps using workspace.path and never reads environments", () => {
  const registry = {
    list: () => [{ path: "C:\\legacy", sessionIds: ["s1"] }],
    get environments() {
      throw new Error("legacy hosts have no environments; path must win before touching it");
    }
  };
  const { warnings, logger } = loggerSpy();
  const ctx = { workspaceRegistry: registry, logger };
  const resolve = createScopeResolver({ ctx, config: { scopeEnabled: true }, logger });

  assert.deepEqual(resolve(EXEC), { agent_scope: "coder", workspace_scope: "C:\\legacy" });
  assert.deepEqual(warnings, []);
});

// ── package.json 版本范围 ────────────────────────────────────────────────────

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const HOST_PEERS = [
  "@deepseek-ai/dsh-host-webserver",
  "@deepseek-ai/dsh-llm",
  "@deepseek-ai/dsh-system-prompt",
  "@deepseek-ai/dsh-tools"
];

/** dsh-app-boot 0.4.0-alpha.1 lib/index.js:1423-1446 的 satisfies() 口径。 */
function appBootAdmits(runtimeVersion) {
  const range = pkg.engines?.dsh;
  return typeof range === "string" && range.trim() !== "" && semver.satisfies(runtimeVersion, range, { includePrerelease: true });
}

test("#836: engines.dsh admits 0.4.0-alpha.1 and the 0.4 line, still blocks 0.5 prereleases", () => {
  assert.equal(appBootAdmits("0.4.0-alpha.1"), true, "the version this issue adapts to must pass the 0.4 preflight");
  assert.equal(appBootAdmits("0.4.0"), true);
  assert.equal(appBootAdmits("0.4.7"), true);
  assert.equal(appBootAdmits("0.5.0-alpha.1"), false, "0.5 prereleases must not slip in through includePrerelease");
  assert.equal(appBootAdmits("0.5.0"), false);
  // 下界与旧段不退
  assert.equal(appBootAdmits("0.1.0-rc.6"), true);
  assert.equal(appBootAdmits("0.1.0-rc.5"), false);
  assert.equal(appBootAdmits("0.2.0-rc.1"), true);
  assert.equal(appBootAdmits("0.3.0-rc.4"), true);
});

test("#836: the four host peers admit 0.4.0-alpha.1 and 0.4.x, keep old segments, refuse 0.5", () => {
  for (const name of HOST_PEERS) {
    const range = pkg.peerDependencies?.[name];
    assert.equal(typeof range, "string", `${name} peer range must exist`);
    for (const v of ["0.4.0-alpha.1", "0.4.0", "0.4.3"]) {
      assert.equal(semver.satisfies(v, range), true, `${name} "${range}" should admit ${v}`);
    }
    for (const v of ["0.5.0-alpha.1", "0.5.0"]) {
      assert.equal(semver.satisfies(v, range), false, `${name} "${range}" must not admit ${v}`);
    }
    // 旧段的预发布版本按 includePrerelease 口径核（peer 里它们本来就只有靠
    // npm 的预发布口径才落进各自区间；0.4.0-alpha.1 上面已用默认口径验过）。
    for (const v of ["0.1.0-rc.6", "0.1.7-rc.2", "0.2.0-rc.1", "0.3.0-rc.2"]) {
      assert.equal(semver.satisfies(v, range, { includePrerelease: true }), true, `${name} must keep ${v} in range`);
    }
  }
});

test("#836: cordis / schemastery peers admit the 0.4 host's prerelease versions, keep old lines", () => {
  // DSH 0.4.0-alpha.1 的宿主包 peer 要求 @deepseek-ai/cordis@~4.2.2-alpha.3，
  // 依赖 @deepseek-ai/schemastery@~3.20.2-alpha.3；默认 semver 下 ^4.0.1 / ^3.18.1
  // 不含这些预发布，所以 peer 必须补一段，否则严格 peer 校验会拒装。
  const cases = [
    {
      name: "@deepseek-ai/cordis",
      admit: ["4.2.2-alpha.4", "4.2.2", "4.2.1", "4.0.1"],
      refuse: ["4.0.0", "4.3.0-alpha.1", "5.0.0"]
    },
    {
      name: "@deepseek-ai/schemastery",
      admit: ["3.20.2-alpha.4", "3.20.2", "3.20.1", "3.18.1"],
      refuse: ["3.18.0", "4.0.0"]
    }
  ];
  for (const { name, admit, refuse } of cases) {
    const range = pkg.peerDependencies?.[name];
    assert.equal(typeof range, "string", `${name} peer range must exist`);
    for (const v of admit) assert.equal(semver.satisfies(v, range), true, `${name} "${range}" should admit ${v}`);
    for (const v of refuse) assert.equal(semver.satisfies(v, range), false, `${name} "${range}" must not admit ${v}`);
  }
});
