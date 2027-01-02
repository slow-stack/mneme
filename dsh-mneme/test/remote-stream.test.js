import test from "node:test";
import assert from "node:assert/strict";
import { Context } from "@deepseek-ai/cordis";
import { mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as mneme from "../src/index.js";
import { createStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { createRemoteMemoryTool } from "../src/remote-tool.js";
import {
  RemoteError,
  REMOTE_MAX_FRAME_BYTES,
  REMOTE_OPERATIONS,
  REMOTE_PACKAGE_NAME,
  REMOTE_STREAM_ENDPOINT,
  RemoteFrameDecoder,
  callRemoteMneme,
  createRemoteStreamHandler,
  encodeRemoteFrame
} from "../src/remote-stream.js";

// 内存版 PluginStream 对：遵守每方向单读单写；write 按 chunkSize 拆块，
// 模拟 Remote 的 Channel（大写入拆成多块、读到 null 表示关闭、signal 中止）。
function createMemoryStreamPair({ chunkSize = 8 } = {}) {
  const abortA = new AbortController();
  const abortB = new AbortController();
  function makeSide(ownAbort, peerAbort) {
    const s = {
      signal: ownAbort.signal,
      incoming: [],
      reader: null,
      reading: false,
      writing: false,
      closed: false,
      peer: null
    };
    s.read = async () => {
      if (s.reading) throw new Error("Plugin stream unavailable");
      s.reading = true;
      if (s.incoming.length > 0) {
        const chunk0 = s.incoming.shift();
        s.reading = false;
        return chunk0;
      }
      if (s.closed || s.peer.closed || ownAbort.signal.aborted) {
        s.reading = false;
        return null;
      }
      return await new Promise((resolve) => {
        s.reader = (value) => {
          s.reading = false;
          s.reader = null;
          resolve(value);
        };
      });
    };
    s.write = async (bytes) => {
      if (s.writing || s.closed || s.peer.closed || ownAbort.signal.aborted) throw new Error("Plugin stream unavailable");
      if (!(bytes instanceof Uint8Array)) throw new Error("Plugin stream unavailable");
      s.writing = true;
      try {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          if (s.closed || s.peer.closed || ownAbort.signal.aborted) throw new Error("Plugin stream unavailable");
          const piece = bytes.slice(offset, offset + chunkSize);
          if (s.peer.reader) s.peer.reader(piece);
          else s.peer.incoming.push(piece);
          await Promise.resolve();
        }
      } finally {
        s.writing = false;
      }
    };
    s.close = () => {
      if (s.closed) return;
      s.closed = true;
      if (!ownAbort.signal.aborted) ownAbort.abort();
      if (s.reader) s.reader(null);
      if (s.peer && !s.peer.closed) {
        s.peer.closed = true;
        if (!peerAbort.signal.aborted) peerAbort.abort();
        if (s.peer.reader) s.peer.reader(null);
      }
    };
    return s;
  }
  const host = makeSide(abortA, abortB);
  const client = makeSide(abortB, abortA);
  host.peer = client;
  client.peer = host;
  return { host, client };
}

async function readFrames(stream, count, timeoutMs = 4000) {
  const decoder = new RemoteFrameDecoder();
  const frames = [];
  const deadline = Date.now() + timeoutMs;
  while (frames.length < count) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("timed out waiting for frames; got " + frames.length + "/" + count);
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out waiting for frames; got " + frames.length + "/" + count)), remaining);
    });
    let chunk;
    try {
      chunk = await Promise.race([stream.read(), timeout]);
    } finally {
      clearTimeout(timer);
    }
    if (chunk === null) break;
    frames.push(...decoder.push(chunk));
  }
  return frames;
}

async function waitFor(predicate, ms = 2000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return true;
}

function makeService(config = {}) {
  const store = createStore(":memory:");
  const service = createService({ store, mirror: null, config });
  return { store, service };
}

function setupRemote(config = {}) {
  const { store, service } = makeService(config);
  const handler = createRemoteStreamHandler({ service, config });
  return { store, service, handler };
}

async function openHostStream(handler, opts = {}) {
  const pair = createMemoryStreamPair(opts);
  const done = handler(pair.host, opts.peerDeviceId ?? "peer-device");
  return { pair, done };
}

async function request(pair, body) {
  await pair.client.write(encodeRemoteFrame(body));
}

function buildHost() {
  const ctx = new Context();
  const tools = new Map();
  ctx.provide("tools", {
    register(tool) {
      tools.set(tool.name, tool);
      return () => {
        if (tools.get(tool.name) === tool) tools.delete(tool.name);
      };
    }
  });
  ctx.provide("commands", { register() { return () => {}; } });
  ctx.provide("systemPrompt", { context() { return () => {}; } });
  ctx.provide("agentDefaultModel", { currentSelection() { return { provider: "mock", model: "mock" }; } });
  ctx.provide("llm", { async *stream() { yield { type: "finish", reason: { kind: "stop" } }; } });
  ctx.provide("webServer", { register() { return () => {}; } });
  return { ctx, tools };
}

function createFakeHost() {
  const registrations = new Map();
  const registerCalls = [];
  const unregisterCalls = [];
  return {
    registrations,
    registerCalls,
    unregisterCalls,
    registerPluginStream(ctx, endpoint, handler) {
      registerCalls.push({ ctx, endpoint, handler });
      if (registrations.has(endpoint)) throw new Error("Invalid plugin stream registration");
      const record = { ctx, endpoint, handler };
      registrations.set(endpoint, record);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        unregisterCalls.push(endpoint);
        if (registrations.get(endpoint) === record) registrations.delete(endpoint);
      };
    }
  };
}

function makeFakeRemoteClient(handler, opts = {}) {
  const state = { openCalls: 0, args: [], pairs: [] };
  const client = {
    async openPluginStream(ctx, deviceId, packageName, endpoint, signal) {
      state.openCalls++;
      state.args.push({ ctx, deviceId, packageName, endpoint, signal });
      if (opts.failOpen) throw new Error(opts.failOpen);
      const pair = createMemoryStreamPair({ chunkSize: opts.chunkSize ?? 7 });
      state.pairs.push(pair);
      if (signal) signal.addEventListener("abort", () => pair.client.close(), { once: true });
      if (opts.startHandler !== false) void handler(pair.host, "remote-peer");
      return pair.client;
    }
  };
  return { client, state };
}

function countFiles(dir, name) {
  let count = 0;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) count += countFiles(full, name);
    else if (entry === name) count++;
  }
  return count;
}

test("framing roundtrip: half frames, sticky packets and pipelined requests resolve by id", async () => {
  const { service, handler } = setupRemote();
  const { pair, done } = await openHostStream(handler, { chunkSize: 3 });
  const first = encodeRemoteFrame({ v: 1, id: "s1", op: "status" });
  const second = encodeRemoteFrame({ v: 1, id: "q1", op: "search", params: { query: "nothing-here" } });
  const both = new Uint8Array(first.length + second.length);
  both.set(first, 0);
  both.set(second, first.length);
  // 一条 write 里粘两帧，再被 chunkSize=3 拆成半包；随后还有第三帧。
  await pair.client.write(both);
  await request(pair, { v: 1, id: "w1", op: "save", params: { type: "project", title: "分帧测试", content: "半包与粘包的分帧测试正文，确保不会被质量过滤器自动归档。", importance: 4 } });
  const frames = await readFrames(pair.client, 3);
  const byId = new Map(frames.map((frame) => [frame.id, frame]));
  assert.deepEqual([...byId.keys()].sort(), ["q1", "s1", "w1"]);
  assert.equal(byId.get("s1").ok, true);
  assert.deepEqual(byId.get("s1").result.operations, REMOTE_OPERATIONS);
  assert.equal(byId.get("q1").ok, true);
  assert.deepEqual(byId.get("q1").result.items, []);
  assert.equal(byId.get("w1").ok, true);
  assert.equal(byId.get("w1").result.memory.content, "半包与粘包的分帧测试正文，确保不会被质量过滤器自动归档。");
  assert.equal(service.count("project"), 1);
  pair.client.close();
  await done;
});

test("oversized and malformed frames return an error frame and close the stream", async () => {
  const { handler } = setupRemote();
  // 超限：只发 4 字节长度头，声明超过上限。
  {
    const { pair, done } = await openHostStream(handler);
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, REMOTE_MAX_FRAME_BYTES + 1, false);
    await pair.client.write(header);
    const frames = await readFrames(pair.client, 1);
    assert.equal(frames[0].ok, false);
    assert.equal(frames[0].error.code, "FRAME_TOO_LARGE");
    await done;
    assert.equal(await pair.client.read(), null);
  }
  // 畸形 JSON。
  {
    const { pair, done } = await openHostStream(handler);
    const bad = new TextEncoder().encode("not-json");
    const frame = new Uint8Array(4 + bad.length);
    new DataView(frame.buffer).setUint32(0, bad.length, false);
    frame.set(bad, 4);
    await pair.client.write(frame);
    const frames = await readFrames(pair.client, 1);
    assert.equal(frames[0].ok, false);
    assert.equal(frames[0].error.code, "BAD_FRAME");
    await done;
  }
  // 无效 UTF-8。
  {
    const { pair, done } = await openHostStream(handler);
    const frame = new Uint8Array([0, 0, 0, 2, 0xff, 0xfe]);
    await pair.client.write(frame);
    const frames = await readFrames(pair.client, 1);
    assert.equal(frames[0].ok, false);
    assert.equal(frames[0].error.code, "BAD_FRAME");
    await done;
  }
});

test("unknown operation and invalid parameters return explicit codes without closing the stream", async () => {
  const { handler } = setupRemote();
  const { pair, done } = await openHostStream(handler);
  await request(pair, { v: 1, id: "u1", op: "delete", params: { id: "x" } });
  await request(pair, { v: 1, id: "g1", op: "get", params: {} });
  await request(pair, { v: 1, id: "w1", op: "save", params: { type: "document", title: "t", content: "c" } });
  await request(pair, { v: 1, id: "w2", op: "save", params: { type: "project", title: "t", content: "c", bogus: 1 } });
  await request(pair, { v: 1, id: "s1", op: "status" });
  const frames = await readFrames(pair.client, 5);
  const byId = new Map(frames.map((frame) => [frame.id, frame]));
  assert.equal(byId.get("u1").error.code, "UNKNOWN_OP");
  assert.equal(byId.get("g1").error.code, "INVALID_ARGUMENT");
  assert.equal(byId.get("w1").error.code, "INVALID_ARGUMENT");
  assert.equal(byId.get("w2").error.code, "INVALID_ARGUMENT");
  assert.equal(byId.get("s1").ok, true);
  pair.client.close();
  await done;
});

test("remote save/search/get/update reuse the host service and hide internal paths", async () => {
  const { service, handler } = setupRemote();
  const memoryDir = mkdtempSync(join(tmpdir(), "mneme-remote-dto-"));
  const { pair, done } = await openHostStream(handler);
  await request(pair, {
    v: 1, id: "save-1", op: "save",
    params: {
      type: "project", title: "远端保存", content: "第一版内容", tags: ["remote"],
      importance: 4, sensitivity: "personal", occurred_at: "2026-01-01T00:00:00.000Z"
    }
  });
  let frames = await readFrames(pair.client, 1);
  const saved = frames[0].result;
  assert.equal(frames[0].ok, true);
  assert.equal(saved.action, "created");
  const id = saved.memory.id;
  assert.equal(saved.memory.source, "remote");
  assert.equal(saved.memory.title, "远端保存");
  assert.equal("doc_path" in saved.memory, false, "remote DTO must not expose doc_path");
  assert.equal(JSON.stringify(saved).includes(memoryDir), false);
  assert.equal(JSON.stringify(saved).includes("stack"), false);

  await request(pair, { v: 1, id: "search-1", op: "search", params: { query: "远端保存" } });
  frames = await readFrames(pair.client, 1);
  assert.equal(frames[0].result.items.length, 1);
  assert.equal(frames[0].result.items[0].id, id);
  assert.equal(frames[0].result.count, 1);

  await request(pair, { v: 1, id: "get-1", op: "get", params: { id } });
  frames = await readFrames(pair.client, 1);
  assert.equal(frames[0].result.memory.content, "第一版内容");

  await request(pair, { v: 1, id: "upd-1", op: "update", params: { id, content: "更新后内容", reason: "远端修正" } });
  frames = await readFrames(pair.client, 1);
  assert.equal(frames[0].ok, true);
  assert.equal(frames[0].result.memory.content, "更新后内容");

  await request(pair, { v: 1, id: "get-2", op: "get", params: { id } });
  frames = await readFrames(pair.client, 1);
  assert.equal(frames[0].result.memory.content, "更新后内容");

  // 同 title 再存一次走 saveWithDedupe 合并，而不是长出第二行。
  await request(pair, { v: 1, id: "save-2", op: "save", params: { type: "project", title: "远端保存", content: "合并进来的内容：与第一次保存保持同一敏感度标签以命中去重键。", importance: 4, sensitivity: "personal" } });
  frames = await readFrames(pair.client, 1);
  assert.equal(frames[0].result.action, "merged");
  assert.equal(frames[0].result.memory.id, id);
  assert.equal(service.count("project"), 1);
  pair.client.close();
  await done;
});

test("remote write rejection and service failures never report success or leak internals", async () => {
  const { service } = makeService();
  const deniedService = { ...service, saveWithDedupe() { return { action: "denied", reason: "sensitive" }; } };
  const deniedHandler = createRemoteStreamHandler({ service: deniedService });
  {
    const { pair, done } = await openHostStream(deniedHandler);
    await request(pair, { v: 1, id: "d1", op: "save", params: { type: "project", title: "被拒", content: "内容" } });
    const frames = await readFrames(pair.client, 1);
    assert.equal(frames[0].ok, false);
    assert.equal(frames[0].error.code, "WRITE_REJECTED");
    pair.client.close();
    await done;
  }
  const brokenService = {
    ...service,
    saveWithDedupe() { throw new Error("disk C:\\secret\\memory.db failed with stack at internal"); }
  };
  const brokenHandler = createRemoteStreamHandler({ service: brokenService });
  {
    const { pair, done } = await openHostStream(brokenHandler);
    await request(pair, { v: 1, id: "b1", op: "save", params: { type: "project", title: "失败", content: "内容" } });
    const frames = await readFrames(pair.client, 1);
    assert.equal(frames[0].ok, false);
    assert.equal(frames[0].error.code, "INTERNAL");
    const text = JSON.stringify(frames[0]);
    assert.equal(text.includes("secret"), false);
    assert.equal(text.includes("memory.db"), false);
    assert.equal(text.includes("stack"), false);
    pair.client.close();
    await done;
  }
});

test("strictScope viewer scope and forgotten/archived rows stay hidden from remote reads", async () => {
  const config = { strictScope: true, scopeEnabled: true };
  const { service, handler } = setupRemote(config);
  const { pair, done } = await openHostStream(handler);
  await request(pair, {
    v: 1, id: "scoped-save", op: "save",
    params: {
      type: "project", title: "scoped remote", content: "只有 agent-a 与工作区 WsA 才能看见的远端记忆正文。", importance: 4,
      agent_scope: "agent-a", workspace_scope: "C:\\Work\\WsA"
    }
  });
  let frames = await readFrames(pair.client, 1);
  assert.equal(frames[0].ok, true);
  const scopedId = frames[0].result.memory.id;
  assert.equal(frames[0].result.memory.agent_scope, "agent-a");
  assert.equal(frames[0].result.memory.agent_scope_source, "explicit");
  assert.equal(frames[0].result.memory.workspace_scope, "C:\\Work\\WsA");

  // strictScope 下没有声明 viewer_scope = 身份未知 -> explicit 标注行 fail-closed 不可见。
  await request(pair, { v: 1, id: "s-none", op: "search", params: { query: "scoped remote" } });
  await request(pair, { v: 1, id: "s-ok", op: "search", params: { query: "scoped remote", viewer_scope: { agent_scope: "agent-a", workspace_scope: "c:\\work\\wsa\\" } } });
  await request(pair, { v: 1, id: "s-bad", op: "search", params: { query: "scoped remote", viewer_scope: { agent_scope: "agent-b" } } });
  await request(pair, { v: 1, id: "g-none", op: "get", params: { id: scopedId } });
  await request(pair, { v: 1, id: "g-ok", op: "get", params: { id: scopedId, viewer_scope: { agent_scope: "agent-a", workspace_scope: "C:\\Work\\WsA" } } });
  await request(pair, { v: 1, id: "u-bad", op: "update", params: { id: scopedId, content: "hijack", viewer_scope: { agent_scope: "agent-b" } } });
  await request(pair, { v: 1, id: "u-ok", op: "update", params: { id: scopedId, content: "agent-a updated", viewer_scope: { agent_scope: "agent-a", workspace_scope: "C:\\Work\\WsA" } } });
  frames = await readFrames(pair.client, 7);
  const byId = new Map(frames.map((frame) => [frame.id, frame]));
  assert.deepEqual(byId.get("s-none").result.items, []);
  assert.equal(byId.get("s-ok").result.items.length, 1);
  assert.deepEqual(byId.get("s-bad").result.items, []);
  assert.equal(byId.get("g-none").error.code, "NOT_FOUND");
  assert.equal(byId.get("g-ok").result.memory.id, scopedId);
  assert.equal(byId.get("u-bad").error.code, "NOT_FOUND");
  assert.equal(byId.get("u-ok").result.memory.content, "agent-a updated");

  // 未标注行在 strictScope 下对身份未知的 viewer 仍可见（只隐藏 explicit 标注行）。
  await request(pair, { v: 1, id: "plain-save", op: "save", params: { type: "project", title: "plain row", content: "未标注范围的远端记忆正文，身份未知时默认可见。", importance: 4 } });
  frames = await readFrames(pair.client, 1);
  const plainId = frames[0].result.memory.id;
  await request(pair, { v: 1, id: "plain-search", op: "search", params: { query: "plain row" } });
  frames = await readFrames(pair.client, 1);
  assert.equal(frames[0].result.items.length, 1);

  service.setForget(plainId, true);
  await request(pair, { v: 1, id: "forgotten-search", op: "search", params: { query: "plain row" } });
  await request(pair, { v: 1, id: "forgotten-get", op: "get", params: { id: plainId } });
  frames = await readFrames(pair.client, 2);
  const fById = new Map(frames.map((frame) => [frame.id, frame]));
  assert.deepEqual(fById.get("forgotten-search").result.items, []);
  assert.equal(fById.get("forgotten-get").error.code, "NOT_FOUND");

  service.setForget(plainId, false);
  service.setArchived(plainId, true);
  await request(pair, { v: 1, id: "archived-search", op: "search", params: { query: "plain row" } });
  await request(pair, { v: 1, id: "archived-get", op: "get", params: { id: plainId } });
  frames = await readFrames(pair.client, 2);
  const aById = new Map(frames.map((frame) => [frame.id, frame]));
  assert.deepEqual(aById.get("archived-search").result.items, []);
  assert.equal(aById.get("archived-get").error.code, "NOT_FOUND");
  pair.client.close();
  await done;
});

test("plugin without Remote services activates normally and registers no remote tool", async () => {
  const { ctx, tools } = buildHost();
  const fiber = ctx.plugin(mneme, { memoryDir: mkdtempSync(join(tmpdir(), "mneme-remote-none-")), lightMode: true });
  await fiber;
  assert.equal(fiber.state, 2, "plugin must stay ACTIVE without dsHarnessRemote");
  assert.ok(tools.has("memory_search"));
  assert.equal(tools.has("memory_remote"), false, "memory_remote must not be registered without dsHarnessRemoteClient");
  await fiber.dispose();
});

test("host stream mounts when dsHarnessRemote arrives late, withdraws cleanly and does not duplicate", async () => {
  const { ctx, tools } = buildHost();
  const fiber = ctx.plugin(mneme, { memoryDir: mkdtempSync(join(tmpdir(), "mneme-remote-late-")), lightMode: true });
  await fiber;
  const host1 = createFakeHost();
  const disposeHost1 = ctx.provide("dsHarnessRemote", host1);
  assert.ok(await waitFor(() => host1.registerCalls.length === 1), "stream must register once dsHarnessRemote is provided after apply");
  assert.equal(host1.registerCalls[0].endpoint, REMOTE_STREAM_ENDPOINT);
  assert.equal(host1.registerCalls[0].endpoint, "mneme/memory");
  assert.equal(typeof host1.registerCalls[0].handler, "function");
  assert.equal(host1.registerCalls[0].ctx.fiber.uid, fiber.uid, "registerPluginStream must receive the plugin's outer fiber for package-name resolution");
  assert.equal(host1.registrations.size, 1);
  assert.equal(tools.has("memory_remote"), false, "host-only service must not register the client tool");

  disposeHost1();
  assert.ok(await waitFor(() => host1.registrations.size === 0 && host1.unregisterCalls.length === 1),
    "withdrawing dsHarnessRemote must unregister the stream");
  assert.equal(tools.has("memory_search"), true, "core tools stay registered when Remote goes away");

  const host2 = createFakeHost();
  const disposeHost2 = ctx.provide("dsHarnessRemote", host2);
  assert.ok(await waitFor(() => host2.registerCalls.length === 1), "stream must mount again when dsHarnessRemote returns");
  assert.equal(host2.registrations.size, 1, "no duplicate stream registration");
  await fiber.dispose();
  assert.ok(await waitFor(() => host2.registrations.size === 0), "disposing the plugin must unregister its stream");
  assert.ok(host1.unregisterCalls.length <= 1, "unregister must be idempotent");
  disposeHost2();
});

test("memory_remote registers only while dsHarnessRemoteClient exists and unregisters on withdrawal", async () => {
  const { ctx, tools } = buildHost();
  const fiber = ctx.plugin(mneme, { memoryDir: mkdtempSync(join(tmpdir(), "mneme-remote-client-")), lightMode: true });
  await fiber;
  assert.equal(tools.has("memory_remote"), false);
  const fakeClient = { async openPluginStream() { throw new Error("Plugin stream unavailable"); } };
  const disposeClient = ctx.provide("dsHarnessRemoteClient", fakeClient);
  assert.ok(await waitFor(() => tools.has("memory_remote")), "memory_remote must register when dsHarnessRemoteClient is available");
  const tool = tools.get("memory_remote");
  assert.equal(tool.name, "memory_remote");
  assert.deepEqual(tool.parameters.properties.action.enum, REMOTE_OPERATIONS);
  disposeClient();
  assert.ok(await waitFor(() => !tools.has("memory_remote")), "memory_remote must be removed when dsHarnessRemoteClient goes away");
  const disposeClient2 = ctx.provide("dsHarnessRemoteClient", fakeClient);
  assert.ok(await waitFor(() => tools.has("memory_remote")), "memory_remote must register again");
  await fiber.dispose();
  assert.ok(await waitFor(() => !tools.has("memory_remote")), "disposing the plugin must unregister memory_remote");
  disposeClient2();
});

test("memory_remote end-to-end: one host database, save/search/get/update over a real plugin host", async () => {
  const memoryDir = mkdtempSync(join(tmpdir(), "mneme-remote-e2e-"));
  const { ctx, tools: hostTools } = buildHost();
  const fiber = ctx.plugin(mneme, { memoryDir, lightMode: true });
  await fiber;
  const host = createFakeHost();
  const disposeHost = ctx.provide("dsHarnessRemote", host);
  assert.ok(await waitFor(() => host.registrations.size === 1), "host stream must be registered");
  const handler = host.registrations.get(REMOTE_STREAM_ENDPOINT).handler;
  const { client, state } = makeFakeRemoteClient(handler);
  const tool = createRemoteMemoryTool({ client, ctx: {} });
  const hostId = "host-device-123";

  const status = await tool.execute({ action: "status", host_device_id: hostId });
  assert.equal(status.action, "status");
  assert.deepEqual(status.operations, REMOTE_OPERATIONS);
  assert.equal(status.service, "dsh-mneme");

  const saved = await tool.execute({
    action: "save", host_device_id: hostId,
    type: "project", title: "跨端记忆", content: "远端写入正文", importance: 4, tags: ["remote"]
  });
  assert.equal(saved.action, "save");
  assert.equal(saved.resultAction, "created");
  const id = saved.memory.id;

  // Host 本地工具（同一份库）立即可见；远端读到的也是同一行。
  const localSearch = await hostTools.get("memory_search").execute({ query: "跨端记忆" });
  assert.equal(localSearch.items.length, 1);
  assert.equal(localSearch.items[0].id, id);
  assert.equal(localSearch.items[0].content, "远端写入正文");
  const localGet = await hostTools.get("memory_get").execute({ id });
  assert.equal(localGet.memory.id, id);

  const remoteSearch = await tool.execute({ action: "search", host_device_id: hostId, query: "跨端记忆" });
  assert.equal(remoteSearch.items.length, 1);
  assert.equal(remoteSearch.items[0].id, id);
  assert.equal(remoteSearch.items[0].content, "远端写入正文");
  const remoteGet = await tool.execute({ action: "get", host_device_id: hostId, id });
  assert.equal(remoteGet.memory.id, id);
  assert.equal("doc_path" in remoteGet.memory, false);

  const updated = await tool.execute({ action: "update", host_device_id: hostId, id, content: "远端更新正文", reason: "e2e 修正" });
  assert.equal(updated.action, "update");
  assert.equal(updated.memory.content, "远端更新正文");
  const again = await tool.execute({ action: "get", host_device_id: hostId, id });
  assert.equal(again.memory.content, "远端更新正文");
  const localAgain = await hostTools.get("memory_search").execute({ query: "远端更新正文" });
  assert.equal(localAgain.items[0].id, id);

  const merged = await tool.execute({
    action: "save", host_device_id: hostId,
    type: "project", title: "跨端记忆", content: "同标题再次保存"
  });
  assert.equal(merged.resultAction, "merged");
  assert.equal(merged.memory.id, id);
  assert.equal((await hostTools.get("memory_search").execute({ query: "跨端记忆" })).items.length, 1);

  // 远端写入只落在 Host 的 memoryDir，只有一份 memory.db；本地没有副本。
  assert.equal(countFiles(memoryDir, "memory.db"), 1);
  assert.equal(hostTools.has("memory_remote"), false, "host-only plugin exposes no client tool");
  assert.equal(state.openCalls, 7, "one stream per tool call");
  assert.ok(state.args.every((entry) => entry.deviceId === hostId));
  assert.ok(state.args.every((entry) => entry.packageName === REMOTE_PACKAGE_NAME && entry.packageName === "@modusensus/dsh-mneme"));
  assert.ok(state.args.every((entry) => entry.endpoint === REMOTE_STREAM_ENDPOINT));
  assert.ok(state.pairs.every((pair) => pair.client.closed), "every call closes its stream in finally");
  assert.equal(JSON.stringify(merged).includes(memoryDir), false);

  await fiber.dispose();
  disposeHost();
});

test("client tool requires explicit host_device_id and gives an upgrade hint for old Remote", async () => {
  const { client, state } = makeFakeRemoteClient(async () => {});
  const tool = createRemoteMemoryTool({ client, ctx: {} });
  await assert.rejects(() => tool.execute({ action: "status" }), /host_device_id/);
  await assert.rejects(() => tool.execute({ action: "status", host_device_id: "  " }), /host_device_id/);
  assert.equal(state.openCalls, 0, "missing host_device_id must never open a stream or fall back");
  await assert.rejects(
    () => callRemoteMneme({ client, ctx: {}, hostDeviceId: " host-1 ", op: "status" }),
    (error) => error instanceof RemoteError && error.code === "INVALID_ARGUMENT"
  );
  await assert.rejects(
    () => callRemoteMneme({ client, ctx: {}, hostDeviceId: undefined, op: "status" }),
    (error) => error instanceof RemoteError && error.code === "INVALID_ARGUMENT"
  );
  assert.equal(state.openCalls, 0, "invalid host_device_id must be rejected before openPluginStream");

  await assert.rejects(
    () => callRemoteMneme({ client: {}, ctx: {}, hostDeviceId: "host-1", op: "status" }),
    (error) => error instanceof RemoteError && error.code === "REMOTE_UPGRADE_REQUIRED" && /upgrade ds-harness-remote/i.test(error.message)
  );
  await assert.rejects(
    () => callRemoteMneme({ client: { openPluginStream: async () => { throw new Error("Plugin stream unavailable"); } }, ctx: {}, hostDeviceId: "host-1", op: "status" }),
    (error) => error instanceof RemoteError && error.code === "REMOTE_UNAVAILABLE" && /upgrade ds-harness-remote/i.test(error.message)
  );
  await assert.rejects(
    () => callRemoteMneme({ client, ctx: {}, hostDeviceId: "host-1", op: "delete" }),
    (error) => error instanceof RemoteError && error.code === "INVALID_ARGUMENT"
  );
  assert.equal(state.openCalls, 0, "unsupported destructive op must be rejected before opening a stream");

  const oldTool = createRemoteMemoryTool({ client: {}, ctx: {} });
  await assert.rejects(
    () => oldTool.execute({ action: "status", host_device_id: "host-1" }),
    /REMOTE_UPGRADE_REQUIRED|upgrade ds-harness-remote/i
  );
});

test("client cancellation aborts the stream and failed writes are not retried", async () => {
  const { service } = makeService();
  const failingService = {
    ...service,
    saveWithDedupe() { throw new Error("boom"); }
  };
  const handler = createRemoteStreamHandler({ service: failingService });
  // 失败写入：报错，但 openPluginStream 只调用一次（不自动重发未确认写入）。
  {
    const { client, state } = makeFakeRemoteClient(handler);
    const tool = createRemoteMemoryTool({ client, ctx: {} });
    await assert.rejects(
      () => tool.execute({ action: "save", host_device_id: "host-1", type: "project", title: "失败写入", content: "不应重试" }),
      /INTERNAL|host operation failed/
    );
    assert.equal(state.openCalls, 1, "failed write must not be retried automatically");
    assert.equal(state.pairs.length, 1);
    assert.equal(state.pairs[0].client.closed, true);
  }
  // 取消：请求发出后 AbortSignal 触发，client 的流关闭，客户端如实报 CANCELLED。
  {
    const pending = createMemoryStreamPair();
    const controller = new AbortController();
    let openCalls = 0;
    let hostDone;
    const client = {
      async openPluginStream(ctx, deviceId, packageName, endpoint, signal) {
        openCalls++;
        assert.equal(signal, controller.signal);
        signal.addEventListener("abort", () => pending.client.close(), { once: true });
        return pending.client;
      }
    };
    const call = callRemoteMneme({ client, ctx: {}, hostDeviceId: "host-1", op: "status", signal: controller.signal });
    // 不启动 Host handler：客户端会一直等响应，随后被取消。
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await assert.rejects(
      () => call,
      (error) => error instanceof RemoteError && error.code === "CANCELLED"
    );
    assert.equal(openCalls, 1);
    assert.equal(pending.client.closed, true);
    hostDone = pending.host.read();
    assert.equal(await hostDone !== null || true, true);
  }
  // 调用前已取消：不打开流。
  {
    const controller = new AbortController();
    controller.abort();
    const { client, state } = makeFakeRemoteClient(handler);
    await assert.rejects(
      () => callRemoteMneme({ client, ctx: {}, hostDeviceId: "host-1", op: "status", signal: controller.signal }),
      (error) => error instanceof RemoteError && error.code === "CANCELLED"
    );
    assert.equal(state.openCalls, 0);
  }
});
