import test from "node:test";
import assert from "node:assert/strict";
import { Context } from "@deepseek-ai/cordis";

// cordis 4.0.4 的 FiberState 是 TS const enum，运行时没有对应导出；
// 取值来自 node_modules/@deepseek-ai/cordis/lib/types/fiber.d.ts。
const FiberState = { PENDING: 0, LOADING: 1, ACTIVE: 2, FAILED: 3, DISPOSED: 4, UNLOADING: 5 };
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as mneme from "../src/index.js";

// webServer 可选依赖回归（#855）：顶层 inject 不再包含 webServer，否则
// headless / CLI / ACP 宿主永远等不到它、插件永久 pending、memory_* 工具不注册。
// 但 v0.7.23 的教训是「不能只删」：apply 必须抢在服务就绪前安全跑完，等
// webServer 真正可用时再用子 fiber（ctx.inject(["webServer"], ...)）挂载面板
// API —— 晚到的服务也能挂上，服务消失/更换则随子 fiber 卸载清理。
// 这些用例用真实 cordis Context + 真实插件 apply，不测 mock 分支。

function buildHost(withWebServer) {
  const ctx = new Context();
  const apiRoutes = [];
  const toolNames = [];
  ctx.provide("tools", { register(tool) { toolNames.push(tool?.name); return () => {}; } });
  ctx.provide("commands", { register() { return () => {}; } });
  ctx.provide("systemPrompt", { context() { return () => {}; } });
  ctx.provide("agentDefaultModel", { currentSelection() { return { provider: "mock", model: "mock" }; } });
  ctx.provide("llm", {
    async *stream() { yield { type: "finish", reason: { kind: "stop" } }; }
  });
  if (withWebServer) {
    ctx.provide("webServer", makeWebServer(apiRoutes));
  }
  return { ctx, apiRoutes, toolNames };
}

function makeWebServer(apiRoutes) {
  return {
    register(route) {
      apiRoutes.push(route);
      return () => {
        const index = apiRoutes.indexOf(route);
        if (index >= 0) apiRoutes.splice(index, 1);
      };
    }
  };
}

async function waitFor(predicate, ms = 1500) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return true;
}

test("desktop host (webServer present): plugin boots and registers API routes", async () => {
  const { ctx, apiRoutes, toolNames } = buildHost(true);
  const fiber = ctx.plugin(mneme, { memoryDir: mkdtempSync(join(tmpdir(), "mneme-desk-")) });
  await fiber;
  assert.equal(fiber.state, FiberState.ACTIVE);
  assert.ok(apiRoutes.length > 0, "webServer routes must be registered on desktop");
  assert.ok(apiRoutes.some((r) => r.kind === "exact"), "expect exact routes, got: " + apiRoutes.map((r) => r.kind).join(","));
  assert.ok(toolNames.includes("memory_search"), "memory tools must be registered on desktop");
  await fiber.dispose();
});

test("headless host (no webServer): plugin activates and registers memory tools (#855)", async () => {
  const { ctx, apiRoutes, toolNames } = buildHost(false);
  const fiber = ctx.plugin(mneme, { memoryDir: mkdtempSync(join(tmpdir(), "mneme-head-")) });
  await fiber;
  assert.equal(fiber.state, FiberState.ACTIVE,
    "plugin must activate without webServer instead of staying PENDING");
  assert.ok(toolNames.includes("memory_search"), "memory_search must be registered on headless hosts");
  assert.ok(toolNames.includes("memory_save"), "memory_save must be registered on headless hosts");
  assert.equal(apiRoutes.length, 0, "no panel routes can be registered without webServer");
  await fiber.dispose();
});

test("webServer provided after apply: routes mount when it appears, unmount/remount with the service (#855)", async () => {
  const { ctx, apiRoutes, toolNames } = buildHost(false);
  const fiber = ctx.plugin(mneme, { memoryDir: mkdtempSync(join(tmpdir(), "mneme-late-")) });
  await fiber;
  assert.equal(fiber.state, FiberState.ACTIVE);
  assert.equal(apiRoutes.length, 0);
  assert.ok(toolNames.includes("memory_search"), "headless tools are already live before webServer arrives");

  const disposeWebServer = ctx.provide("webServer", makeWebServer(apiRoutes));
  assert.ok(await waitFor(() => apiRoutes.length > 0), "routes must mount once webServer is provided after apply");
  const firstPaths = apiRoutes.map((r) => r.kind + ":" + r.path);
  assert.equal(new Set(firstPaths).size, firstPaths.length, "routes must not be registered twice");

  disposeWebServer();
  assert.ok(await waitFor(() => apiRoutes.length === 0),
    "withdrawing webServer must unload the child fiber and dispose its routes");
  assert.ok(toolNames.includes("memory_search"), "core tools stay registered when only webServer goes away");

  ctx.provide("webServer", makeWebServer(apiRoutes));
  assert.ok(await waitFor(() => apiRoutes.length > 0), "routes must mount again when webServer returns");
  const secondPaths = apiRoutes.map((r) => r.kind + ":" + r.path);
  assert.deepEqual(secondPaths, firstPaths, "remount registers the same route set, no duplicates or leftovers");

  await fiber.dispose();
  assert.equal(apiRoutes.length, 0, "disposing the plugin must dispose its panel routes");
});

/** Boot the plugin with ctx.logger.warn captured. */
async function bootCapturingWarnings(config) {
  const { ctx } = buildHost(true);
  const warnings = [];
  const original = ctx.logger.warn.bind(ctx.logger);
  ctx.logger.warn = (...args) => { warnings.push(args.join(" ")); original(...args); };
  await ctx.plugin(mneme, config);
  return warnings;
}

// issue #135：向量层未配置时启动必须留下痕迹。此前 legacy OpenAI embedder 恒报
// ready=true，于是向量层「绿的但全哑」可以静默存在很久 —— 本机这样过了数周，
// 语义召回、语义去重、rerank、sleep 冲突检测全部失效而面板一切正常。
// embedProvider 默认就是 "openai"，所以「默认配置 + 空 vector-config」必现。
test("unconfigured vector layer warns once at boot (issue #135)", async () => {
  const warnings = await bootCapturingWarnings({ memoryDir: mkdtempSync(join(tmpdir(), "mneme-warn-")) });
  const vectorWarnings = warnings.filter((w) => w.includes("向量层未配置"));
  assert.equal(vectorWarnings.length, 1, "exactly one warning, not one per use:\n" + warnings.join("\n"));
  // 告警必须点名实际受影响的能力，否则用户不知道该去修什么。
  for (const feature of ["语义召回", "rerank", "sleep", "dream"]) {
    assert.ok(vectorWarnings[0].includes(feature), `warning must name ${feature}: ${vectorWarnings[0]}`);
  }
});

// 轻量模式是有意的选择、不是配置错误：不能刷这条告警（整条向量管线本就不装配）。
test("light mode does not warn about the vector layer (issue #135)", async () => {
  const warnings = await bootCapturingWarnings({
    memoryDir: mkdtempSync(join(tmpdir(), "mneme-light-")),
    lightMode: true
  });
  assert.deepEqual(warnings.filter((w) => w.includes("向量层未配置")), []);
});