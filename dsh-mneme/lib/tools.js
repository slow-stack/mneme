import { defineTool } from "@deepseek-ai/dsh-tools";
import { createScopeResolver, isHardWallWorkspace, normalizeExplicitScope, resolveScopeStamp, sessionKeyOf, sessionOf } from "./scope.js";
import { describeLocalRuntime, resolveRuntimeEntry } from "./runtime/loader.js";
import { defaultRuntimeDir } from "./runtime/layout.js";
import { hostModulesDir, loadRuntimeManifest, provisionRuntime } from "./runtime/provision.js";
import { matchesPlatform } from "./runtime/closure.js";
import { verifyPayload } from "./runtime/verify.js";
import { TOOL_GUIDE, CONTINUITY_TOOL_RULE } from "./guide.js";
import { injectChildEnabled } from "./config.js";
import { normalizeScopeStateDimension, normalizeScopeStateValue, normalizeScopeStateState } from "./scope-state.js";
import { lastUserQuery } from "./inject.js";
import { formatTimeAgo } from "./date-hint.js";
import { langOf } from "./lang.js";
// issue #607：工具报错里的 CLI 命令同样要给绝对路径入口——profile 装的插件没有
// 全局 shim，光写 `dsh-mneme-choro` 用户照抄只会 command not found。
import { choroCliCommandFrom } from "./wiki/cli-hint.js";
// 知识库三工具（契约 §3.4）：定义住在 kb/tools.js，本文件只决定注册不注册。
import { kbToolDefinitions } from "./kb/tools.js";

const TEXT_OUTPUT = (text) => [{ type: "text", text }];
// 工具报错里的命令串：本文件在 src/ 与 lib/ 同一层（bin/ 的父级），模块加载时推导一次。
// 推导不出（源码树被裁剪）就返回 null，文案退回通用说法。
const CHORO_CLI = choroCliCommandFrom(import.meta.url, "<repo>");
const incompleteChoroSearch = (pages) =>
  `Search was incomplete because these pages could not be read (${pages.join(", ")}). Check the local checkout and page permissions.`;
// Per-registry tool-name registry: guards against duplicate registration on
// live patch reload (DSH Desktop `patchReload: "live"`) where a plugin may be
// re-applied on the same tools registry without an intervening unregister.
const REGISTERED_TOOLS = new WeakMap();

// Wire shape emitted by service.toApiList: shared by memory_search and
// memory_list so their output schemas always declare every key the runtime
// value carries (additionalProperties: false would reject undeclared keys).
const MEMORY_ITEM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", required: true },
    type: { type: "string", required: true },
    title: { type: "string", required: true },
    content: { type: "string", required: true },
    tags: { type: "array", items: { type: "string" } },
    importance: { type: "integer", required: true },
    source: { type: "string" },
    // v0.8.0 A2：scope 标注与事件发生时间随行透出（未标注时缺省，可选属性）。
    // v0.8.1 底座：scope 来源（auto/explicit）与决策时间随行透出（同样可选）。
    agent_scope: { type: "string" },
    workspace_scope: { type: "string" },
    agent_scope_source: { type: "string" },
    workspace_scope_source: { type: "string" },
    scope_decided_at: { type: "string" },
    sensitivity: { type: "string" },
    occurred_at: { type: "string" },
    // #230：document 指针行的文件定位——「全文按需读」的入口；普通行缺省。
    doc_path: { type: "string" },
    // #735：`_score` 与 #713 的 vectorSearchThreshold 是同一把尺子——它就是
    // finalThreshold 真的比过的那一个余弦（service.js 的 searchMemories 末尾按
    // fuseRecall 记下的 signals.vector 回填），只在向量路命中时出现；
    // keyword 模式、memory_list / memory_get 恒不带该键，所以是可选项。
    // 之所以必须在这里声明：schema 是 additionalProperties:false，未声明的键会被
    // 宿主 in-process 校验直接拒收（#735 = 向量路一开 memory_search 就整体报
    // "invalid output"）。#713 那次只补了 DTO 产地、没补声明，测试只断 DTO 形状
    // 而不过 output schema，于是两边各自绿着、合起来红。
    _score: { type: "number" },
    created_at: { type: "string", required: true },
    updated_at: { type: "string", required: true }
  }
};
// 导出供回归测试断言 memory_get 与共享 schema 同源（#184 防漂移护栏）。
export { MEMORY_ITEM_SCHEMA };

// v0.8.0 A2：occurred 时间窗参数 → store 过滤选项（list/count 同口径）；
// 未传参返回空对象，既有调用方不受影响。（A3 复核：此处入参仅含 occurred 边界。）
function occurredWindow(args) {
  const from = args?.occurred_from ?? null;
  const to = args?.occurred_to ?? null;
  return from !== null || to !== null ? { occurredFrom: from, occurredTo: to } : {};
}

// v0.8.0 A3：strictScope 硬过滤的 visibility 选项（store.list/count 同口径）。
// flag 关或会话 scope 未解析出（flag 关时解析器返回 null）→ 空对象不过滤；
// scope 为 {null,null}（匿名会话）时照传——store 侧 fail-closed 只放行未标注行。
function strictVisibility(config, scope) {
  if (config?.strictScope !== true || !scope) return {};
  return { visibility: { agentScope: scope.agent_scope, workspaceScope: scope.workspace_scope } };
}

// v0.8.0 A2：检索结果的 provenance 附加段——只在有标注时出现，未标注行渲染
// 与 A2 前逐字节一致。
const MEMORY_PROVENANCE = (m) => {
  const parts = [];
  if (m.occurred_at) parts.push(`occurred: ${m.occurred_at}`);
  if (m.agent_scope || m.workspace_scope) {
    parts.push(`scope: ${m.agent_scope ?? "global"} / ${m.workspace_scope ?? "global"}`);
  }
  if (m.sensitivity) parts.push(`sensitivity: ${m.sensitivity}`);
  return parts.length ? ` | ${parts.join(" | ")}` : "";
};

// 条目年龄段（模型可见时间线索）：created 是落库时间，与 updated 一起给，因为
// updated 会被巩固合并刷新（见 src/date-hint.js 顶部），单看 updated 会把旧条目
// 当新条目。带前导分隔符返回，created_at 是 schema 必填列，形状不对才整段消失
// （不留悬空 ` | `）。
//
// #801：这里原来给的是 `2026-12-04` 这种 UTC 日期串，而读它的模型活在宿主本地
// 时区里——UTC+8 的凌晨（占一天的三分之一）会把十几分钟前的事标成前一天。改成
// 相对时间，顺带短了六个字符。语言由调用方给：本函数是模块级的，读不到 config。
const MEMORY_AGE = (m, language, nowMs = Date.now()) => {
  const created = formatTimeAgo(m?.created_at, nowMs, language);
  const updated = formatTimeAgo(m?.updated_at, nowMs, language);
  const parts = [];
  if (created) parts.push(`created: ${created}`);
  if (updated) parts.push(`updated: ${updated}`);
  return parts.length ? ` | ${parts.join(" | ")}` : "";
};

/**
 * 无痕/子会话门控（#539）的工具执行器包装。注册期包一层，执行前读 sessionGate
 * （热重载后 getSessionGate 返回新实例也能跟着变），命中即拒绝；本地 memory_* 与
 * 远端 memory_remote 共用同一份判据/文案，避免某个入口漏闸。
 */
export function applySessionGate(tool, getSessionGate) {
  if (typeof tool?.execute !== "function") return tool;
  const execute = tool.execute.bind(tool);
  tool.execute = async (args, exec) => {
    if (getSessionGate?.()?.isOff(sessionOf(exec))) {
      throw new Error("dsh-mneme: memory tools are disabled for this incognito session");
    }
    return execute(args, exec);
  };
  return tool;
}

// choro（M1）：chorography 只读查询对象（createChoroQueries 产物）。缺省 null =
// 装配层没接（headless/测试），三个 choro_* 工具走 hiddenTools 闸根本不注册。
// 它与 service 刻意分开传——chorography 的所有权模型与记忆域相反（spec §3）。
// kb：知识库装配对象（createKb 产物）；缺省 null = 宿主没装它，三个 kb 工具不注册。
export function createTools(ctx, service, config, embedder, sessionGate = null, choro = null, kb = null) {
  // #801：工具回执与注入行用同一套语言判定，两处的相对时间不会一个中文一个英文。
  // 但不在这里闭死：宿主热重载后会在同一个 ctx.tools 上再调一次 createTools，
  // 而已登记的工具名会被 registeredTools 挡掉（下面的跳过分支），旧执行器仍活着。
  // 闭包里留一份 language，配置改成 en 之后那批旧执行器照旧吐中文。所以存进
  // registration（与 sessionGate 同一条路），渲染时现读——注入行本来每帧都读。
  const toolsRegistry = ctx.tools;
  let registration = REGISTERED_TOOLS.get(toolsRegistry);
  if (!registration) {
    registration = { names: new Set(), sessionGate: null, config: null };
    REGISTERED_TOOLS.set(toolsRegistry, registration);
  }
  registration.sessionGate = sessionGate;
  // 存 config 而不是存 language：热重载后 config 对象换新，现读 langOf 才跟着变。
  registration.config = config;
  const registeredTools = registration.names;
  // v0.8.0 A1/A2（issue #17）：会话 scope 解析（agentPreset + workspace 反查）。
  // flag 关闭时恒返回 null——写入不标注，检索不加权，行为与 A1 前完全一致。
  // logger 透传：registry 反查失败时 warnOnce 才有出口（否则静默降级无观测）。
  const resolveSessionScope = createScopeResolver({ ctx, config, logger: ctx.logger });
  // 宿主在 render 前按成功 schema 校验返回值，仓库解析失败要走工具错误通道。
  const resolveChoroRepo = (ref) => {
    const row = choro.resolveRepo(ref);
    if (!row) {
      const reason = ref ? `Repository ${JSON.stringify(ref)} is not registered.` : "No repository is registered for chorography.";
      throw new Error(`${reason} ${CHORO_CLI ? `Run \`${CHORO_CLI}\`` : "Run `dsh-mneme-choro <repo> --apply`"} to register a repository.`);
    }
    if (row.ambiguous) {
      const choices = row.ambiguous.map(({ id, name }) => `${id} (${name})`).join(", ");
      throw new Error(`More than one repository is registered. Pass one of these repository IDs (${choices}).`);
    }
    return row;
  };
  // #249 能力说明（injectGuidanceEnabled）：开启时给「何时用」最有歧义的两个
  // 工具补一句判断指引。工具描述常驻、不进每轮上下文，这个位子零注入成本；
  // 关闭时描述逐字节不变，也不动其他工具的文案。
  // 它是注入父开关的子项（#249 第二批）：`autoInject` 关掉时这里同样不生效——
  // 工具描述是这个子项唯一住在注入器之外的落点，不在闸门内就漏了。
  // #249 N3 降级路径（continuityRescueEnabled）：宿主若不提供可挂钩的压缩前时机，
  // 双落点里的注入那一半就没有触发者，这时把规则交给 agent 自判（见 CONTINUITY_TOOL_RULE）。
  // 与能力说明各自独立：任一开关关闭时描述逐字节不变。
  // 本批不做宿主能力探测（没有可靠的探测口），所以子开关打开时这条规则常驻，与自动双落点并存。
  const withToolGuide = (name, description) => {
    let text = description;
    if (injectChildEnabled(config, "injectGuidanceEnabled") && TOOL_GUIDE[name]) text += TOOL_GUIDE[name];
    if (injectChildEnabled(config, "continuityRescueEnabled") && CONTINUITY_TOOL_RULE[name]) text += CONTINUITY_TOOL_RULE[name];
    return text;
  };

  // 硬墙名单（2026-11-15）：命中的工作区写入时盖 explicit 章，让 strictScope
  // 的硬墙真的立起来（auto 只吃软加权，圈不住）。判定与盖章的口径都在 scope.js，
  // 三处写入点（memory_save / register_document / memory_organize）共用这一份，
  // 免得哪天有人只改了其中一处。
  const stampScope = (scope, args) => {
    // autoStamping 关掉时不该有自动标注：adapter 在这一层就把 autoValue 清掉，
    // 别指望 scope.js 知道 flag 的存在（它不该知道）。
    const autoOn = config?.scopeEnabled === true;
    const autoValue = autoOn ? scope : null;
    const hardWall = autoOn
      && isHardWallWorkspace(autoValue?.workspace_scope, config?.scopeHardWallWorkspaces);
    const warn = (msg) => ctx.logger?.warn?.(msg);
    // 硬墙按工作区圈地：agent 维不跟着翻 explicit（那会把同一 agent 在别的
    // 工作区的记忆一起圈进来）。
    const agentLabel = resolveScopeStamp({
      explicitValue: args.agent_scope,
      autoValue: autoValue?.agent_scope,
      hardWall: false,
      warn
    });
    const workspaceLabel = resolveScopeStamp({
      explicitValue: args.workspace_scope,
      autoValue: autoValue?.workspace_scope,
      hardWall,
      warn
    });
    return { agentLabel, workspaceLabel, hardWall };
  };

  // 复核项 4（issue #170）：strictScope 下他 scope（explicit）的行对工具侧按
  // 「不存在」处理——update/delete 与 memory_get 同款无存在性泄漏。strictScope
  // 关、或会话身份取不到（scope 为 null）时恒可见（与 get 的短路语义一致）。
  const visibleUnderStrictScope = (memory, exec) => {
    if (config?.strictScope !== true) return true;
    const scope = resolveSessionScope(exec);
    return !scope || service.isVisibleInScope(memory, scope);
  };
  // 在调用点以「展开恒为 undefined」的形态前置校验（抛错即中止写入）。
  const assertVisibleForTool = (id, exec) => {
    const memory = id ? service.getById(id) : undefined;
    if (!visibleUnderStrictScope(memory, exec)) throw new Error("memory not found");
    return undefined;
  };
  // delete 侧需要目标行本身判断存在性（不可见 = 视作不存在，不抛错）。
  const visibleForTool = (id, exec) => {
    const memory = id ? service.getById(id) : undefined;
    return visibleUnderStrictScope(memory, exec) ? memory : undefined;
  };
  const tools = [
    defineTool({
      name: "memory_save",
      description: withToolGuide(
        "memory_save",
        "Persist one memory entry for future sessions (user preferences, project state, decisions). " +
          "Call this when the user states a durable preference, a project decision is made, or a lesson is learned. " +
          "Merges into an existing entry of the same type when the title matches."
      ),
      parameters: {
        // document 不在此列（#230）：document 行只能经 memory_register_document
        // 铸造（注册校验 + doc_path + evidence），防止 memory_save 造出无指针
        // 无回链的伪行。
        type: { type: "string", required: true, enum: ["preference", "project", "decision", "history", "rejected_solution", "pitfall", "constraint"], description: "preference=user profile; project=project knowledge/state; decision=key decision; history=conversation summary; rejected_solution=rejected/abandoned implementation approach; pitfall=debugging lesson (symptom+root cause+fix); constraint=engineering constraint" },
        title: { type: "string", required: true, description: "Short unique title" },
        content: { type: "string", required: true, description: "Memory body" },
        tags: { type: "array", items: { type: "string" }, description: "Optional tags" },
        importance: { type: "integer", description: "1-5; >= threshold auto-injects into future sessions" },
        source: { type: "string", description: "Optional provenance" },
        sensitivity: { type: "string", description: "Optional sensitivity label (free-form, e.g. personal). Same-title entries with different sensitivity stay separate instead of merging." },
        occurred_at: { type: "string", description: "Optional ISO-8601 instant the remembered event happened (differs from write time). Invalid values are ignored." },
        agent_scope: { type: "string", description: "Optional explicit agent-scope declaration (issue #170): 'global' or '*' makes this memory visible to every agent; any other value narrows it to that label. Overrides the automatic carrier label for this write; honored even when automatic scope labeling is disabled." },
        workspace_scope: { type: "string", description: "Optional explicit workspace-scope declaration: 'global' or '*' makes this memory visible in every workspace; any other value narrows it to that label. Overrides the automatic carrier label for this write; honored even when automatic scope labeling is disabled." }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            action: { type: "string", required: true, enum: ["created", "merged", "denied"] },
            // denied 时压根没有行可指，所以 id 缺省而不是空串：空串会让「写成功但
            // id 为空」与「根本没写」在读回执时长得一样，与 #254 验收第 2 条
            // （被拒写入可解释、不静默丢弃）相悖。
            id: { type: "string", description: "Row id; absent when action=denied." },
            reason: { type: "string", description: "Rejection reason when action=denied: blank | noise | sensitive." }
          }
        },
        render: (_args, value) => TEXT_OUTPUT(value.action === "denied"
          ? `memory save rejected (${value.reason ?? "denied"}): nothing was written`
          : `memory ${value.action}: ${value.id}`)
      },
      async execute(args, exec) {
        // scope 标注（v0.8.1 底座，issue #170）：默认由会话身份解析（载体自动
        // 标注，盖 auto 章）；显式 agent_scope/workspace_scope 参数逐维覆盖并盖
        // explicit 章。解析绝不抛错、取不到落 NULL。
        // 复核项 2（#170）：scopeEnabled 只门控「自动标注」分支——显式声明与
        // 读取身份（search/list/get/注入经同一解析器）不受 flag 限制，否则
        // strictScope 硬墙会被 flag 静默拆掉（fail-open）。
        // （存储 NULL，由 source 列与「从未标注」区分）。非字符串参数在工具
        // 入参 schema 层即被拒（type: "string"）——脏值到不了归一化，无静默放宽。
        const scope = resolveSessionScope(exec);
        // 硬墙（2026-11-15）：命中 config.scopeHardWallWorkspaces 的工作区，
        // 自动标注改盖 explicit 章——auto 只吃软加权，圈不住（见 stampScope）。
        const { agentLabel, workspaceLabel } = stampScope(scope, args);
        const result = service.saveWithDedupe({
          // #254 写入准入的计数单位：会话键作为瞬时字段随写入传递（与 _mergeInto /
          // _overwrite 同款约定，不落库）。缺会话身份的宿主返回 null = 这次写入不进
          // 预算；系统写入（dream / summarize / organize）从不带这个字段。
          _sessionKey: sessionKeyOf(exec),
          type: args.type,
          title: args.title,
          content: args.content,
          tags: args.tags ?? [],
          importance: args.importance ?? 3,
          source: args.source ?? "tool",
          ...(agentLabel ? { agent_scope: agentLabel.value, agent_scope_source: agentLabel.source } : {}),
          ...(workspaceLabel ? { workspace_scope: workspaceLabel.value, workspace_scope_source: workspaceLabel.source } : {}),
          ...(args.sensitivity !== undefined ? { sensitivity: args.sensitivity } : {}),
          ...(args.occurred_at !== undefined ? { occurred_at: args.occurred_at } : {})
        });
        // #254 第 1 级硬拒：工具层是模型唯一能看到这次失败的地方，必须显式回一句
        // 可行动的拒绝理由。静默返回成功会让模型以为记住了，然后永远不再重写。
        if (result.action === "denied") return { action: "denied", reason: result.reason };
        return { action: result.action, id: result.memory.id };
      }
    }),

    defineTool({
      name: "memory_search",
      description: withToolGuide(
        "memory_search",
        "Search the cross-session memory store for past context (solved problems, user preferences, project decisions). IMPORTANT: relevant cross-session memories are already injected into your context every turn — only call this when the injected memory block does NOT contain what you need, or you need to look something specific up. Substring-matches title/content/tags, and augments results with semantic (vector) recall + optional rerank when an embeddings provider is configured. Returns matching entries with source and timestamps."
      ),
      // A2 检索接线：occurred 时间窗 + 会话 scope 加成（见 execute）。
      parameters: {
        query: { type: "string", required: true, description: "Search text; substring match over title/content/tags" },
        limit: { type: "integer", description: "Max results (default 20)" },
        mode: { type: "string", enum: ["auto", "keyword", "vector", "hybrid"], description: "auto (default) = keyword hits first + vector fill when enabled; keyword = text only; vector = semantic recall first (falls back to keyword); hybrid = vector leads, keyword fills remaining slots" },
        semantic: { type: "boolean", description: "Shorthand: enable semantic (vector) recall (same as mode=vector when true)" },
        rerank: { type: "boolean", description: "Run cross-encoder rerank over candidates when a local reranker is configured (default true)" },
        occurred_from: { type: "string", description: "Optional ISO date/timestamp lower bound on when the remembered event happened (occurred_at, falling back to created_at). Date-only values are inclusive from that day's 00:00Z." },
        occurred_to: { type: "string", description: "Optional ISO date/timestamp upper bound on occurred_at. Date-only values are inclusive through that day's 23:59:59.999Z." }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            items: {
              type: "array", required: true,
              items: MEMORY_ITEM_SCHEMA
            }
          }
        },
        render: (_args, value) => {
          const items = value.items ?? [];
          if (items.length === 0) return TEXT_OUTPUT("No memory entries found.");
          const body = items
            .map((m, i) => {
              const preview = (m.content ?? "").replace(/\s+/g, " ").trim();
              const cut = preview.length > 200 ? `${preview.slice(0, 200)}…` : preview;
              return `[${i + 1}] ${m.title}\n    ID: ${m.id} | type: ${m.type} | importance: ${m.importance}${MEMORY_AGE(m, langOf(registration.config))}${MEMORY_PROVENANCE(m)}\n    ${cut}`;
            })
            .join("\n\n");
          return TEXT_OUTPUT(`Found ${items.length} memory entr${items.length === 1 ? "y" : "ies"}:\n\n${body}`);
        }
      },
      async execute(args, exec) {
        const limit = args.limit ?? 20;
        const mode = args.semantic === true && !args.mode ? "vector" : args.mode ?? "auto";
        // v0.8.0 A2（issue #17）：scope 检索加权 + occurred 时间窗的检索接线。
        // flag 关闭或解析不出 scope 时为 null，检索行为与 A2 前一致。
        const scope = resolveSessionScope(exec);
        const occurredFrom = args.occurred_from ?? null;
        const occurredTo = args.occurred_to ?? null;
        const rows = await service.searchMemories(args.query, {
          mode,
          topK: limit,
          useRerank: args.rerank !== false,
          ...(scope ? { scope } : {}),
          ...(occurredFrom !== null || occurredTo !== null ? { occurredFrom, occurredTo } : {})
        });
        return { items: service.toApiList(rows) };
      }
    }),

    defineTool({
      name: "memory_list",
      description: "List memory entries by type, high-importance first, then newest, paginated. Set include_archived=true to also list archived (hidden) entries so they can be located and restored.",
      parameters: {
        type: { type: "string", enum: ["preference", "project", "decision", "history", "rejected_solution", "pitfall", "constraint", "document"], description: "Filter by type; omit for all. 'document' (#230) = agent-registered document pointer rows" },
        limit: { type: "integer", description: "Page size (default 50)" },
        offset: { type: "integer", description: "Page offset (default 0)" },
        include_archived: { type: "boolean", description: "Include archived (hidden) entries so they can be found and restored (default false)" },
        occurred_from: { type: "string", description: "Optional ISO date/timestamp lower bound on when the remembered event happened (occurred_at, falling back to created_at). Date-only values are inclusive from that day's 00:00Z." },
        occurred_to: { type: "string", description: "Optional ISO date/timestamp upper bound on occurred_at. Date-only values are inclusive through that day's 23:59:59.999Z." },
        workspace_scope: { type: "string", description: "Optional: list only entries belonging to exactly this workspace label (exact match, any scope source). This is a picker filter, not a visibility gate — it does NOT widen what strictScope hides." }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            items: {
              type: "array", required: true,
              items: MEMORY_ITEM_SCHEMA
            },
            total: { type: "integer", required: true }
          }
        },
        render: (_args, value) => {
          const items = value.items ?? [];
          if (items.length === 0) return TEXT_OUTPUT(`0 memory entries (of ${value.total}).`);
          const body = items
            .map((m, i) => `[${i + 1}] ${m.title} (type=${m.type}, importance=${m.importance})\n    ID: ${m.id}${MEMORY_AGE(m, langOf(registration.config))}${MEMORY_PROVENANCE(m)}`)
            .join("\n\n");
          return TEXT_OUTPUT(`${items.length} memory entries (of ${value.total}):\n\n${body}`);
        }
      },
      async execute(args) {
        const includeArchived = args.include_archived === true;
        // 选料视图（2026-11-15）：按工作区精确列出，供人挑着搬到别处。
        // 它与下面那行 visibility 是两件事：visibility 决定「看得见什么」，
        // 这个决定「列的是哪一格」。两者叠加（AND）——所以给一个他区的标签
        // 也不会把 strictScope 挡住的行翻出来。
        const pickScope = typeof args.workspace_scope === "string" ? args.workspace_scope : null;
        const rows = service.toApiList(service.list({
          type: args.type,
          limit: args.limit ?? 50,
          offset: args.offset ?? 0,
          includeArchived,
          ...(pickScope ? { workspaceScope: pickScope } : {}),
          ...occurredWindow(args),
          // A3：strict 开启时按会话 scope 硬过滤（宿主按 (args, runContext) 调用，
          // 从 arguments 取第二参）。
          ...strictVisibility(config, resolveSessionScope(arguments[1]))
        }));
        return {
          items: rows,
          total: service.count(args.type, {
            includeArchived,
            ...(pickScope ? { workspaceScope: pickScope } : {}),
            ...occurredWindow(args),
            ...strictVisibility(config, resolveSessionScope(arguments[1]))
          })
        };
      }
    }),

    defineTool({
      name: "memory_get",
      description: "Fetch one memory entry by ID and return its full content as text. Use after memory_list to read a specific entry.",
      parameters: {
        id: { type: "string", required: true, description: "Memory id" }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            // 与 memory_search / memory_list 共用同一份 item schema——DTO 由
            // toApiList 统一产出，内联副本曾漏掉 v0.8.1 的 scope 来源三键，
            // 任何被标注过的行都过不了 in-process 校验（#184）。
            memory: MEMORY_ITEM_SCHEMA
          }
        },
        render: (_args, value) => {
          const m = value.memory;
          // #230：document 指针行把文件路径亮在首行——「全文按需读」从这里拿路径。
          const doc = m.doc_path ? ` | doc: ${m.doc_path}` : "";
          return TEXT_OUTPUT(`${m.title}\nID: ${m.id} | type: ${m.type} | importance: ${m.importance}${doc}${MEMORY_AGE(m, langOf(registration.config))}${MEMORY_PROVENANCE(m)}\n\n${m.content}`);
        }
      },
      async execute(args) {
        const memory = service.getById(args.id);
        if (memory === undefined) throw new Error("memory not found");
        // v0.8.0 A3：strictScope 下他 scope 的行按不存在处理（无存在性泄漏）。
        // 宿主注册表按 (args, runContext) 两参调用处理器，从 arguments 取第二参。
        const runContext = arguments[1];
        const scope = resolveSessionScope(runContext);
        if (config.strictScope === true && scope && !service.isVisibleInScope(memory, scope)) {
          throw new Error("memory not found");
        }
        return { memory: service.toApiList([memory])[0] };
      }
    }),

    defineTool({
      name: "memory_update",
      description: "Modify an existing memory entry (title, content, type, tags, importance).",
      parameters: {
        id: { type: "string", required: true, description: "Memory id" },
        title: { type: "string" },
        content: { type: "string" },
        // document 不在此列（#230）：type 不许改入 document——既有 document 行
        // 的摘要修复（只改 content/title）不受影响。
        type: { type: "string", enum: ["preference", "project", "decision", "history", "rejected_solution", "pitfall", "constraint"] },
        tags: { type: "array", items: { type: "string" } },
        importance: { type: "integer", description: "1-5" },
        reason: { type: "string", description: "Optional context for the correction (what the user actually said/wanted), recorded for reflection" },
        agent_scope: { type: "string", description: "Optional explicit agent-scope correction (issue #170): 'global' or '*' widens visibility to every agent; any other value narrows it to that label. Omit to keep the current agent scope. Recorded as an explicit scope decision (audited)." },
        workspace_scope: { type: "string", description: "Optional explicit workspace-scope correction: 'global' or '*' widens visibility to every workspace; any other value narrows it to that label. Omit to keep the current workspace scope. Recorded as an explicit scope decision (audited)." },
        supersedes: { type: "string", description: "Optional id of the memory row this write replaces. Pass it when the new value makes an older row wrong, so the older row leaves the injection face instead of competing with the new one. Omit for an ordinary edit that does not invalidate another row. The target must exist, must not be this same row, and must not be archived or forgotten." }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            memory: {
              type: "object",
              additionalProperties: false,
              properties: {
                id: { type: "string", required: true },
                title: { type: "string", required: true },
                content: { type: "string", required: true }
              }
            },
            supersedes: { type: "string" }
          }
        },
        render: (_args, value) => TEXT_OUTPUT(
          value.supersedes
            ? `Updated memory ${value.memory.id}: ${value.memory.title} (supersedes ${value.supersedes})`
            : `Updated memory ${value.memory.id}: ${value.memory.title}`
        )
      },
      async execute(args) {
        // v0.9.0：失败表的 query 是「当时到底想干什么」唯一的落点，而 service
        // 层看不到会话（它只认 ctx.query，见 src/service.js 的 saveFailure 注释）。
        // 工具层是唯一同时握着改写动作与本轮会话的入口：没给 reason 就退回当轮用户
        // 原话，取法与注入侧共用同一份实现（src/inject.js 的 lastUserQuery），不复制
        // 第二份。两边都取不到时仍然写 NULL——空串会假装「有意图」，NULL 才说实话。
        const exec = arguments[1];
        const reason = typeof args.reason === "string" ? args.reason.trim() : "";
        const query = reason || lastUserQuery(exec) || undefined;
        const memory = service.update(args.id, {
          title: args.title,
          content: args.content,
          type: args.type,
          tags: args.tags,
          importance: args.importance,
          // 复核项 4（#170）：strictScope 下他 scope 的行按「不存在」处理（与 get 对齐），
          // 展开恒为 undefined，仅承担写入前校验。
          ...(assertVisibleForTool(args.id, exec)),
          ...(args.agent_scope !== undefined ? { agent_scope: args.agent_scope } : {}),
          ...(args.workspace_scope !== undefined ? { workspace_scope: args.workspace_scope } : {}),
          // #532：显式取代。被取代的旧行也要过同一道可见性闸门——strictScope 下
          // 看不见的行不能凭空建链（否则等于给模型一条跨 scope 的写通道）。
          ...(typeof args.supersedes === "string" && args.supersedes.trim() !== ""
            ? { supersedes: args.supersedes.trim(), ...(assertVisibleForTool(args.supersedes.trim(), exec)) }
            : {})
        }, { query });
        const receipt = { memory: { id: memory.id, title: memory.title, content: memory.content } };
        // 链回执沿用 memory_forget 的先例（src/tools.js 的 chain）：有就带上，没有就
        // 不出现这个键。output.schema 里它是可选，不写会破坏 additionalProperties:false。
        if (typeof args.supersedes === "string" && args.supersedes.trim() !== "") {
          receipt.supersedes = args.supersedes.trim();
        }
        return receipt;
      }
    }),

    defineTool({
      name: "memory_delete",
      description: "Permanently delete a memory entry.",
      parameters: {
        id: { type: "string", required: true }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: { deleted: { type: "boolean", required: true } }
        },
        render: (_args, value) => TEXT_OUTPUT(value.deleted ? "Memory deleted." : "Memory not found.")
      },
      async execute(args) {
        // 复核项 4（#170）：不可见（explicit 他 scope）= 视作不存在，无存在性泄漏。
        const target = visibleForTool(args.id, arguments[1]);
        if (target) service.remove(args.id);
        return { deleted: !!target };
      }
    }),

    defineTool({
      name: "memory_forget",
      description:
        "Stop a memory from being auto-injected and from appearing in searches and lists without deleting it. " +
        "The entry stays in storage; pass forgotten: false to restore it. " +
        "#532: suppression is per ROW - facts fused into the same entry leave visibility together. " +
        "When the request targets one fact among several held by a row, inspect the row first (memory_get), " +
        "split it with memory_update if needed, or say in your reply what else the suppression took down " +
        "(docs/FORGET.md records the supersession gap behind this).",
      parameters: {
        id: { type: "string", required: true },
        forgotten: { type: "boolean", description: "Suppress (true, default) or restore (false) the entry's visibility" }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            memory: {
              type: "object",
              additionalProperties: false,
              properties: {
                id: { type: "string", required: true },
                forgotten: { type: "boolean", required: true }
              }
            },
            // 取代链连带面（#532）：predecessors = 这行取代了几条更早的记忆；
            // chainActive = 这条链**现在**是否仍压着它们（继任者被归档后不再压）；
            // activePredecessors = 前序里仍活跃（未归档未遗忘）的条数——只有这部分
            // 才是「显式搜索仍可达」（PR #681 评审：别对已退场的前序承诺可查）。
            chain: {
              type: "object",
              additionalProperties: false,
              properties: {
                predecessors: { type: "integer", required: true },
                activePredecessors: { type: "integer" },
                chainActive: { type: "boolean" },
                supersededBy: { type: "string" }
              }
            }
          }
        },
        render: (_args, value) => {
          const base = `Memory ${value.memory.id} injection ${value.memory.forgotten ? "suppressed" : "restored"}.`;
          const preds = value.chain?.predecessors ?? 0;
          const chainActive = value.chain?.chainActive === true;
          if (!value.memory.forgotten || preds === 0 || !chainActive) return TEXT_OUTPUT(base);
          const active = value.chain?.activePredecessors ?? 0;
          const reachable = active > 0
            ? (active === preds
              ? " Explicit search can still reach them."
              : ` Explicit search can still reach the ${active} that remain active.`)
            : "";
          return TEXT_OUTPUT(
            `${base} It supersedes ${preds} older ${preds === 1 ? "entry" : "entries"}; ` +
            `they are not treated as the current value.${reachable}`
          );
        }
      },
      async execute(args) {
        if (service.getById(args.id) === undefined) {
          throw new Error("memory not found");
        }
        // 先读链（setForget 不改 superseded_by，两侧等价；放在前面是为了让「找不到
        // 链」与「行不存在」共用一个前置检查，不产生第二次 getById）。
        // typeof 守卫与 service.js 的 store 层守卫对称：生产 createService 一定有这个
        // 方法，但旧装配/手写测试替身没有时，裸调用会抛 TypeError 把整条遗忘操作打掉
        // ——回执增强不该有否决权。缺方法按「无链信息」降级。
        const chain = typeof service.supersedeContext === "function" ? service.supersedeContext(args.id) : null;
        const memory = service.setForget(args.id, args.forgotten ?? true);
        return {
          memory: { id: memory.id, forgotten: memory.forgotten },
          ...(chain
            ? {
                chain: {
                  predecessors: chain.predecessors,
                  activePredecessors: chain.activePredecessors,
                  chainActive: chain.chainActive,
                  ...(chain.supersededBy ? { supersededBy: chain.supersededBy } : {})
                }
              }
            : {})
        };
      }
    }),

    // #249 第二批：显式 pin。注入侧原来靠「type 是 constraint/preference 就算
    // 重要」推断谁该每轮置顶，那是隐含假设——库里 1100+ 条自动成了「每轮必进」
    // 的候选而预算只有 5，真正该进去的反而排到二十名外。这个工具是那条推断的
    // 唯一人工替代口：钉住 = 每轮注入块最前面那几条（受 pinnedInjectBudget 约束），
    // 与类型无关（写得最全的那版常常是 pattern）。
    //
    // 三个边界写在这里：
    // - 它不改记忆内容，也不改任何「记忆行」字段，只动 pinned_memories 这张关系
    //   表，所以与 memory_forget / memory_archive / set_scope_state 都是**不同的轴**：
    //   遗忘/归档/暂停作用域仍然优先——被它们处理掉的行就算钉着也不会注入，
    //   回执里的 injectable 就是如实告诉我们这件事。
    // - 存在性校验走 visibleForTool：strictScope 下 he scope 的行按「不存在」处理，
    //   与 memory_delete 同款无存在性泄漏。
    // - unpin 幂等：本来没钉也返回 pinned:false，不报错。
    defineTool({
      name: "memory_pin",
      description:
        "Pin a memory so it is injected at the top of the memory block every turn, regardless of its type or how it ranks against other memories. " +
        "Use this only when the user explicitly says an entry must always be present (a hard rule, a standing preference); it is not a way to mark something as important — importance already affects ranking. " +
        "Pinned entries still obey forgetting, archiving, the scope gate and the two injection switches: when autoInject is off the host registers no injector at all, and when pinnedInjectBudget is 0 the pin pool is off (its default). In either case a pinned entry is not injected through the pin channel, and the receipt reports injectable: false. The receipt answers \"is the pin channel open right now\", not \"is this memory kept out of every block\": a row reported false can still be picked up by the ordinary candidate path on its own merits. " +
        "Pass unpin: true to release it. Pin order is first-pinned-first, so the oldest pin holds its slot when the budget is tight.",
      parameters: {
        id: { type: "string", required: true, description: "Memory id to pin (or unpin with unpin: true)" },
        note: { type: "string", description: "Optional short reason to keep with the pin, so a later reader knows why it is pinned" },
        unpin: { type: "boolean", description: "true releases the pin instead of setting it" }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            memory_id: { type: "string", required: true },
            pinned: { type: "boolean", required: true },
            // 如实回显库现值，不是回显入参：重钉一条已有的 pin 不刷新 created_at，
            // 回显它才看得出「这次其实没改变顺序」。
            created_at: { type: "string" },
            note: { type: "string" },
            // 钉着 ≠ 会注入。遗忘/归档/暂停作用域/autoInject 关/pinnedInjectBudget=0
            // 都优先于 pin，把这件事放进回执，而不是让用户以为钉完就一定出现在上下文里。
            // 回执回答的是「pin 这条通道此刻开不开」：报 false 不等于这条记忆一定不在
            // 上下文里——它仍可能凭自身重要性走常规候选路进块。
            // autoInject 是这条通道的总闸：关着时宿主根本不注册注入器
            // （src/index.js:617 的 if (cfg.autoInject)），pin 段自然也不执行。
            injectable: { type: "boolean", required: true }
          }
        },
        render: (_args, value) => {
          if (!value.pinned) return TEXT_OUTPUT(`Memory ${value.memory_id} is no longer pinned.`);
          const when = value.created_at ? ` (pinned at ${value.created_at})` : "";
          const blocked = value.injectable
            ? ""
            : " The pin channel is closed right now (forgotten, archived, inside a paused scope, autoInject off, or pinnedInjectBudget is 0 — the pin pool is off by default), so it is not placed at the top of the block; the ordinary candidate path can still pick it up on its own merits.";
          return TEXT_OUTPUT(`Memory ${value.memory_id} is pinned${when}.${blocked}`);
        }
      },
      async execute(args) {
        // 不可见（explicit 他 scope）= 视作不存在，无存在性泄漏。
        const target = visibleForTool(args.id, arguments[1]);
        if (target === undefined) throw new Error("memory not found");
        // 钉着 ≠ 会注入。这里必须跟注入侧用同一个出口判定，否则回执照样会说谎：
        // 暂停作用域的行在 enforce 档会被 scopeStateGate 剔掉，但 forgotten/archived
        // 两个标志位对此一无所知——只算这两项，一条被暂停作用域挡住的行就会报
        // injectable: true 而实际一条都没注入。filterPaused 正是那个出口（开关关、
        // 或只开观察档时它原样返回，于是此时报 true 是对的：那种状态下本来就不拦）。
        // #593 遗留缺口：pin 池整体由 pinnedInjectBudget 开关（src/service.js:1885 的
        // pinnedBudget > 0 才读表选路），而它默认 0 = 关闭。只看遗忘/归档/暂停作用域时，
        // 预算为 0 的一条回执照样报 injectable: true——钉住的动作确实成功了，但它此刻
        // 一条都不会被注入，这正是「返回成功不等于生效」。预算 0 必须报 false。
        //
        // 同一类谎话的第二处（CodeRabbit 在 #596 指出）：autoInject 才是 pin 通道的总闸
        // ——关着时 src/index.js:617 根本不注册注入器，pin 段无从执行，而回执仍会报
        // true。config schema 里它的默认值是 true（src/config.js:10），所以按「只有显式
        // false 才算关」判：拿不到已填 defaults 的 config（测试直连 createTools）时不会
        // 被误报成 false。
        //
        // 仍然没建模的：候选池侧的 type / importance / codingGate 闸（一条被钉的
        // document 行同样进不了注入块）。那几道闸随候选池变化，回执不做猜测；
        // 这里只回答「pin 这条通道此刻开不开」——报 false 也不等于这条记忆一定不在
        // 上下文里，它仍可能凭自身重要性走常规候选路进块。
        const pinnedBudget = Math.max(0, Math.min(5, Math.floor(config?.pinnedInjectBudget ?? 0)));
        const autoInjectOn = config?.autoInject !== false;
        const injectable =
          autoInjectOn &&
          pinnedBudget > 0 &&
          !target.forgotten &&
          !target.archived &&
          service.filterPaused([target]).length > 0;
        if (args.unpin === true) {
          service.unpinMemory(target.id);
          return { memory_id: target.id, pinned: false, injectable };
        }
        const row = service.pinMemory(target.id, { note: args.note });
        if (row === undefined) throw new Error("pin could not be recorded");
        return {
          memory_id: row.memory_id,
          pinned: true,
          created_at: row.created_at,
          // 没写过理由时键整个不出现（output schema 是闭合的，留 undefined 等于空壳）。
          ...(row.note === undefined ? {} : { note: row.note }),
          injectable
        };
      }
    }),

    defineTool({
      name: "memory_archive",
      description:
        "Archive a memory (hide it from active lists, search, injection and dream consolidation) or restore it. " +
        "Archived entries stay in storage and are recoverable: pass archived=false to restore, and use memory_list with " +
        "include_archived=true to find archived entries. " +
        "Only archive when the user asks, or an entry is clearly stale/no longer relevant — do not archive proactively mid-session to tidy up.",
      parameters: {
        id: { type: "string", required: true, description: "Memory id" },
        archived: { type: "boolean", description: "Archive (true, default) or restore (false) the entry" }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            memory: {
              type: "object",
              additionalProperties: false,
              properties: {
                id: { type: "string", required: true },
                archived: { type: "boolean", required: true }
              }
            }
          }
        },
        render: (_args, value) => TEXT_OUTPUT(`Memory ${value.memory.id} ${value.memory.archived ? "archived" : "restored"}.`)
      },
      async execute(args) {
        if (service.getById(args.id) === undefined) {
          throw new Error("memory not found");
        }
        const memory = service.setArchived(args.id, args.archived ?? true);
        return { memory: { id: memory.id, archived: memory.archived } };
      }
    }),

    // #471：政策轴——作用域级可逆闸门。与 memory_forget/memory_archive 的分工：
    // 那两个是事实轴的单条操作（改的是「这条记忆属于谁 / 还算不算数」，一条条来）；
    // 本工具是政策轴的按作用域操作（改的是「这一路现在通不通」，跨会话存续、
    // 松开即原样回来，一条记忆行都不动）。判断指引：整条工作线要临时静音用本工具；
    // 单条记忆不该再被想起才用 memory_forget/memory_archive。
    defineTool({
      name: "set_scope_state",
      description:
        "Press or release the reversible scope gate for one scope (issue #471): while paused, that scope's memories stay stored and unchanged but are held back from injection and dream consolidation. " +
        "This is not deletion and not forgetting — release with state=active and everything comes back exactly as it was, which is why it is the right tool for temporarily silencing a whole work stream rather than editing memories one by one. " +
        "dimension is agent or workspace; scope_value is the label itself, or * for that dimension's global gate. " +
        "Both switches (scopeState.enabled/enforce) are off by default, so setting a state has no effect on injection until the user turns them on in the panel.",
      parameters: {
        dimension: { type: "string", required: true, description: "Scope dimension to press: \"agent\" or \"workspace\"" },
        scope_value: { type: "string", required: true, description: "The scope label, or \"*\" for that dimension's global gate" },
        state: { type: "string", required: true, description: "\"paused\" presses the gate, \"active\" releases it" },
        note: { type: "string", description: "Optional short reason, stored with the decision so the next reader knows why it was pressed" }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            scope: {
              type: "object",
              additionalProperties: false,
              properties: {
                dimension: { type: "string", required: true },
                scope_value: { type: "string", required: true },
                state: { type: "string", required: true },
                // 理由要能读回来：不带它，下次读的人只知道「按下过」却不知道为什么。
                // 这与库层 setScopeState 的 note 取舍是同一条理由——不带理由的重按
                // 不抹掉旧理由，正是为了让这里读得回来。可选：从没写过就没有。
                note: { type: "string" },
                decided_at: { type: "string", required: true }
              }
            }
          }
        },
        // 回执如实回显当前值（不是回显入参）：同一个状态重复按下时 decided_at 保持
        // 首次值，回显它才看得出「这次没有真的改变什么」。
        render: (_args, value) =>
          TEXT_OUTPUT(
            `Scope ${value.scope.dimension}:${value.scope.scope_value} is now ${value.scope.state} (decided at ${value.scope.decided_at}).`
          )
      },
      async execute(args) {
        const dimension = normalizeScopeStateDimension(args.dimension);
        const scopeValue = normalizeScopeStateValue(args.scope_value);
        const state = normalizeScopeStateState(args.state);
        if (dimension === null) throw new Error("dimension must be \"agent\" or \"workspace\"");
        if (scopeValue === null) throw new Error("scope_value must be a non-empty label or \"*\"");
        if (state === null) throw new Error("state must be \"active\" or \"paused\"");
        const row = service.setScopeState({ dimension, scope_value: scopeValue, state, note: args.note });
        if (row === undefined) throw new Error("scope state could not be recorded");
        return {
          scope: {
            dimension: row.dimension,
            scope_value: row.scope_value,
            state: row.state,
            // 没写过理由时键整个不出现（而不是 note: undefined）：output schema 是
            // 闭合的，DTO 矩阵会拿真实返回值过 validateJsonSchemaValue，留一个
            // 值为 undefined 的键等于留个空壳。
            ...(row.note === undefined ? {} : { note: row.note }),
            decided_at: row.decided_at
          }
        };
      }
    }),

    // #230（#164 设计稿评审线）：document 型记忆注册——agent 产长文档的指针
    // 行铸造口。写入权分离：全文归 agent（管线对文件零读零写零改），库里只
    // 存摘要 + doc_path + evidence 三样；C2 比对去重、supersede 记账在
    // service.registerDocument（src/document.js）内完成。判断指引：调研报告/
    // 设计稿/长整理产物「存外档」用本工具；原子事实（偏好/决策/教训）仍走
    // memory_save；tag 与章节名建议用英文（跨语言稳定键），摘要正文可多语言。
    defineTool({
      name: "memory_register_document",
      description:
        "Register an agent-authored document (research report, design doc, long digest) into memory as a pointer row. " +
        "Write-ownership split: the full text stays agent-owned on disk — the pipeline never reads or rewrites it; the DB " +
        "stores only the summary + doc_path + evidence. Validates the file exists (absolute path, non-empty regular file), " +
        "intersects evidence with real memory ids (all-fabricated evidence is rejected; unknown ids are dropped and the row " +
        "is tagged evidence_degraded), and dedupes: re-registering the same path or title supersedes the old row (the old " +
        "file is never touched; content_history stays traceable), while a merely near-duplicate summary of a different " +
        "document row is rejected — update that row instead. On success the absorbed atomic evidence rows leave the active " +
        "face in the same transaction (recoverable, nothing deleted); constraint/preference rows and other " +
        "document/summary rows are never auto-archived, and keep_evidence_active: true opts out. Ids this same document " +
        "absorbed on an earlier version still count as its evidence, so re-registering a new version is not read as " +
        "fabricated evidence. Use for 'where is the conclusion doc for this project?' " +
        "lookups; atomic facts still go to memory_save.",
      parameters: {
        path: { type: "string", required: true, description: "Absolute path of the document file (~ is expanded); must already exist as a non-empty regular file. The full text stays agent-owned — this pipeline never touches it." },
        title: { type: "string", required: true, description: "Short unique title (English recommended: it is the cross-language stable dedupe/supersede key)" },
        summary: { type: "string", required: true, description: "One-paragraph summary stored in the DB and used for injection (any language)" },
        tags: { type: "array", items: { type: "string" }, description: "Optional tags (English recommended)" },
        importance: { type: "integer", description: "1-5 (default 3); the summary row injects at the next-priority tier within documentInjectBudget when importance >= threshold" },
        evidence: { type: "array", items: { type: "string" }, description: "Memory ids this document is grounded in (atomic facts, not other pointer rows); each is verified against the store — fabricated evidence is rejected, unknown/archived ids are dropped and the row is tagged evidence_degraded, except ids this same document absorbed on an earlier version, which stay its evidence. On success the absorbed atomic rows leave the active face unless keep_evidence_active is true." },
        keep_evidence_active: { type: "boolean", description: "Opt out of archiving the evidence rows absorbed by this document. Default false: after a successful registration the absorbed atomic rows leave the active face (recoverable, nothing deleted; constraint/preference rows and other document/summary rows are never auto-archived)." },
        source: { type: "string", description: "Optional provenance" },
        sensitivity: { type: "string", description: "Optional sensitivity label (free-form, e.g. personal). Part of the supersede matching key — same path/title with a different sensitivity stays a separate document." },
        agent_scope: { type: "string", description: "Optional explicit agent-scope declaration (issue #170): 'global' or '*' makes this document visible to every agent; any other value narrows it to that label. Overrides the automatic carrier label for this write; honored even when automatic scope labeling is disabled." },
        workspace_scope: { type: "string", description: "Optional explicit workspace-scope declaration (issue #170): 'global' or '*' makes this document visible in every workspace; any other value narrows it to that label. Overrides the automatic carrier label for this write; honored even when automatic scope labeling is disabled." }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            action: { type: "string", required: true, enum: ["created", "superseded"] },
            id: { type: "string", required: true },
            superseded_id: { type: "string" },
            evidence_kept: { type: "integer", required: true },
            evidence_dropped: { type: "integer", required: true },
            evidence_archived: { type: "integer", required: true },
            degraded: { type: "boolean", required: true }
          }
        },
        render: (_args, value) => {
          const sup = value.superseded_id ? ` (supersedes ${value.superseded_id})` : "";
          const ev = ` | evidence: ${value.evidence_kept} kept, ${value.evidence_dropped} dropped, ${value.evidence_archived} archived${value.degraded ? " [degraded]" : ""}`;
          return TEXT_OUTPUT(`document ${value.action}: ${value.id}${sup}${ev}`);
        }
      },
      async execute(args, exec) {
        // scope 标注与 memory_save 同款（#170）：默认会话身份自动标注，显式
        // 参数逐维覆盖。校验/去重/supersede 全在 service.registerDocument。
        const scope = resolveSessionScope(exec);
        // 硬墙（2026-11-15）：命中 config.scopeHardWallWorkspaces 的工作区，
        // 自动标注改盖 explicit 章——auto 只吃软加权，圈不住（见 stampScope）。
        const { agentLabel, workspaceLabel } = stampScope(scope, args);
        // strictScope（#170 复核项 4 同款无存在性泄漏）：他 scope 的 evidence id
        // 按「不存在」处理——注册器用全局 getById 求交，看不见的行在这里先标出，
        // 与 unknown/archived 同落 dropped，不进持久化 evidence（不得为跨 scope
        // id 建立引用）。
        const hiddenEvidence = [];
        if (config?.strictScope === true && scope && Array.isArray(args.evidence)) {
          for (const raw of args.evidence) {
            const id = String(raw ?? "").trim();
            if (!id) continue;
            const row = service.getById(id);
            if (row && !service.isVisibleInScope(row, scope)) hiddenEvidence.push(id);
          }
        }
        const result = await service.registerDocument({
          path: args.path,
          title: args.title,
          summary: args.summary,
          tags: args.tags ?? [],
          ...(args.importance !== undefined ? { importance: args.importance } : {}),
          evidence: args.evidence ?? [],
          source: args.source ?? "tool",
          ...(args.sensitivity !== undefined ? { sensitivity: args.sensitivity } : {}),
          ...(agentLabel ? { agent_scope: agentLabel.value, agent_scope_source: agentLabel.source } : {}),
          ...(workspaceLabel ? { workspace_scope: workspaceLabel.value, workspace_scope_source: workspaceLabel.source } : {})
        }, {
          hiddenEvidenceIds: hiddenEvidence,
          // 默认开着归档（#275 拍板 5）；agent 显式要保留活跃面时走 keep_evidence_active。
          archiveEvidence: args.keep_evidence_active !== true
        });
        return {
          action: result.action,
          id: result.memory.id,
          ...(result.superseded ? { superseded_id: result.superseded.id } : {}),
          evidence_kept: result.evidence_kept,
          evidence_dropped: result.evidence_dropped,
          evidence_archived: result.evidence_archived,
          degraded: result.degraded
        };
      }
    }),

    // #231 第二批：agent 主动整理接口的调用入口。引擎在 src/organize.js（PR #267），
    // 当时刻意「不进工具列表、不加独立 opt-in 开关——#249 到位时只差注册工具一步」，
    // 本条就是那一步。工具描述是 agent 侧唯一的协议说明，所以两步规则（apply 必须带
    // 真实 run_id、筛除=discard 不删任何东西、archive 可恢复）都写在这里：本体已经
    // 强制了这些，描述的作用是让第一次调用就成功，而不是靠被拒后试错。
    defineTool({
      name: "memory_organize",
      description:
        "Close out a stretch of work: compare candidate memories against the store first, then land only what you decide to keep. " +
        "Two steps through one tool. mode=dryRun (default) takes `candidates` and answers one verdict per candidate — exact / near / new — with the " +
        "matched row when there is one; it writes NO memories, only an audit receipt. mode=apply takes that report's `run_id` plus one decision per " +
        "candidate (save | discard) and may archive a row the report flagged as superseded (action=archive with that matched id). " +
        "apply is rejected without a real run_id, and a report can be applied only once: candidates that were never compared cannot be written, and " +
        "a row the report never matched cannot be archived. Discard keeps a candidate out and deletes nothing; archive is recoverable and never " +
        "physically removes a row. This tool exists only when organizeEnabled is on (off by default, and off in lightweight mode) — if it is missing " +
        "from your tool list the user has not enabled it. For a single write use memory_save instead.",
      parameters: {
        mode: { type: "string", description: '"dryRun" (default: compare and report, writes nothing) or "apply" (land the decisions of a reported dryRun)' },
        candidates: {
          type: "array",
          // 宿主强制的 JSON Schema 子集要求 object 显式声明 additionalProperties，
          // 所以候选字段在这里逐键写死：scope **来源**两列（*_scope_source）故意不给
          // ——那是可信调用层盖的章，不是模型可自选的内容。
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              type: { type: "string", required: true, description: "Memory type (project / preference / constraint / ... ; 'document' is rejected here — it is minted by memory_register_document)" },
              title: { type: "string", required: true, description: "Short stable title — part of the dedupe key (type + title + scope)" },
              content: { type: "string", required: true, description: "The body that would be stored" },
              importance: { type: "integer", description: "1-5 (default 3)" },
              tags: { type: "array", items: { type: "string" }, description: "Optional tags" },
              sensitivity: { type: "string", description: "Optional per-candidate sensitivity, overriding the payload-level default" },
              agent_scope: { type: "string", description: "Optional per-candidate agent scope, overriding the payload-level default" },
              workspace_scope: { type: "string", description: "Optional per-candidate workspace scope, overriding the payload-level default" }
            }
          },
          description: "dryRun only: candidates to compare (hard cap 50 per call — this is for closing out a work stretch, not bulk import). Candidates missing type/title/content, or of type document, come back in `skipped`."
        },
        run_id: { type: "string", description: "apply only: the run_id returned by the dryRun report you are acting on" },
        decisions: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              action: { type: "string", required: true, enum: ["save", "discard", "archive"], description: 'save writes the candidate at `index` through the normal dedupe path (an existing row with the same key is merged, not duplicated); discard keeps it out and deletes nothing; archive hides the row at `id` (recoverable, and only legal for a row this report matched)' },
              index: { type: "integer", description: "save | discard: the candidate index from the dryRun report" },
              id: { type: "string", description: "archive: id of the matched row to archive" }
            }
          },
          description: "apply only: one entry per candidate you judged. Entries whose index the dryRun never accepted are reported in `skipped`."
        },
        sensitivity: { type: "string", description: "dryRun only: payload-level default sensitivity label for candidates that do not set their own (also the scope dimension the comparison runs within)" },
        agent_scope: { type: "string", description: "dryRun only: payload-level default agent scope for candidates that do not set their own. 'global' or '*' widens visibility to every agent; any other value narrows it. Defaults to this session's auto-stamped agent label when scope labeling is on (same rule as memory_save)." },
        workspace_scope: { type: "string", description: "dryRun only: payload-level default workspace scope for candidates that do not set their own. 'global' or '*' widens visibility to every workspace; any other value narrows it. Defaults to this session's auto-stamped workspace label when scope labeling is on." }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            // mode 是判别键：两种分支的返回键集不同，渲染与调用方都要靠它分流。
            mode: { type: "string", required: true, enum: ["dryRun", "apply"] },
            run_id: { type: "string", required: true },
            status: { type: "string", required: true },
            skipped: {
              type: "array",
              required: true,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  index: { type: "integer", required: true },
                  action: { type: "string" },
                  error: { type: "string", required: true },
                  ids: { type: "array", items: { type: "string" } }
                }
              }
            },
            // --- dryRun 分支 ---
            created_at: { type: "string" },
            counts: {
              type: "object",
              additionalProperties: false,
              properties: {
                total: { type: "integer", required: true },
                exact: { type: "integer", required: true },
                near: { type: "integer", required: true },
                new: { type: "integer", required: true },
                skipped: { type: "integer", required: true },
                truncated: { type: "integer", required: true }
              }
            },
            items: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  index: { type: "integer", required: true },
                  type: { type: "string", required: true },
                  title: { type: "string", required: true },
                  verdict: { type: "string", required: true, enum: ["exact", "near", "new"] },
                  // match.sim 只在向量档命中时出现（exact 档无相似度可报）；
                  // 归档目标必须是报告里出现过的 id，所以这条链接就是 archive 的凭据。
                  match: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                      id: { type: "string", required: true },
                      title: { type: "string", required: true },
                      sim: { type: "number" }
                    }
                  }
                }
              }
            },
            // --- apply 分支 ---
            dry_run_id: { type: "string" },
            saved: { type: "integer" },
            merged: { type: "integer" },
            discarded: { type: "integer" },
            archived: { type: "integer" },
            memory_ids: { type: "array", items: { type: "string" } },
            degraded: { type: "boolean" }
          }
        },
        render: (_args, value) => {
          if (value.mode === "apply") {
            return TEXT_OUTPUT(
              `organize applied (${value.run_id}, report ${value.dry_run_id}): ${value.saved} saved, ${value.merged} merged, ` +
              `${value.archived} archived, ${value.discarded} discarded${value.skipped.length ? ` | ${value.skipped.length} skipped` : ""}.`
            );
          }
          const c = value.counts;
          return TEXT_OUTPUT(
            `organize dryRun ${value.run_id}: ${c.total} compared — ${c.new} new, ${c.exact} exact, ${c.near} near` +
            `${c.skipped ? `, ${c.skipped} rejected` : ""}${c.truncated ? `, ${c.truncated} over the cap not compared` : ""}. ` +
            `Nothing was written; pass this run_id with your decisions to memory_organize mode=apply.`
          );
        }
      },
      async execute(args, exec) {
        const mode = String(args?.mode ?? "dryRun").trim();
        const scope = resolveSessionScope(exec);
        // 载荷级缺省与 memory_save 同源：显式参数盖 explicit 章，否则吃会话自动标注
        // 盖 auto 章。少了这一步，整理接口就成了第二条「写进库却不带 scope」的通道
        // ——candidates 会全部落在未标注（全局可见）那一档。
        // 硬墙（2026-11-15）：命中名单同样升级成 explicit（stampScope 三处共用）。
        const { agentLabel, workspaceLabel } = stampScope(scope, args);
        const hiddenIds = [];
        if (mode === "apply" && config?.strictScope === true && scope && Array.isArray(args.decisions)) {
          // #170 复核项 4 的口径延伸（register_document 的 hiddenEvidenceIds 同形）：
          // 他 scope 的 explicit 行按「不存在」处理，由**可信调用层**算好传入，绝不
          // 取 payload 里的字段——那是调用方可自选的内容，不是授权。少了这一段，
          // archive 就成了第二条绕过 scope 治理的改库通道。
          for (const decision of args.decisions) {
            if (String(decision?.action ?? "").trim() !== "archive") continue;
            const id = String(decision?.id ?? "").trim();
            if (!id) continue;
            const row = service.getById(id);
            if (row && !service.isVisibleInScope(row, scope)) hiddenIds.push(id);
          }
        }
        const result = await service.organize(
          {
            mode,
            ...(args.candidates !== undefined ? { candidates: args.candidates } : {}),
            ...(args.run_id !== undefined ? { run_id: args.run_id } : {}),
            ...(args.decisions !== undefined ? { decisions: args.decisions } : {}),
            ...(args.sensitivity !== undefined ? { sensitivity: args.sensitivity } : {}),
            ...(agentLabel ? { agent_scope: agentLabel.value, agent_scope_source: agentLabel.source } : {}),
            ...(workspaceLabel ? { workspace_scope: workspaceLabel.value, workspace_scope_source: workspaceLabel.source } : {})
          },
          { hiddenIds }
        );
        if (mode === "apply") {
          return {
            mode: "apply",
            run_id: result.run_id,
            dry_run_id: result.dry_run_id,
            status: result.status,
            saved: result.saved,
            merged: result.merged,
            discarded: result.discarded,
            archived: result.archived,
            memory_ids: result.memory_ids,
            skipped: result.skipped,
            degraded: result.degraded
          };
        }
        // dryRun 的落点必须过一遍调用方的可见性。`agent_scope` / `workspace_scope`
        // 是模型自己给的参数，而 `organize.dryRun` 的比对只看三列**值**（不看
        // `*_scope_source`、不调 `isVisibleInScope`）——不过这一关，dryRun 就成了
        // 「那一档有没有这个标题」的探测口：#170 复核项 4 给 memory_get / memory_delete
        // 的口径是「不存在」，这里也按不存在说，落点一个键都不带。
        // counts 跟着重算：留着引擎那份计数，`exact: 1` 配一个不带 match 的条目本身就是
        // 存在性oracle，等于把泄露从 id 挪到计数器。审计行仍存原始落点（那是给操作者看的
        // 证据面），apply 侧另有 hiddenIds 挡归档。
        const visibleItems = result.items.map((item) => {
          const match = item.match && visibleUnderStrictScope(service.getById(item.match.id), exec) ? item.match : null;
          return {
            index: item.index,
            type: item.type,
            title: item.title,
            verdict: match ? item.verdict : "new",
            ...(match ? { match: { id: match.id, title: match.title, ...(match.sim != null ? { sim: match.sim } : {}) } } : {})
          };
        });
        const verdictCount = (verdict) => visibleItems.filter((i) => i.verdict === verdict).length;
        return {
          mode: "dryRun",
          run_id: result.run_id,
          created_at: result.created_at,
          status: result.status,
          counts: {
            total: visibleItems.length,
            exact: verdictCount("exact"),
            near: verdictCount("near"),
            new: verdictCount("new"),
            skipped: result.counts.skipped,
            truncated: result.counts.truncated
          },
          items: visibleItems,
          skipped: result.skipped
        };
      }
    }),

    // 运行时口子（issue #131 / PR-C）。
    //
    // 为什么要有这个工具：mneme 的取向是「本体保持完善但轻量；重的功能存在、默认不开、不被依赖」。
    // 本地向量化就是那个重功能 —— 它需要额外一份运行时（解包后数百 MB）。面板上有按钮，但用户
    // 可能根本不看面板；这时 agent 需要一个入口，能先查状态、把代价告诉用户，再按需取回。
    //
    // 关于「要不要直接 provision」：它会联网、可能传几十到上百 MB、耗时数分钟。所以工具描述里
    // 明确要求先告知用户；只有在用户已经表示要本地向量化时才直接动手。
    defineTool({
      name: "memory_runtime",
      description:
        "Inspect or provision the LOCAL inference runtime that dsh-mneme's local (offline) embedding and rerank need: " +
        "the transformers + onnxruntime dependency closure, hundreds of MB unpacked. It is deliberately NOT a default " +
        "dependency — mneme's core stays lightweight and local vectorization is opt-in — so this tool is the hook that " +
        "makes the heavy capability available on demand. Use action=status first: it is read-only and reports whether " +
        "the runtime is ready plus what provisioning would cost. action=provision tries, in order: (1) adopting an " +
        "existing copy from this profile's node_modules (no network; hardlinked when on the same volume, so no extra " +
        "disk), (2) a configured local .tgz directory, (3) downloading from the npm registry against a pinned manifest, " +
        "verifying every tarball's sha512. Provisioning can transfer tens to hundreds of MB and take minutes: unless " +
        "the user has already asked for local vectorization, tell them that cost before calling it. action=verify loads " +
        "the runtime and runs one real inference (strictly offline, so the model must already be cached).",
      parameters: {
        action: { type: "string", enum: ["status", "provision", "verify"], required: true, description: "status = read-only; provision = fetch/adopt the runtime; verify = run one real inference" },
        overwrite: { type: "boolean", description: "provision only: replace an existing payload (use when repairing a broken one)" }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            summary: { type: "string", required: true },
            status: { type: "string", required: true },
            cost: { type: "string", required: true },
            strategy: { type: "string" },
            payloadId: { type: "string" },
            packages: { type: "integer" },
            files: { type: "integer" },
            bytes: { type: "integer" },
            dimension: { type: "integer" },
            reason: { type: "string" }
          }
        },
        render: (_args, value) => TEXT_OUTPUT(value.summary)
      },
      async execute(args) {
        const runtimeDir = config?.runtimeDir ?? "";
        const manifest = loadRuntimeManifest();
        const forPlatform = Array.isArray(manifest?.packages) ? manifest.packages.filter((pkg) => matchesPlatform(pkg, process.platform, process.arch)) : null;
        const cost =
          `Local vectorization needs an extra local inference runtime (transformers + onnxruntime closure, ` +
          `hundreds of MB unpacked${forPlatform ? `, ${forPlatform.length} packages for this platform` : ""}). ` +
          `It is not a default dependency: provisioning adopts an existing copy when possible, otherwise downloads it.`;

        if (args.action === "provision") {
          const result = await provisionRuntime({
            hostModulesDir: hostModulesDir(import.meta.url),
            runtimeDir,
            localTarballDir: config?.runtimeTarballDir ?? "",
            mirror: config?.runtimeMirror ?? "",
            overwrite: args.overwrite === true,
            manifest
          });
          return {
            summary: result.ok
              ? `Runtime ${result.strategy === "download" ? "downloaded from npm" : "adopted from this machine"}: ` +
                `${result.packages} packages / ${result.files} files. Local embedding can be used after a DSH reload.`
              : `Could not provision the runtime: ${result.reason}`,
            status: result.ok ? "available" : "failed",
            cost,
            strategy: result.strategy,
            ...(result.payloadId ? { payloadId: result.payloadId } : {}),
            ...(result.packages === undefined ? {} : { packages: result.packages }),
            ...(result.files === undefined ? {} : { files: result.files }),
            ...(result.bytes === undefined ? {} : { bytes: result.bytes }),
            ...(result.reason ? { reason: result.reason } : {})
          };
        }

        if (args.action === "verify") {
          const candidate = resolveRuntimeEntry({ runtimeDir: runtimeDir || undefined });
          if (candidate === null) {
            return { summary: "No usable runtime payload to verify.", status: "missing", cost };
          }
          // 验的必须是用户真实在用的那一份：缓存目录与嵌入模型都跟配置走。空目录交给 verify
          // 自己补默认值（「空 = ~/.dsh/mneme/models」是配置与文档的约定，嵌入侧同一份解析）；
          // 模型不给会让 verify 恒探默认小模型，用户换了模型时这份结论就不是他实际使用的那份（#387）。
          const report = await verifyPayload(candidate.dir, {
            cacheDir: config?.embedModelCacheDir,
            model: config?.localEmbedModel || undefined
          });
          return {
            summary: report.ok
              ? `Runtime verified: real inference succeeded (dim ${report.functional.dim}, ${report.functional.rows} rows, ` +
                `${report.functional.elapsedMs}ms, offline). Integrity: ${report.integrity.status}.`
              : `Runtime verification failed — structural: ${report.structural.ok}, functional: ${report.functional.ok} (${report.functional.reason}).`,
            status: report.ok ? "verified" : "failed",
            cost,
            payloadId: candidate.payloadId,
            ...(report.functional.dim ? { dimension: report.functional.dim } : {}),
            ...(report.ok ? {} : { reason: report.functional.reason })
          };
        }

        // status：只读，且刻意不加载模型（那要几百毫秒且碰缓存）。报告要给到 agent 足够的信息去
        // 决定「要不要打扰用户」。
        const report = describeLocalRuntime({ runtimeDir: runtimeDir || defaultRuntimeDir() });
        return {
          summary:
            `Local inference runtime: ${report.status}` +
            (report.payloadId ? ` (${report.payloadId}, ${report.procedure ?? "?"}, ${report.materialize ?? "?"})` : "") +
            `. ${report.status === "available" ? "Local embedding/rerank can be used." : "Local embedding is unavailable — " + (report.hint ?? "")}`,
          status: report.status,
          cost,
          ...(report.payloadId ? { payloadId: report.payloadId } : {}),
          ...(forPlatform ? { packages: forPlatform.length } : {}),
          ...(report.reason ? { reason: report.reason } : {})
        };
      }
    }),

    // --- chorography（仓库地志）只读工具（M1，spec §7）------------------
    // 三个全只读（红线 3：写操作一个不注册——生成只走 dsh-mneme-choro CLI，
    // 那是人按的按钮，不是模型的权利）。默认不在场：chorographyEnabled 关着时
    // 走下面的 hiddenTools 闸，模型连名字都看不到（与 memory_organize 同款反向
    // 语义）。执行器包 sessionGate 由注册循环统一做——仓库地志是文档不是会话
    // 派生内容，无痕会话里被一并关掉是保守取向，可接受。
    defineTool({
      name: "choro_module_map",
      description: "Show the chorography module map of a registered repository: module list (slug, title, file count, status) and cross-module dependency edges. Read-only. Use it to orient yourself in a codebase before reading pages; requires the user to have enabled chorography and generated the wiki (T0 skeleton).",
      parameters: {
        repo: { type: "string", description: "Repository id or display name; omit when exactly one repository is registered" }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            repo: { type: "string", required: true },
            modules: { type: "array", required: true, items: { type: "object", additionalProperties: true } },
            edges: { type: "array", required: true, items: { type: "object", additionalProperties: true } }
          }
        },
        render: (_args, value) => {
          const mods = value.modules ?? [];
          const edges = value.edges ?? [];
          const lines = mods.map((m) =>
            `- ${m.slug} — ${m.title}（${m.file_count} 文件${m.page_status ? `，页 ${m.page_status}` : "，无页"}）`
          );
          for (const e of edges) lines.push(`  ↳ ${e.from_slug} → ${e.to_slug} ×${e.weight}`);
          return TEXT_OUTPUT(`${mods.length} modules, ${edges.length} edges:\n${lines.join("\n")}`);
        }
      },
      async execute(args) {
        const repo = resolveChoroRepo(args?.repo);
        const { modules, edges } = choro.moduleMap(repo.id);
        return { repo: repo.name, modules, edges };
      }
    }),

    defineTool({
      name: "choro_read_page",
      description: "Read one chorography wiki page (module skeleton: file list, entries, internal/external dependencies) of a registered repository by slug. Use choro_module_map first to learn the slugs. Read-only.",
      parameters: {
        slug: { type: "string", description: "Page slug as listed by choro_module_map" },
        repo: { type: "string", description: "Repository id or display name; omit when exactly one repository is registered" }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            slug: { type: "string", required: true },
            content: { type: "string", required: true }
          }
        },
        render: (_args, value) => TEXT_OUTPUT(value.content)
      },
      async execute(args) {
        const repo = resolveChoroRepo(args?.repo);
        const page = choro.readPage(repo.id, args?.slug);
        if (!page) {
          throw new Error(`Page ${JSON.stringify(args?.slug ?? "")} was not found. Use choro_module_map to list page slugs.`);
        }
        if (page.error === "page-missing") {
          throw new Error(`Page ${JSON.stringify(page.slug)} is missing from disk (${page.relPath}). Check the local checkout or run ${CHORO_CLI ? `\`${CHORO_CLI}\`` : "`dsh-mneme-choro <repo> --apply`"} to rebuild it.`);
        }
        if (page.error) {
          throw new Error(`Page ${JSON.stringify(page.slug)} could not be read (${page.relPath}). Check the local file and its permissions.`);
        }
        return { slug: page.slug, content: page.content };
      }
    }),

    defineTool({
      name: "choro_search",
      description: "Keyword search over a repository's chorography wiki pages. Returns matching sections with page slug, section title, line number and excerpt (case-insensitive substring; matches frontmatter too — sections let you tell metadata hits from body hits). Read-only.",
      parameters: {
        query: { type: "string", description: "Keyword substring to search for" },
        repo: { type: "string", description: "Repository id or display name; omit when exactly one repository is registered" },
        module: { type: "string", description: "Restrict to one module slug" },
        limit: { type: "integer", description: "Max hits (default 20, cap 100)" }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            hits: { type: "array", required: true, items: { type: "object", additionalProperties: true } },
            unreadablePages: { type: "array", items: { type: "string" }, description: "Page slugs that could not be read during the search" }
          }
        },
        render: (_args, value) => {
          const { hits, unreadablePages } = value;
          if (hits.length === 0) return TEXT_OUTPUT("0 hits.");
          const lines = hits.map((hit) => `${hit.slug} · ${hit.section} · L${hit.line}: ${hit.excerpt}`);
          if (unreadablePages?.length) lines.push("", incompleteChoroSearch(unreadablePages));
          return TEXT_OUTPUT(lines.join("\n"));
        }
      },
      async execute(args) {
        const repo = resolveChoroRepo(args?.repo);
        const unreadablePages = [];
        const hits = choro.search(repo.id, args?.query, {
          moduleSlug: args?.module ?? null,
          limit: args?.limit,
          onUnreadablePage: (slug) => unreadablePages.push(slug)
        });
        if (unreadablePages.length === 0) return { hits };
        if (hits.length === 0) throw new Error(incompleteChoroSearch(unreadablePages));
        return { hits, unreadablePages };
      }
    })
  ];

  // Tool-exposure gate (v0.8.5): 跨会话记忆已自动注入，memory_search /
  // memory_archive 在慢/轻量模型上是多余往返，面板开关可直接隐藏工具——
  // 模型看不到就不会调，比在描述里劝它少调用更可靠。注意：live patch reload
  // 下已注册的工具不会被宿主反注册，排除只对全新会话生效。
  const hiddenTools = new Set();
  if (config?.disableMemorySearch === true) hiddenTools.add("memory_search");
  if (config?.disableMemoryArchive === true) hiddenTools.add("memory_archive");
  // #231 第二批是**反向**语义：memory_organize 默认不在场，organizeEnabled 打开才
  // 注册。仍走同一个闸门而不是在数组里条件展开——模型看不到就不会调，这比在描述里
  // 劝它别用可靠（上面那段 v0.8.5 的定性对两个方向都成立）。
  if (config?.organizeEnabled !== true) hiddenTools.add("memory_organize");
  // chorography 三个只读工具（M1）：默认不在场，chorographyEnabled 打开才注册。
  // 与 organizeEnabled 同款反向语义；queries 未装配（null）时同样藏——「开了开关
  // 但装配缺件」与「没开」对模型都是不可见，可区分性由面板路由的 409/503 负责。
  if (config?.chorographyEnabled !== true || !choro) {
    hiddenTools.add("choro_module_map");
    hiddenTools.add("choro_read_page");
    hiddenTools.add("choro_search");
  }
  // 知识库三工具（契约 §3.4）：与 choro 同款反向语义。装配缺件（kb 为 null）与没开
  // 对模型同样不可见——可区分性归路由层（503 / 409），模型侧不需要看见半个知识库。
  if (config?.kbEnabled !== true || !kb) {
    hiddenTools.add("kb_list_collections");
    hiddenTools.add("kb_search");
    hiddenTools.add("kb_read_doc");
  }

  // 知识库工具定义在 kb/tools.js。**必须过 defineTool**：那里返回的是「describe 形状」
  // （属性上的 required:true、output.schema 用 spec 写法），直接 ctx.tools.register
  // 会被宿主的 JSON Schema 校验拒（"required is not supported on type string"）——
  // 这是接线时踩到的真故障，不是可选加工。判定按 parameters.type==="object" 分：
  // 已经是 JSON Schema 的说明调用方自己包过，再包一次会把 schema 转坏。
  if (typeof kbToolDefinitions === "function") {
    for (const def of kbToolDefinitions({ kb, cfg: config })) {
      tools.push(def?.parameters?.type === "object" ? def : defineTool(def));
    }
  }

  for (const tool of tools) {
    if (hiddenTools.has(tool.name)) {
      ctx.logger?.info?.(`[dsh-mneme] tool "${tool.name}" hidden by config (disableMemorySearch/disableMemoryArchive/organizeEnabled)`);
      continue;
    }
    if (registeredTools.has(tool.name)) {
        ctx.logger?.warn?.(`[dsh-mneme] tool "${tool.name}" already registered, skipping duplicate`);
        continue;
      }
      // #539：闸门包在**注册期**，而不是在 execute 内部各写一遍。已注册的执行器
      // 不会被宿主反注册（同上面 disableMemorySearch 那段 v0.8.5 的定性），所以
      // 包一层的意义在于：热重载后 registration.sessionGate 换成新实例，旧的执行器
      // 也跟着读新的闸门，不会拿着过期 config 继续放行。
      //
      // 取会话走 sessionOf(exec) = exec.agent.session。ToolExecutionInput.agent 在
      // 宿主类型里是**可选**的，PTC 内层派发可能压根不带 agent；这种调用会拿到
      // null → isOff(null) 为 false → 放行。这是有意的：不认识调用者的工具调用
      // 不能一律拒绝（那会把正常会话也打死），闸门只对「能证明自己是谁」的调用生效。
      applySessionGate(tool, () => registration.sessionGate);
      registeredTools.add(tool.name);
      ctx.tools.register(tool);
  }

  return tools;
}
