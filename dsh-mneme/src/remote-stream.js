// DS Harness Remote 第三方插件流适配（第一版）。
//
// 远端 DSH 通过 ds-harness-remote 的加密插件流调用 Host 上的 mneme：读写的是
// Host 那一个 SQLite 记忆库，远端本地不落副本、不做双机同步。本模块不 import
// ds-harness-remote（运行时由宿主注入 dsHarnessRemote / dsHarnessRemoteClient
// 服务），只负责：
//   1. 字节流分帧：4 字节大端无符号长度 + UTF-8 JSON；
//   2. 请求/响应协议与 Host 侧处理（status / search / get / save / update）；
//   3. Client 侧一次请求的读写与取消（每次开一条流，finally 关闭）。
//
// 安全边界：只暴露 5 个白名单操作（不含 delete / forget / archive）；错误只回
// code + message，不回堆栈/本机路径；响应 DTO 裁剪内部字段（doc_path、Host 的
// workspace_scope 路径——workspace 维度改用不透明 workspace_scope_id）。注意：
// 适配器不对记忆正文（title/content/tags）做敏感信息扫描或脱敏，已存进正文的
// 密钥仍会原样发给远端。
import { createHash, randomUUID } from "node:crypto";
import { normalizeExplicitScope, workspaceLabelKey } from "./scope.js";

export const REMOTE_PACKAGE_NAME = "@modusensus/dsh-mneme";
export const REMOTE_STREAM_ENDPOINT = "mneme/memory";
export const REMOTE_PROTOCOL_VERSION = 1;
export const REMOTE_MAX_FRAME_BYTES = 1024 * 1024;
export const REMOTE_OPERATIONS = Object.freeze(["status", "search", "get", "save", "update"]);

const SAVE_TYPES = Object.freeze([
  "preference", "project", "decision", "history", "rejected_solution", "pitfall", "constraint"
]);
const SAVE_TYPE_SET = new Set(SAVE_TYPES);
const SEARCH_MODES = new Set(["auto", "keyword", "vector", "hybrid"]);
const MAX_REQUEST_ID_LENGTH = 128;
const MAX_SEARCH_LIMIT = 100;
const MAX_HOST_DEVICE_ID_LENGTH = 512;
const ENVELOPE_FIELDS = new Set(["v", "id", "op", "params"]);
const OP_FIELDS = Object.freeze({
  status: new Set([]),
  search: new Set(["query", "limit", "mode", "rerank", "occurred_from", "occurred_to", "viewer_scope"]),
  get: new Set(["id", "viewer_scope"]),
  save: new Set(["type", "title", "content", "tags", "importance", "sensitivity", "occurred_at", "agent_scope", "workspace_scope"]),
  update: new Set(["id", "title", "content", "type", "tags", "importance", "reason", "supersedes", "agent_scope", "workspace_scope", "viewer_scope"])
});
// toApiList 里允许出现在远端响应里的字段。doc_path 与 workspace_scope /
// workspace_scope_source 都是 Host 本机定位信息（后者是会话工作目录绝对路径），
// 不直接透出；工作区维度改由 workspace_scope_id（路径归一后的哈希）表达。
const REMOTE_MEMORY_FIELDS = Object.freeze([
  "id", "type", "title", "content", "tags", "importance", "source",
  "agent_scope", "agent_scope_source",
  "scope_decided_at", "sensitivity", "occurred_at", "created_at", "updated_at", "_score"
]);
// 不透明工作区标识：ws- + sha256(workspaceLabelKey(label)) 前 32 位十六进制。
const WORKSPACE_SCOPE_ID_PATTERN = /^ws-[0-9a-f]{32}$/;

export class RemoteError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RemoteError";
    this.code = code;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalidArgument(message) {
  return new RemoteError("INVALID_ARGUMENT", message);
}

function notFound() {
  return new RemoteError("NOT_FOUND", "memory not found");
}

function errorEnvelope(id, code, message) {
  return {
    v: REMOTE_PROTOCOL_VERSION,
    id,
    ok: false,
    error: { code, message }
  };
}

/** 把一条 JSON 值编成一帧：4 字节大端长度 + UTF-8 JSON。超过上限抛 FRAME_TOO_LARGE。 */
export function encodeRemoteFrame(value) {
  let json;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new RemoteError("BAD_FRAME", "value is not JSON-serializable");
  }
  if (typeof json !== "string") throw new RemoteError("BAD_FRAME", "value is not JSON-serializable");
  const payload = new TextEncoder().encode(json);
  if (payload.byteLength > REMOTE_MAX_FRAME_BYTES) {
    throw new RemoteError("FRAME_TOO_LARGE", "frame exceeds the maximum size");
  }
  const frame = new Uint8Array(4 + payload.byteLength);
  new DataView(frame.buffer, frame.byteOffset, 4).setUint32(0, payload.byteLength, false);
  frame.set(payload, 4);
  return frame;
}

/** 增量分帧解码器：接受任意切块的字节流，返回完整帧；半包留在缓冲区。 */
export class RemoteFrameDecoder {
  constructor(maxFrameBytes = REMOTE_MAX_FRAME_BYTES) {
    this.maxFrameBytes = maxFrameBytes;
    this.buffer = new Uint8Array(0);
    this.decoder = new TextDecoder("utf-8", { fatal: true });
  }

  get bufferedBytes() {
    return this.buffer.byteLength;
  }

  /** @returns {unknown[]} 本次新增的完整帧；帧畸形/超限时抛 RemoteError（缓冲已不可恢复）。 */
  push(chunk) {
    if (!(chunk instanceof Uint8Array)) throw new RemoteError("BAD_FRAME", "frame chunk must be bytes");
    if (chunk.byteLength === 0) return [];
    const merged = new Uint8Array(this.buffer.byteLength + chunk.byteLength);
    merged.set(this.buffer, 0);
    merged.set(chunk, this.buffer.byteLength);
    this.buffer = merged;
    const frames = [];
    for (;;) {
      if (this.buffer.byteLength < 4) break;
      const length = new DataView(this.buffer.buffer, this.buffer.byteOffset, 4).getUint32(0, false);
      if (length === 0) throw new RemoteError("BAD_FRAME", "empty frame is not allowed");
      if (length > this.maxFrameBytes) {
        throw new RemoteError("FRAME_TOO_LARGE", "frame exceeds the maximum size");
      }
      if (this.buffer.byteLength < 4 + length) break;
      const payload = this.buffer.subarray(4, 4 + length);
      const rest = this.buffer.subarray(4 + length);
      let text;
      try {
        text = this.decoder.decode(payload);
      } catch {
        throw new RemoteError("BAD_FRAME", "frame is not valid UTF-8");
      }
      let value;
      try {
        value = JSON.parse(text);
      } catch {
        throw new RemoteError("BAD_FRAME", "frame is not valid JSON");
      }
      this.buffer = rest;
      frames.push(value);
    }
    return frames;
  }
}

function requireNonEmptyString(value, name) {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidArgument(name + " must be a non-empty string");
  }
  return value.trim();
}

function optionalString(value, name) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalidArgument(name + " must be a string");
  return value;
}

function validateImportance(value) {
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    throw invalidArgument("importance must be an integer between 1 and 5");
  }
  return value;
}

function validateTags(value) {
  // 省略 tags 必须保持 undefined：saveWithDedupe 合并时用 memory.tags ?? existing.tags，
  // 默认成 [] 会把已有行的标签清空；只有显式传 [] 才表示清空。
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((tag) => typeof tag === "string")) {
    throw invalidArgument("tags must be an array of strings");
  }
  return value;
}

/** 由 workspace_scope 标签生成稳定、不可逆的远端标识（大小写与尾斜杠按本地比较键归一）。 */
export function workspaceScopeIdOf(label) {
  const key = workspaceLabelKey(label);
  if (key === null) return undefined;
  return "ws-" + createHash("sha256").update(key, "utf8").digest("hex").slice(0, 32);
}

function validateSearchLimit(value) {
  if (value === undefined) return 20;
  if (!Number.isInteger(value) || value < 1 || value > MAX_SEARCH_LIMIT) {
    throw invalidArgument("limit must be an integer between 1 and " + MAX_SEARCH_LIMIT);
  }
  return value;
}

/**
 * 解析调用方声明的“观察者范围”（viewer_scope）。Host 上远端调用没有本地会话
 * 身份，不能伪造会话 stamp；调用方要用 strictScope 可见性时显式声明自己是哪个
 * agent / workspace。workspace 维度不接受 Host 路径：只接受 DTO 返回的不透明
 * workspace_scope_id，由 Host 解析回真实标签后再走 isVisibleInScope。缺省或解析
 * 不到的维度按 null（未知）处理：strictScope 开启时按本地 isVisibleInScope 的
 * 口径 fail-closed——带 explicit 标注的该维记忆不可见。
 */
export function parseRemoteViewerScope(raw) {
  if (raw === undefined || raw === null) return { agent_scope: null, workspace_scope: null };
  if (!isPlainObject(raw)) throw invalidArgument("viewer_scope must be an object");
  for (const key of Object.keys(raw)) {
    if (key !== "agent_scope" && key !== "workspace_scope") {
      throw invalidArgument("unknown viewer_scope field");
    }
  }
  const out = { agent_scope: null, workspace_scope: null };
  for (const key of ["agent_scope", "workspace_scope"]) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") throw invalidArgument("viewer_scope." + key + " must be a string or null");
    const trimmed = value.trim();
    out[key] = trimmed === "" ? null : trimmed;
  }
  return out;
}

function toRemoteMemory(service, memory) {
  const dto = service.toApiList([memory])[0] ?? {};
  const out = {};
  for (const key of REMOTE_MEMORY_FIELDS) {
    if (dto[key] !== undefined) out[key] = dto[key];
  }
  const workspaceId = workspaceScopeIdOf(dto.workspace_scope ?? memory.workspace_scope);
  if (workspaceId !== undefined) out.workspace_scope_id = workspaceId;
  return out;
}

function knownWorkspaceLabels(service) {
  if (typeof service.listWorkspaces !== "function") return [];
  try {
    const rows = service.listWorkspaces();
    return Array.isArray(rows)
      ? rows.map((row) => row?.scope).filter((scope) => typeof scope === "string" && scope.trim() !== "")
      : [];
  } catch {
    return [];
  }
}

function resolveWorkspaceScopeId(service, id) {
  for (const label of knownWorkspaceLabels(service)) {
    if (workspaceScopeIdOf(label) === id) return label;
  }
  return null;
}

/** viewer_scope：workspace_scope 只收 workspace_scope_id；解析不到 → null（未知，fail-closed）。 */
function resolveViewerScope(service, raw) {
  const parsed = parseRemoteViewerScope(raw);
  if (parsed.workspace_scope === null) return parsed;
  if (!WORKSPACE_SCOPE_ID_PATTERN.test(parsed.workspace_scope)) {
    throw invalidArgument("viewer_scope.workspace_scope must be a workspace_scope_id returned by the host");
  }
  return {
    agent_scope: parsed.agent_scope,
    workspace_scope: resolveWorkspaceScopeId(service, parsed.workspace_scope)
  };
}

/**
 * 远端写入的 workspace_scope 声明：接受不透明 workspace_scope_id（解析回 Host
 * 真实标签再走现有 explicit 声明语义），也保留普通标签字符串（如 global / 自定义
 * 标签）的声明能力；看起来像 ws-<32hex> 但解析不到的 id 明确报错。
 */
function resolveWriteWorkspaceScope(service, raw) {
  if (raw === null || raw === undefined) return raw;
  if (typeof raw !== "string") throw invalidArgument("workspace_scope must be a string or null");
  const trimmed = raw.trim();
  if (WORKSPACE_SCOPE_ID_PATTERN.test(trimmed)) {
    const label = resolveWorkspaceScopeId(service, trimmed);
    if (label === null) throw invalidArgument("unknown workspace_scope_id");
    return label;
  }
  return raw;
}

function mapServiceError(error, logger, label) {
  if (error instanceof RemoteError) return error;
  try {
    logger?.warn?.("[dsh-mneme] remote " + label + " failed: " + String(error?.message ?? error));
  } catch { /* logger 自身故障不影响错误回执 */ }
  return new RemoteError("INTERNAL", "host operation failed");
}

/**
 * 构造 Host 侧 5 个操作的实现。业务全部走既有 service（不绕过 service 直接写库）：
 * search/get 复用可见性过滤与 strictScope 闸门；save 走 saveWithDedupe（去重、
 * 写入准入、镜像同步），update 走 service.update（镜像/审计/嵌入排队）。
 * 远端没有本地会话身份：save 不传 _sessionKey（写入准入无会话早退，与面板同口径），
 * 不伪造 host 会话 stamp；仅当请求显式给 agent_scope / workspace_scope 时按
 * explicit 声明落章。
 */
export function createRemoteOperations({ service, config = {}, logger = null } = {}) {
  if (!service || typeof service.searchMemories !== "function" || typeof service.saveWithDedupe !== "function"
    || typeof service.update !== "function" || typeof service.getById !== "function"
    || typeof service.isVisibleInScope !== "function" || typeof service.toApiList !== "function") {
    throw new TypeError("createRemoteOperations requires a mneme service");
  }
  const strictScope = config?.strictScope === true;
  const canSee = (row, viewer) => strictScope !== true || service.isVisibleInScope(row, viewer);

  return {
    status() {
      return {
        protocol: REMOTE_PROTOCOL_VERSION,
        service: "dsh-mneme",
        operations: [...REMOTE_OPERATIONS],
        strictScope
      };
    },

    async search(params) {
      const query = requireNonEmptyString(params.query, "query");
      const limit = validateSearchLimit(params.limit);
      const mode = params.mode === undefined ? "auto" : params.mode;
      if (typeof mode !== "string" || !SEARCH_MODES.has(mode)) {
        throw invalidArgument("mode must be one of auto, keyword, vector, hybrid");
      }
      const useRerank = params.rerank === undefined ? true : params.rerank;
      if (typeof useRerank !== "boolean") throw invalidArgument("rerank must be a boolean");
      const occurredFrom = optionalString(params.occurred_from, "occurred_from");
      const occurredTo = optionalString(params.occurred_to, "occurred_to");
      const viewer = resolveViewerScope(service, params.viewer_scope);
      let rows;
      try {
        rows = await service.searchMemories(query, {
          mode,
          topK: limit,
          useRerank,
          scope: viewer,
          // PR #860：远端搜索排除被取代行（本地搜索仍只降权）；过滤在各来源
          // 截断 topK 之前完成。
          excludeSuperseded: true,
          ...(occurredFrom !== null || occurredTo !== null ? { occurredFrom, occurredTo } : {})
        });
      } catch (error) {
        throw mapServiceError(error, logger, "search");
      }
      const items = (Array.isArray(rows) ? rows : []).map((row) => toRemoteMemory(service, row));
      return { items, count: items.length };
    },

    get(params) {
      const id = requireNonEmptyString(params.id, "id");
      const viewer = resolveViewerScope(service, params.viewer_scope);
      const row = service.getById(id);
      if (!row || row.forgotten === true || row.archived === true) throw notFound();
      if (!canSee(row, viewer)) throw notFound();
      return { memory: toRemoteMemory(service, row) };
    },

    save(params) {
      const type = requireNonEmptyString(params.type, "type");
      if (!SAVE_TYPE_SET.has(type)) {
        throw invalidArgument("type must be one of " + SAVE_TYPES.join(", "));
      }
      const title = requireNonEmptyString(params.title, "title");
      const content = requireNonEmptyString(params.content, "content");
      const importance = params.importance === undefined ? 3 : validateImportance(params.importance);
      const tags = validateTags(params.tags);
      const record = {
        type,
        title,
        content,
        importance,
        // 远端写下来的来源要能和工具（tool）/面板（panel）区分开，便于溯源。
        source: "remote"
      };
      // 省略 tags 时保持 undefined（合并保留已有标签）；显式 [] 才清空。
      if (tags !== undefined) record.tags = tags;
      if (params.sensitivity !== undefined) {
        if (typeof params.sensitivity !== "string") throw invalidArgument("sensitivity must be a string");
        record.sensitivity = params.sensitivity;
      }
      if (params.occurred_at !== undefined) {
        if (typeof params.occurred_at !== "string") throw invalidArgument("occurred_at must be a string");
        record.occurred_at = params.occurred_at;
      }
      for (const dim of ["agent_scope", "workspace_scope"]) {
        if (params[dim] === undefined) continue;
        const raw = params[dim];
        if (raw !== null && typeof raw !== "string") {
          throw invalidArgument(dim + " must be a string or null");
        }
        const declared = dim === "workspace_scope" ? resolveWriteWorkspaceScope(service, raw) : raw;
        record[dim] = normalizeExplicitScope(declared);
        record[dim + "_source"] = "explicit";
      }
      let result;
      try {
        // source/actor 显式传 remote：合并已有行时把来源归属覆盖为 remote，并把
        // scope 升级审计记到 remote（本地调用不传，保持原有 tool/panel 归属）。
        result = service.saveWithDedupe(record, { source: "remote", actor: "remote" });
      } catch (error) {
        throw mapServiceError(error, logger, "save");
      }
      if (result?.action === "denied") {
        const reason = typeof result.reason === "string" && result.reason ? result.reason : "denied";
        throw new RemoteError("WRITE_REJECTED", "write rejected (" + reason + ")");
      }
      if (!result?.memory) throw new RemoteError("INTERNAL", "save returned no memory");
      return { action: result.action, memory: toRemoteMemory(service, result.memory) };
    },

    update(params) {
      const id = requireNonEmptyString(params.id, "id");
      const viewer = resolveViewerScope(service, params.viewer_scope);
      const row = service.getById(id);
      if (!row || row.forgotten === true || row.archived === true) throw notFound();
      if (!canSee(row, viewer)) throw notFound();
      const patch = {};
      if (params.title !== undefined) patch.title = requireNonEmptyString(params.title, "title");
      if (params.content !== undefined) patch.content = requireNonEmptyString(params.content, "content");
      if (params.type !== undefined) {
        const type = requireNonEmptyString(params.type, "type");
        if (!SAVE_TYPE_SET.has(type)) {
          throw invalidArgument("type must be one of " + SAVE_TYPES.join(", "));
        }
        patch.type = type;
      }
      if (params.tags !== undefined) patch.tags = validateTags(params.tags);
      if (params.importance !== undefined) patch.importance = validateImportance(params.importance);
      if (params.agent_scope !== undefined) {
        if (params.agent_scope !== null && typeof params.agent_scope !== "string") {
          throw invalidArgument("agent_scope must be a string or null");
        }
        patch.agent_scope = params.agent_scope;
      }
      if (params.workspace_scope !== undefined) {
        if (params.workspace_scope !== null && typeof params.workspace_scope !== "string") {
          throw invalidArgument("workspace_scope must be a string or null");
        }
        patch.workspace_scope = resolveWriteWorkspaceScope(service, params.workspace_scope);
      }
      if (params.supersedes !== undefined) {
        const supersedes = requireNonEmptyString(params.supersedes, "supersedes");
        if (supersedes === id) throw invalidArgument("a memory cannot supersede itself");
        const target = service.getById(supersedes);
        if (!target || target.forgotten === true || target.archived === true || !canSee(target, viewer)) {
          throw new RemoteError("NOT_FOUND", "supersede target not found");
        }
        patch.supersedes = supersedes;
      }
      if (Object.keys(patch).length === 0) throw invalidArgument("no fields to update");
      let reason = null;
      if (params.reason !== undefined) {
        if (typeof params.reason !== "string") throw invalidArgument("reason must be a string");
        reason = params.reason.trim() || null;
      }
      // 远端更新同样把行的来源归属记为 remote；scope 变更审计 actor=remote。
      patch.source = "remote";
      let updated;
      try {
        updated = service.update(id, patch, { ...(reason ? { query: reason } : {}), actor: "remote" });
      } catch (error) {
        throw mapServiceError(error, logger, "update");
      }
      if (!updated) throw new RemoteError("INTERNAL", "update returned no memory");
      return { memory: toRemoteMemory(service, updated) };
    }
  };
}

function validateEnvelope(frame) {
  if (!isPlainObject(frame)) {
    return { fatal: errorEnvelope(null, "BAD_REQUEST", "frame must be a JSON object"), close: true };
  }
  const id = frame.id;
  const validId = (typeof id === "string" && id.length > 0 && id.length <= MAX_REQUEST_ID_LENGTH)
    || (Number.isSafeInteger(id) && id >= 0);
  if (!validId) {
    return { fatal: errorEnvelope(null, "BAD_REQUEST", "request id must be a non-empty string or non-negative integer"), close: true };
  }
  for (const key of Object.keys(frame)) {
    if (!ENVELOPE_FIELDS.has(key)) {
      return { fatal: errorEnvelope(id, "BAD_REQUEST", "unknown envelope field"), close: false };
    }
  }
  const version = frame.v === undefined ? REMOTE_PROTOCOL_VERSION : frame.v;
  if (version !== REMOTE_PROTOCOL_VERSION) {
    return { fatal: errorEnvelope(id, "UNSUPPORTED_VERSION", "unsupported protocol version"), close: false };
  }
  const op = frame.op;
  if (typeof op !== "string" || !REMOTE_OPERATIONS.includes(op)) {
    return { fatal: errorEnvelope(id, "UNKNOWN_OP", "unsupported operation"), close: false };
  }
  const params = frame.params === undefined ? {} : frame.params;
  if (!isPlainObject(params)) {
    return { fatal: errorEnvelope(id, "BAD_REQUEST", "params must be an object"), close: false };
  }
  for (const key of Object.keys(params)) {
    if (!OP_FIELDS[op].has(key)) {
      return { fatal: errorEnvelope(id, "INVALID_ARGUMENT", "unknown parameter for operation"), close: false };
    }
  }
  return { id, op, params };
}

/**
 * Host 侧插件流处理函数（传给 dsHarnessRemote.registerPluginStream）。
 * 逐帧读取、逐帧响应；读循环本身是背压——处理完一帧并写回响应前不会消费下一帧，
 * 对端写入按读取进度推进。读到 null、stream.signal 中止、畸形帧/超限帧、或
 * 响应写失败时退出并在 finally 关闭流。解析失败会回一帧错误再关闭（分帧已失步，
 * 不再猜边界）。禁止自动重发：协议里没有任何重试逻辑。
 */
export function createRemoteStreamHandler({ service, config = {}, logger = null } = {}) {
  const ops = createRemoteOperations({ service, config, logger });

  async function dispatchFrame(frame) {
    const checked = validateEnvelope(frame);
    if (checked.fatal) return { body: checked.fatal, close: checked.close };
    const { id, op, params } = checked;
    try {
      const result = await ops[op](params);
      return { body: { v: REMOTE_PROTOCOL_VERSION, id, ok: true, result }, close: false };
    } catch (error) {
      if (error instanceof RemoteError) {
        return { body: errorEnvelope(id, error.code, error.message), close: false };
      }
      try {
        logger?.warn?.("[dsh-mneme] remote " + op + " failed: " + String(error?.message ?? error));
      } catch { /* ignore */ }
      return { body: errorEnvelope(id, "INTERNAL", "host operation failed"), close: false };
    }
  }

  return async function handleRemotePluginStream(stream) {
    if (!stream || typeof stream.read !== "function" || typeof stream.write !== "function") return;
    const signal = stream.signal;
    if (signal?.aborted) {
      try { stream.close?.(); } catch { /* ignore */ }
      return;
    }
    const onAbort = () => {
      try { stream.close?.(); } catch { /* ignore */ }
    };
    try { signal?.addEventListener?.("abort", onAbort, { once: true }); } catch { /* ignore */ }
    const decoder = new RemoteFrameDecoder(REMOTE_MAX_FRAME_BYTES);
    const writeValue = async (value) => {
      await stream.write(encodeRemoteFrame(value));
    };
    try {
      for (;;) {
        if (signal?.aborted) break;
        let chunk;
        try {
          chunk = await stream.read();
        } catch {
          break;
        }
        if (chunk === null) break;
        let frames;
        try {
          frames = decoder.push(chunk);
        } catch (error) {
          const code = error instanceof RemoteError ? error.code : "BAD_FRAME";
          const message = error instanceof RemoteError ? error.message : "invalid frame";
          try { await writeValue(errorEnvelope(null, code, message)); } catch { /* peer gone */ }
          return;
        }
        for (const frame of frames) {
          if (signal?.aborted) return;
          const { body, close } = await dispatchFrame(frame);
          if (signal?.aborted) return;
          try {
            await writeValue(body);
          } catch (error) {
            // 响应本身超过帧上限时，退回一帧小错误，避免对端干等。
            if (error instanceof RemoteError && error.code === "FRAME_TOO_LARGE") {
              try {
                await writeValue(errorEnvelope(body?.id ?? null, "RESPONSE_TOO_LARGE", "response exceeds the maximum size"));
              } catch { /* peer gone */ }
            }
            return;
          }
          if (close) return;
        }
      }
    } catch (error) {
      try {
        logger?.warn?.("[dsh-mneme] remote stream error: " + String(error?.message ?? error));
      } catch { /* ignore */ }
    } finally {
      try { signal?.removeEventListener?.("abort", onAbort); } catch { /* ignore */ }
      try { stream.close?.(); } catch { /* ignore */ }
    }
  };
}

/** 远端调用必须显式给目标 Host 的 device id；空白/带首尾空格一律拒绝。 */
export function validateRemoteHostDeviceId(raw) {
  if (typeof raw !== "string") {
    throw invalidArgument("host_device_id is required");
  }
  const id = raw.trim();
  if (id === "" || id !== raw || id.length > MAX_HOST_DEVICE_ID_LENGTH) {
    throw invalidArgument("host_device_id must be a non-empty device id without surrounding whitespace");
  }
  return id;
}

/**
 * Client 侧一次远端请求：每次调用新开一条插件流，发一帧请求、等一帧响应，
 * finally 关闭流。必须显式传 hostDeviceId；绝不回退到当前选中设备/通用 RPC/
 * 其他传输。失败不自动重试（未确认写入可能已在 Host 落库，重发可能重复写入）。
 */
export async function callRemoteMneme({ client, ctx, hostDeviceId, op, params, signal } = {}) {
  if (!client || typeof client.openPluginStream !== "function") {
    throw new RemoteError(
      "REMOTE_UPGRADE_REQUIRED",
      "ds-harness-remote plugin streams are unavailable; upgrade ds-harness-remote on this device"
    );
  }
  const deviceId = validateRemoteHostDeviceId(hostDeviceId);
  if (typeof op !== "string" || !REMOTE_OPERATIONS.includes(op)) {
    throw invalidArgument("unsupported operation");
  }
  if (params !== undefined && !isPlainObject(params)) throw invalidArgument("params must be an object");
  if (signal?.aborted) throw new RemoteError("CANCELLED", "remote request cancelled");

  let stream;
  try {
    stream = await client.openPluginStream(ctx, deviceId, REMOTE_PACKAGE_NAME, REMOTE_STREAM_ENDPOINT, signal);
  } catch (error) {
    if (signal?.aborted) throw new RemoteError("CANCELLED", "remote request cancelled");
    // 原错误可能带 Host 细节，不回给远端，只给通用可行动提示。
    throw new RemoteError(
      "REMOTE_UNAVAILABLE",
      "could not open a plugin stream to the target host: it may be offline, not authorized, or running an older ds-harness-remote without plugin-stream support (upgrade ds-harness-remote on both devices and grant @modusensus/dsh-mneme · stream mneme/memory on the host)"
    );
  }
  const requestId = "mneme-" + randomUUID();
  try {
    const decoder = new RemoteFrameDecoder(REMOTE_MAX_FRAME_BYTES);
    await stream.write(encodeRemoteFrame({
      v: REMOTE_PROTOCOL_VERSION,
      id: requestId,
      op,
      params: params ?? {}
    }));
    for (;;) {
      if (signal?.aborted) throw new RemoteError("CANCELLED", "remote request cancelled");
      const chunk = await stream.read();
      if (chunk === null) {
        if (signal?.aborted) throw new RemoteError("CANCELLED", "remote request cancelled");
        throw new RemoteError("STREAM_CLOSED", "remote stream closed before a response was received");
      }
      let frames;
      try {
        frames = decoder.push(chunk);
      } catch (error) {
        throw error instanceof RemoteError ? error : new RemoteError("BAD_FRAME", "invalid response frame");
      }
      for (const frame of frames) {
        if (!isPlainObject(frame)) throw new RemoteError("BAD_FRAME", "invalid response frame");
        if (frame.id !== requestId) throw new RemoteError("BAD_RESPONSE", "response id mismatch");
        if (frame.ok === true) return frame.result;
        if (frame.ok === false) {
          const code = typeof frame.error?.code === "string" && frame.error.code ? frame.error.code : "REMOTE_ERROR";
          const message = typeof frame.error?.message === "string" && frame.error.message ? frame.error.message : "remote operation failed";
          throw new RemoteError(code, message);
        }
        throw new RemoteError("BAD_RESPONSE", "invalid response envelope");
      }
    }
  } catch (error) {
    if (signal?.aborted) throw new RemoteError("CANCELLED", "remote request cancelled");
    if (error instanceof RemoteError) throw error;
    const message = String(error?.message ?? error ?? "");
    if (/plugin stream unavailable/i.test(message)) {
      throw new RemoteError("REMOTE_UNAVAILABLE", "remote plugin stream closed or unavailable");
    }
    throw new RemoteError("REMOTE_UNAVAILABLE", "remote memory request failed");
  } finally {
    try { stream.close?.(); } catch { /* ignore */ }
  }
}
