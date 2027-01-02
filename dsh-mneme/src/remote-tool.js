// Client 侧 Agent 入口：memory_remote。
//
// 只有当前 DSH 宿主提供 dsHarnessRemoteClient 服务时才注册这个工具（由 index.js
// 用 ctx.inject(["dsHarnessRemoteClient", "tools"], ...) 挂载）；普通用户没装或
// 没启用 Remote 时工具列表与之前完全一致。每次调用都显式要求 host_device_id，
// 通过 Remote 插件流读写目标 Host 上的那一份 mneme 库，本地不落副本。
import { defineTool } from "@deepseek-ai/dsh-tools";
import { MEMORY_ITEM_SCHEMA, applySessionGate } from "./tools.js";
import { REMOTE_OPERATIONS, RemoteError, callRemoteMneme } from "./remote-stream.js";

const SAVE_TYPES = ["preference", "project", "decision", "history", "rejected_solution", "pitfall", "constraint"];
const SEARCH_MODES = ["auto", "keyword", "vector", "hybrid"];
// 远端 DTO 不透出 Host workspace 路径，改带 workspace_scope_id（不透明哈希）；
// 在共享 item schema 上补一个可选字段，其余字段与本地工具同源。
const REMOTE_MEMORY_ITEM_SCHEMA = {
  ...MEMORY_ITEM_SCHEMA,
  properties: {
    ...MEMORY_ITEM_SCHEMA.properties,
    workspace_scope_id: { type: "string" }
  }
};

function hasValue(value) {
  return value !== undefined;
}

function copyDefined(target, args, keys) {
  for (const key of keys) {
    if (hasValue(args[key])) target[key] = args[key];
  }
  return target;
}

function buildViewerScope(args) {
  if (!hasValue(args.viewer_agent_scope) && !hasValue(args.viewer_workspace_scope)) return undefined;
  const scope = {};
  if (hasValue(args.viewer_agent_scope)) scope.agent_scope = args.viewer_agent_scope;
  if (hasValue(args.viewer_workspace_scope)) scope.workspace_scope = args.viewer_workspace_scope;
  return scope;
}

function buildParams(action, args) {
  const params = {};
  if (action === "search") {
    copyDefined(params, args, ["query", "limit", "mode", "rerank", "occurred_from", "occurred_to"]);
    const viewer = buildViewerScope(args);
    if (viewer) params.viewer_scope = viewer;
    return params;
  }
  if (action === "get") {
    copyDefined(params, args, ["id"]);
    const viewer = buildViewerScope(args);
    if (viewer) params.viewer_scope = viewer;
    return params;
  }
  if (action === "save") {
    return copyDefined(params, args, ["type", "title", "content", "tags", "importance", "sensitivity", "occurred_at", "agent_scope", "workspace_scope"]);
  }
  if (action === "update") {
    copyDefined(params, args, ["id", "title", "content", "type", "tags", "importance", "reason", "supersedes", "agent_scope", "workspace_scope"]);
    const viewer = buildViewerScope(args);
    if (viewer) params.viewer_scope = viewer;
    return params;
  }
  return params; // status
}

function assertRequiredArgs(action, args) {
  if (action === "search" && (typeof args.query !== "string" || args.query.trim() === "")) {
    throw new Error("memory_remote: query is required for action=search");
  }
  if ((action === "get" || action === "update") && (typeof args.id !== "string" || args.id.trim() === "")) {
    throw new Error("memory_remote: id is required for action=" + action);
  }
  if (action === "save") {
    for (const field of ["type", "title", "content"]) {
      if (typeof args[field] !== "string" || args[field].trim() === "") {
        throw new Error("memory_remote: " + field + " is required for action=save");
      }
    }
  }
}

function shapeResult(action, result) {
  if (!result || typeof result !== "object") {
    throw new Error("memory_remote: malformed result from host");
  }
  if (action === "status") {
    return {
      action,
      protocol: result.protocol,
      service: result.service,
      operations: Array.isArray(result.operations) ? result.operations : [],
      strictScope: result.strictScope === true
    };
  }
  if (action === "search") {
    const items = Array.isArray(result.items) ? result.items : [];
    return { action, items, count: Number.isInteger(result.count) ? result.count : items.length };
  }
  if (action === "save") {
    return { action, resultAction: result.action, memory: result.memory };
  }
  if (action === "get" || action === "update") {
    return { action, memory: result.memory };
  }
  throw new Error("memory_remote: unsupported action");
}

/**
 * 生成 memory_remote 工具定义。client 是 dsHarnessRemoteClient 服务对象；ctx 是
 * 注册这条工具的子 fiber 上下文（openPluginStream 把它挂到流生命周期的清理上）。
 * client 缺 openPluginStream（旧版 Remote）时仍可注册，但每次调用都会明确提示升级，
 * 绝不回退到当前选中设备/通用 RPC 或其他传输。
 */
export function createRemoteMemoryTool({ client, ctx, sessionGate } = {}) {
  const tool = defineTool({
    name: "memory_remote",
    description:
      "Read or write the mneme memory store on ANOTHER DSH device through DS Harness Remote's encrypted plugin stream. " +
      "Requires an explicit host_device_id (the target Host's device id); it never falls back to the currently selected device, generic RPC, or another transport. " +
      "Actions: status (check protocol and operations), search (query, limit, mode, rerank, occurred_from/to, viewer_*), get (id), " +
      "save (type, title, content, tags, importance, sensitivity, occurred_at, agent_scope, workspace_scope), " +
      "update (id plus any of title/content/type/tags/importance/reason/supersedes/agent_scope/workspace_scope). " +
      "No delete/forget/archive operations are exposed; reads and writes hit the Host's single database and nothing is copied locally. " +
      "Remote writes have no Host session stamp: omitted agent_scope/workspace_scope stay unstamped (global), explicit values are recorded as explicit declarations. " +
      "viewer_agent_scope/viewer_workspace_scope declare who the remote caller is acting as for strictScope visibility; under strictScope, unknown or foreign explicit scopes are hidden. " +
      "Remote DTOs omit Host workspace paths: workspace scope is represented by an opaque workspace_scope_id, which viewer_workspace_scope (or workspace_scope on save/update) accepts. " +
      "Failed calls are never retried automatically (an unconfirmed save may already have been committed on the Host); re-check with search/get before retrying a write.",
    parameters: {
      action: { type: "string", required: true, enum: [...REMOTE_OPERATIONS], description: "status | search | get | save | update" },
      host_device_id: { type: "string", required: true, description: "Target Host device id (exact, from the Remote device list). Required; no fallback." },
      query: { type: "string", description: "search: query text" },
      limit: { type: "integer", description: "search: max results (1-100, default 20)" },
      mode: { type: "string", enum: SEARCH_MODES, description: "search: auto (default), keyword, vector, hybrid" },
      rerank: { type: "boolean", description: "search: rerank candidates when the host has a reranker (default true)" },
      occurred_from: { type: "string", description: "search: optional ISO lower bound on occurred_at" },
      occurred_to: { type: "string", description: "search: optional ISO upper bound on occurred_at" },
      id: { type: "string", description: "get/update: memory id" },
      type: { type: "string", enum: SAVE_TYPES, description: "save/update: memory type (never document)" },
      title: { type: "string", description: "save/update: title" },
      content: { type: "string", description: "save/update: body text" },
      tags: { type: "array", items: { type: "string" }, description: "save/update: optional tags" },
      importance: { type: "integer", description: "save/update: 1-5" },
      sensitivity: { type: "string", description: "save: optional sensitivity label" },
      occurred_at: { type: "string", description: "save: optional ISO instant the remembered event happened" },
      reason: { type: "string", description: "update: optional correction context recorded for reflection" },
      supersedes: { type: "string", description: "update: optional id of an older memory this update replaces" },
      agent_scope: { type: "string", description: "save/update: explicit agent-scope declaration/correction ('global' or '*' widens; other value narrows)" },
      workspace_scope: { type: "string", description: "save/update: explicit workspace-scope declaration/correction: a workspace_scope_id returned by the host, or a label ('global' or '*' widens; other value narrows)" },
      viewer_agent_scope: { type: "string", description: "search/get/update: caller's agent label for strictScope visibility (omit = unknown, fail-closed for explicit-labelled rows)" },
      viewer_workspace_scope: { type: "string", description: "search/get/update: caller's opaque workspace_scope_id (as returned by the host DTO) for strictScope visibility (omit = unknown, fail-closed for explicit-labelled rows)" }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: { type: "string", required: true },
          resultAction: { type: "string" },
          protocol: { type: "integer" },
          service: { type: "string" },
          operations: { type: "array", items: { type: "string" } },
          strictScope: { type: "boolean" },
          items: { type: "array", items: REMOTE_MEMORY_ITEM_SCHEMA },
          count: { type: "integer" },
          memory: REMOTE_MEMORY_ITEM_SCHEMA
        }
      },
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }]
    },
    async execute(args, exec) {
      const action = args.action;
      if (typeof action !== "string" || !REMOTE_OPERATIONS.includes(action)) {
        throw new Error("memory_remote: unsupported action");
      }
      assertRequiredArgs(action, args);
      if (typeof args.host_device_id !== "string" || args.host_device_id.trim() === "") {
        throw new Error("memory_remote: host_device_id is required");
      }
      const params = buildParams(action, args);
      let result;
      try {
        result = await callRemoteMneme({
          client,
          ctx,
          hostDeviceId: args.host_device_id,
          op: action,
          params,
          signal: exec?.signal
        });
      } catch (error) {
        if (error instanceof RemoteError) {
          throw new Error("memory_remote " + action + " failed [" + error.code + "]: " + error.message);
        }
        throw new Error("memory_remote " + action + " failed");
      }
      return shapeResult(action, result);
    }
  });
  // 与本地 memory_* 工具共用同一份无痕/子会话门控（#539）：在执行器最外层、任何
  // 参数校验与 openPluginStream 之前拦截命中 sessionGate 的会话。
  return applySessionGate(tool, () => sessionGate);
}

/**
 * 注册 memory_remote；返回注销函数。tools 是 ctx.tools 服务注册表。只在宿主确实
 * 提供 dsHarnessRemoteClient 服务时由 index.js 调用——普通用户的工具面不变。
 */
export function registerRemoteTool({ tools, client, ctx, sessionGate } = {}) {
  if (!tools || typeof tools.register !== "function") {
    throw new TypeError("registerRemoteTool requires a tools registry");
  }
  const tool = createRemoteMemoryTool({ client, ctx, sessionGate });
  const dispose = tools.register(tool);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    try {
      if (typeof dispose === "function") dispose();
    } catch { /* ignore */ }
  };
}
