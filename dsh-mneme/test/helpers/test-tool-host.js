// 测试用宿主工具环境：同一套用例要同时在 DSH 0.1/0.2 与 0.3 的宿主上跑。
//
// 0.3 的两处变化（#812 的 CI 兼容腿实测）：
//   1. SystemPrompt 声明了 `inject: ["sessionProjections"]`，用例不提供该服务时
//      SystemPrompt 停在 pending、ToolRuntime 也跟着不激活，`ctx.get("tools")`
//      是 undefined；旧用例拿 undefined 传给 createTools，WeakMap 直接抛
//      `Invalid value used as weak map key`。这里补一个只实现 register() 的
//      内存桩，让 SystemPrompt 能完成初始化（section 准入表在用例里用不上）。
//   2. 0.3 的 ToolsService 不再自带根注册表，注册的工具要挂进一个 root；
//      调用入口也变成批量 execute({ calls, signal }) 并返回 results 数组。
//      这里装一个最小的根注册表，并给调用方一条统一的 call() 通道。
import { Context } from "@deepseek-ai/cordis";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import ToolRuntime from "@deepseek-ai/dsh-tools";

// 0.3 的根注册表契约（get / getAll / include；include 接收服务那边的注册视图）。
// 0.2 没有 setRoot，这个类根本不会被用到。
class NativeRootShim {
  constructor() {
    this.own = new Map();
    this.included = [];
  }
  register(tool) {
    this.own.set(tool.name, tool);
    return () => { this.own.delete(tool.name); };
  }
  include(source) {
    this.included.push(source);
    return () => {
      const at = this.included.indexOf(source);
      if (at >= 0) this.included.splice(at, 1);
    };
  }
  get(name, scope) {
    if (this.own.has(name)) return this.own.get(name);
    for (const source of this.included) {
      const hit = source.get(name, scope);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  getAll(scope) {
    const merged = new Map();
    for (const source of this.included) {
      for (const tool of source.getAll(scope)) merged.set(tool.name, tool);
    }
    for (const [name, tool] of this.own) merged.set(name, tool);
    return [...merged.values()];
  }
}

/**
 * 装一个带宿主工具服务的 ctx，返回 { ctx, tools, call, dispose }。
 * call(name, args) 把 0.2 的单项 execute 与 0.3 的批量 execute 收敛成同一个结果形状。
 */
export async function createToolHost() {
  const ctx = new Context();
  // 0.3：SystemPrompt 要 sessionProjections；0.1/0.2 没有这个 inject，多 provide
  // 一个服务也不影响它们（老 cordis 的 provide 同样可用；不支持的实现直接跳过）。
  try {
    ctx.provide("sessionProjections", {
      register: () => Promise.resolve({ stateOf: () => undefined })
    });
  } catch {
    // 老宿主不等这个服务，provide 失败忽略即可。
  }
  const prompt = await ctx.plugin(SystemPrompt);
  const runtime = await ctx.plugin(ToolRuntime);
  const tools = ctx.get("tools");
  if (tools === undefined) {
    runtime.dispose();
    prompt.dispose();
    throw new Error(
      "宿主工具服务没激活（SystemPrompt/ToolRuntime 停在 pending）——" +
      "0.3 宿主需要 sessionProjections 服务，检查测试装配"
    );
  }
  let disposeRoot = null;
  if (typeof tools.setRoot === "function") {
    disposeRoot = tools.setRoot(new NativeRootShim());
  }
  const call = async (name, args = {}) => {
    if (typeof tools.setRoot === "function") {
      // 0.3：批量入口，单调用也包一层；取回那次调用的结果。
      const batch = await tools.execute({
        calls: [{ type: "tool-call", id: name, name, arguments: JSON.stringify(args) }],
        signal: new AbortController().signal
      });
      return batch.results[0].result;
    }
    return tools.execute({ name, callId: name, arguments: args, signal: new AbortController().signal });
  };
  const dispose = () => {
    disposeRoot?.();
    runtime.dispose();
    prompt.dispose();
  };
  return { ctx, tools, call, dispose };
}
