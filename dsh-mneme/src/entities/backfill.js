// #757 实体补抽：给「写进去时没抽到实体」的存量记忆补跑一次抽取。
//
// 为什么需要它：实体只在**写入那一刻**抽一次（service.js:400 scheduleEntityExtraction
// → entities/extractor.js），抽取失败（供应商没配、限流、流中断）时写入照常成功，但这
// 条记忆**永久没有 entity_attrs**——store.js 里 entity_attrs 只有写入点与 update 时的
// memory_id 改绑，updateMemory 不重建 attrs，也没有任何批量补抽入口。于是失败一次，
// 那条记忆的实体召回面就永久缺一块。
//
// 边界（与 backfill.js 的导入会话回填同形，理由也同源）：
//   - **默认 dry-run**：一次几千条 × 每条一次 LLM 调用，绝不能自己跑起来。dry-run 一个
//     token 都不花，只报「会动多少条、预计多少次调用、按月份分布」。
//   - **判据只有一处**：候选来自 store.listMemoriesMissingEntities，缺口统计来自
//     store.entityBackfillStats，两者同一份 SQL 条件。预估与执行两套口径是这类批量
//     任务最常见的谎（「预估 50 实跑 500」）。
//   - **不重复建边**：`relationsOnly` 那批（无 attr 但已有 relations）默认**跳过**。抽取
//     一次会连带写 relations，对已有边的记忆重跑等于给同一事实加第二条边，图谱权重
//     与 sessionCount 会跟着失真。要补它们必须显式 `includeRelationsOnly: true`，
//     且那种情况下只补 attr 的路径尚未实现——见下面 `skippedRelationsOnly` 的注释。
//   - **失败不静默**：每条失败都进 `llm_audit_logs`（trigger_source='entityBackfill'），
//     并在回执里逐条列出，不吞。
//
// #757 补齐的三件事（2026-12-20）：
//   - **真实记账**：adapter 每次流尝试收尾把 usage 回调给 extractor（onAttempt），
//     extractor 汇总进 Outcome.usage，runEntityBackfill 累加进批次总账（失败花掉的也计）。
//   - **稳定键游标**：分页改用 `(created_at, id)` 的 keyset 游标（listMemoriesMissingEntities
//     的 cursor 入参）；成功行补到 attr 后离开候选集不再让分页滑条。旧 offset 兼容保留。
//   - **限速 + 退避 + 持久 checkpoint**：批内相邻调用间隔 rateLimitMs；临时性错误
//     （限流/超时/中断）指数退避重试 maxRetries 次；每条处理完刷 checkpoint
//     （entity_backfill_checkpoint）与失败账（entity_backfill_failures）。永久性错误
//     （UNSUPPORTED_REASONING_EFFORT / NO_ADAPTER）与「成功但零实体」记 permanent=1
//     并从候选排除，不会每轮重复烧调用。
//
// TODO(#730): dream/sleep 后的小配额后台入口这轮不做——等 #730 entity_extract 成本
// 优化落地后再决定是否把它接进 dream/sleep 的配额与节流，别在睡前自启几千条补抽。
import { extractEntities } from "./extractor.js";

export const BACKFILL_TRIGGER_SOURCE = "entityBackfill";
export const BACKFILL_OPERATION_TYPE = "entity_backfill";

export const DEFAULT_LIMIT = 50;
// #757 限速与退避默认值：一次几千条 × 每条一次 LLM 调用，默认每批之间留间隔，
// 失败按指数退避重试。都是函数参数，测试可注入 0 避免等待。
export const DEFAULT_RATE_LIMIT_MS = 800;
export const DEFAULT_BACKOFF_MS = 500;
export const DEFAULT_MAX_RETRIES = 2;
// 永久性错误（重试无意义）：供应商/路由不支持（如 UNSUPPORTED_REASONING_EFFORT、
// NO_ADAPTER）——这类错误记进失败账并排除，不再每轮重复烧调用。
export const PERMANENT_ERROR_RE = /UNSUPPORTED_REASONING_EFFORT|NO_ADAPTER|reasoning[\s_]*effort|missing content|invalid memory/i;
export function isPermanentBackfillError(error) {
  return PERMANENT_ERROR_RE.test(String(error ?? ""));
}
// 值得退避重试的暂时性错误：限流、超时、流中断、5xx/网关、网络抖断。
// 解析失败（模型返回乱码）重试同一提示词收益低且有成本，不自动重试。
export const TRANSIENT_ERROR_RE = /RATE_LIMIT|rate[\s_-]*limit|429|timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|socket hang up|aborted|interrupted|50[0234]|overloaded|temporarily unavailable|fetch failed|network/i;
export function isTransientBackfillError(error) {
  return TRANSIENT_ERROR_RE.test(String(error ?? ""));
}

/** #757 scope_key：同一批筛选范围共用一个 checkpoint 行。 */
export function entityBackfillScopeKey({ createdFrom = null, createdTo = null, includeRelationsOnly = false } = {}) {
  return JSON.stringify({ createdFrom: createdFrom || null, createdTo: createdTo || null, includeRelationsOnly: includeRelationsOnly === true });
}
// 历史 entityExtract 成功行的实测均值（本机库 13,250 行）：输入 423.8 / 输出 942.9。
// 用它做估算，而不是拿 issue 正文的 317/708——那组是 30 天窗口的旧数，本机全量更大。
export const EST_INPUT_TOKENS = 424;
export const EST_OUTPUT_TOKENS = 943;

/**
 * 只读规划：数出缺口、算出要跑多少条与预计调用数。一个 token 都不花。
 *
 * @param {object} options
 * @param {object} options.store 存储层（需 listMemoriesMissingEntities + entityBackfillStats）
 * @param {object} [options.config] 已解析配置（读 entityExtractionEnabled）
 * @param {boolean} [options.includeRelationsOnly] 是否把「无 attr 但已有 relations」算进候选
 * @param {number} [options.limit] 单批上限（<=0 不限）
 * @param {number} [options.offset] 跳过多少条
 * @param {string} [options.createdFrom] created_at 下界
 * @param {string} [options.createdTo] created_at 上界
 */
export function planEntityBackfill({
  store,
  config = null,
  includeRelationsOnly = false,
  limit = DEFAULT_LIMIT,
  offset = 0,
  cursor = null,
  createdFrom = null,
  createdTo = null
} = {}) {
  if (!store || typeof store.entityBackfillStats !== "function" || typeof store.listMemoriesMissingEntities !== "function") {
    throw new Error("planEntityBackfill: store is missing listMemoriesMissingEntities / entityBackfillStats");
  }
  const stats = store.entityBackfillStats({ createdFrom, createdTo });
  const all = store.listMemoriesMissingEntities({
    // limit <= 0 时取全部：统计要报「一共多少条」，不能只数一批。
    limit: 0,
    createdFrom,
    createdTo,
    skipPermanentFailures: true
  });
  const candidates = includeRelationsOnly ? all : all.filter((row) => !row.relationsOnly);
  const skippedRelationsOnly = includeRelationsOnly ? 0 : all.length - candidates.length;
  // #757 改用稳定键游标：游标锚在 (created_at, id) 上，只取排序在游标之后的行。
  // 不再用 slice(offset)——成功行补到 attr 后会从候选集消失，OFFSET 会滑过条目。
  const after = store.parseEntityBackfillCursor ? store.parseEntityBackfillCursor(cursor) : null;
  const afterIndex = after
    ? candidates.findIndex((row) => row.created_at < after.created_at || (row.created_at === after.created_at && row.id > after.id))
    : 0;
  const fromIndex = after ? (afterIndex < 0 ? candidates.length : afterIndex) : Math.max(0, Number.isSafeInteger(offset) ? offset : 0);
  const batch = Number.isSafeInteger(limit) && limit > 0
    ? candidates.slice(fromIndex, fromIndex + limit)
    : candidates.slice(fromIndex);
  const last = batch.length ? batch[batch.length - 1] : null;
  const nextCursor = last ? `${last.created_at}|${last.id}` : (after ? `${after.created_at}|${after.id}` : null);
  const remaining = Math.max(0, candidates.length - fromIndex - batch.length);
  const enabled = config?.entityExtractionEnabled === true;
  return {
    // 抽取开关关着时真跑没有意义（每条都会因 extractor 未装配而失败）。dry-run 照样
    // 出数字——它本来就只是读数，与能不能跑无关。
    extractionEnabled: enabled,
    total: stats.total,
    relationsOnly: stats.relationsOnly,
    permanentFailures: stats.permanentFailures ?? 0,
    skippedRelationsOnly,
    pending: candidates.length,
    batchSize: batch.length,
    callsPlanned: enabled ? batch.length : 0,
    estInputTokens: enabled ? batch.length * EST_INPUT_TOKENS : 0,
    estOutputTokens: enabled ? batch.length * EST_OUTPUT_TOKENS : 0,
    cursor: after ? `${after.created_at}|${after.id}` : null,
    nextCursor,
    remaining,
    byMonth: stats.byMonth,
    byType: stats.byType,
    candidates: batch
  };
}

/**
 * 真跑（或只跑 dry-run）。
 *
 * 与 backfill.js:runBackfill 同形：dry-run 走**同一份** plan，所以「预估」与「真跑」
 * 的筛选条件不可能分叉。真跑逐条调用 extractor，每条的结果都落审计行。
 *
 * @param {object} options
 * @param {object} options.store
 * @param {object} [options.config]
 * @param {Function} [options.callLLM] extractor 需要的 callLLM(messages, options)
 * @param {object} [options.logger]
 * @param {Function} [options.saveAudit] 落 llm_audit_logs（service.saveLlmAudit）
 * @param {boolean} [options.dryRun]
 * @param {number} [options.limit]
 * @param {number} [options.offset]
 * @param {string} [options.createdFrom]
 * @param {string} [options.createdTo]
 * @param {boolean} [options.includeRelationsOnly]
 */
export async function runEntityBackfill({
  store = null,
  config = null,
  callLLM = null,
  logger = null,
  saveAudit = null,
  dryRun = true,
  limit = DEFAULT_LIMIT,
  offset = 0,
  cursor = null,
  createdFrom = null,
  createdTo = null,
  includeRelationsOnly = false,
  // #757：限速、失败退避、重试次数、持久 checkpoint。均可注入（测试传 0 跳过等待）。
  rateLimitMs = DEFAULT_RATE_LIMIT_MS,
  backoffMs = DEFAULT_BACKOFF_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  useCheckpoint = true
} = {}) {
  const scopeKey = entityBackfillScopeKey({ createdFrom, createdTo, includeRelationsOnly });
  const hasCheckpointApi = typeof store?.getEntityBackfillCheckpoint === "function"
    && typeof store?.saveEntityBackfillCheckpoint === "function";
  // 显式传 cursor 时按「新一轮」计数（不拿旧 checkpoint 的累计数）；
  // 给空串/空值视作 --reset（从头重来）；不给才自动从持久 checkpoint 续跑。
  const explicitCursor = typeof cursor === "string" && cursor !== "" ? cursor : null;
  const explicitReset = cursor !== null && cursor !== undefined;
  const storedCheckpoint = useCheckpoint && hasCheckpointApi ? store.getEntityBackfillCheckpoint(scopeKey) : null;
  const checkpoint = explicitReset ? null : storedCheckpoint;
  const checkpointCursor = checkpoint?.cursor || null;
  // 续跑：没显式传 cursor 时从持久 checkpoint 继续；显式传了以调用方为准。
  const effectiveCursor = explicitCursor ?? (useCheckpoint ? checkpointCursor : null);
  // 起点与旧 checkpoint 不同时同样按新一轮计数，累计数不叠加旧账。
  const freshStart = explicitReset || checkpointCursor !== effectiveCursor;
  const plan = planEntityBackfill({
    store, config, includeRelationsOnly, limit, offset, cursor: effectiveCursor, createdFrom, createdTo
  });
  if (dryRun) return { dryRun: true, plan, checkpoint: checkpoint ?? null };
  // 真跑的三道前置：缺一条就一条都不跑，并给出可解释的 error——「跑了 0 条但返回
  // 成功」会被调用方当成「已经补过了」，这是比失败更坏的假成功。
  if (!plan.extractionEnabled) {
    return { dryRun: false, plan, error: "entity-extraction-disabled", ran: 0, failed: 0, results: [] };
  }
  if (typeof callLLM !== "function") {
    return { dryRun: false, plan, error: "no-llm-route", ran: 0, failed: 0, results: [] };
  }
  if (plan.batchSize === 0) {
    // 候选已空：若之前是 paused（还有剩余）而这次 batchSize=0 说明游标已到末尾，
    // 把 checkpoint 标成 done，避免续跑状态永远停在 paused。
    let doneCheckpoint = null;
    if (useCheckpoint && hasCheckpointApi && checkpoint && checkpoint.status !== "done") {
      try {
        doneCheckpoint = store.saveEntityBackfillCheckpoint({
          scopeKey,
          cursor: checkpoint.cursor ?? null,
          status: "done",
          processed: checkpoint.processed ?? 0,
          succeeded: checkpoint.succeeded ?? 0,
          failed: checkpoint.failed ?? 0,
          inputTokens: checkpoint.inputTokens ?? 0,
          outputTokens: checkpoint.outputTokens ?? 0,
          startedAt: checkpoint.startedAt ?? null,
          lastError: checkpoint.lastError ?? null
        });
      } catch (error) {
        logger?.warn?.(`dsh-mneme: entity backfill checkpoint finalize failed: ${String(error)}`);
      }
    }
    return { dryRun: false, plan, ran: 0, failed: 0, results: [], inputTokens: 0, outputTokens: 0, nextCursor: null, checkpoint: doneCheckpoint ?? checkpoint ?? null };
  }

  const results = [];
  let inputTokens = 0;
  let outputTokens = 0;
  let processed = 0;
  let succeeded = 0;
  let failedCount = 0;
  let lastCursor = effectiveCursor;
  const saveCheckpoint = (status, lastError = null, freshStart = false) => {
    if (!(useCheckpoint && hasCheckpointApi)) return null;
    return store.saveEntityBackfillCheckpoint({
      scopeKey,
      cursor: lastCursor || null,
      status,
      processed: (freshStart ? 0 : checkpoint?.processed ?? 0) + processed,
      succeeded: (freshStart ? 0 : checkpoint?.succeeded ?? 0) + succeeded,
      failed: (freshStart ? 0 : checkpoint?.failed ?? 0) + failedCount,
      inputTokens: (freshStart ? 0 : checkpoint?.inputTokens ?? 0) + inputTokens,
      outputTokens: (freshStart ? 0 : checkpoint?.outputTokens ?? 0) + outputTokens,
      startedAt: freshStart ? runStartedAt : checkpoint?.startedAt ?? runStartedAt,
      lastError
    });
  };
  const runStartedAt = new Date().toISOString();
  saveCheckpoint("running", null, true);
  for (let index = 0; index < plan.candidates.length; index += 1) {
    const candidate = plan.candidates[index];
    // 限速：批次内每处理一条之前等一个间隔（第一条不等，避免白等）。
    if (index > 0 && Number.isFinite(rateLimitMs) && rateLimitMs > 0) await sleep(rateLimitMs);
    // 只把 id + content 交给 extractor：它只认这两个字段，多给的字段它也不读。
    // content 必须现查——plan 里的候选只带元数据（id/type/title/created_at），
    // 不带正文，这样 dry-run 不必把几千条正文读进内存。
    const memory = typeof store.getById === "function" ? store.getById(candidate.id) : null;
    if (!memory || typeof memory.content !== "string") {
      results.push({ id: candidate.id, status: "missing", error: "memory not found" });
      processed += 1;
      lastCursor = `${candidate.created_at}|${candidate.id}`;
      continue;
    }
    let outcome;
    let attempts = 0;
    // #757 失败退避：暂时性错误按指数退避重试 maxRetries 次；永久性错误立即停，
    // 不在这里重试，记进失败账后从此排除。
    for (;;) {
      attempts += 1;
      try {
        outcome = await extractEntities(memory, {
          store, config, callLLM, logger,
          // #757：补抽要真实 usage——把回调传给 extractor，它再挂到 adapter options。
          onAttempt: () => {}
        });
      } catch (error) {
        outcome = { ok: false, error: String(error?.message ?? error) };
      }
      if (outcome?.ok) break;
      const message = String(outcome?.error ?? "unknown");
      if (isPermanentBackfillError(message)) break;
      // 非永久且非暂时性（如解析失败）不重试，避免同一提示词反复烧调用。
      if (!isTransientBackfillError(message)) break;
      if (attempts > maxRetries) break;
      const waitMs = Number.isFinite(backoffMs) && backoffMs > 0 ? backoffMs * 2 ** (attempts - 1) : 0;
      if (waitMs > 0) await sleep(waitMs);
    }
    // extractor 每次调用都返回本次抽取（含内部各次重试）的累计 usage；真实
    // token 由 adapter 的 onAttempt 回调累加而来，失败前花掉的也一并计入。
    const usage = outcome?.usage ?? { inputTokens: 0, outputTokens: 0, calls: 0 };
    inputTokens += Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0;
    outputTokens += Number.isFinite(usage.outputTokens) ? usage.outputTokens : 0;
    processed += 1;
    lastCursor = `${candidate.created_at}|${candidate.id}`;
    if (outcome?.ok) {
      succeeded += 1;
      if (typeof store.clearEntityBackfillFailure === "function") {
        try { store.clearEntityBackfillFailure(candidate.id); } catch { /* failure ledger is best-effort */ }
      }
      const attrs = Array.isArray(outcome.attrs) ? outcome.attrs.length : 0;
      const relations = Array.isArray(outcome.relations) ? outcome.relations.length : 0;
      results.push({ id: candidate.id, status: "ran", attrs, relations, attempts, usage });
      // #757：抽取「成功」但 attrs 为空（模型返回 entities:[] 或全被 sanitize 掉）时，
      // 该行仍没有 entity_attrs，下一轮仍是候选——单条会反复烧调用。记为永久性
      // 「empty-entities」并排除，结果里明确标出原因，不伪装成已补上。
      if (attrs === 0 && typeof store.recordEntityBackfillFailure === "function") {
        try {
          store.recordEntityBackfillFailure({ memoryId: candidate.id, error: "empty-entities", permanent: true });
        } catch { /* failure ledger is best-effort */ }
      }
    } else {
      // 失败逐条落账：#757 明确要求补抽失败进 llm_audit_logs，可在面板审计页看到。
      // 审计写失败只 warn，不能反噬回填本身（同 maintenance.js:56 的口径）。
      const message = String(outcome?.error ?? "unknown");
      failedCount += 1;
      const permanent = isPermanentBackfillError(message);
      if (typeof store.recordEntityBackfillFailure === "function") {
        try {
          store.recordEntityBackfillFailure({ memoryId: candidate.id, error: message, permanent });
        } catch (error) {
          logger?.warn?.(`dsh-mneme: entity backfill failure ledger write failed: ${String(error)}`);
        }
      }
      results.push({ id: candidate.id, status: "failed", error: message, attempts, permanent, usage });
      if (typeof saveAudit === "function" && config?.llmAudit?.enabled !== false) {
        try {
          saveAudit({
            trigger_source: BACKFILL_TRIGGER_SOURCE,
            operation_type: BACKFILL_OPERATION_TYPE,
            model_id: "-",
            status: "error",
            error_message: message,
            related_memory_ids: [candidate.id]
          });
        } catch (error) {
          logger?.warn?.(`dsh-mneme: entity backfill audit write failed: ${String(error)}`);
        }
      }
    }
    // 每条处理完刷一次 checkpoint（含真实 token 与游标），中断后可从最后一条续跑。
    saveCheckpoint("running");
  }
  const ran = results.filter((item) => item.status === "ran").length;
  const failed = results.filter((item) => item.status === "failed").length;
  const missing = results.filter((item) => item.status === "missing").length;
  const exhausted = plan.remaining === 0 && plan.batchSize > 0;
  const finalCheckpoint = saveCheckpoint(exhausted ? "done" : "paused", failedCount > 0 ? `${failedCount} failed in this batch` : null);
  // 真跑的总账：一次回填一行，带真实条数与失败数。逐条的失败另有自己的行（上面），
  // 这一行只回答「这一批干了多少」——两套粒度不混。
  if (typeof saveAudit === "function" && config?.llmAudit?.enabled !== false) {
    try {
      saveAudit({
        trigger_source: BACKFILL_TRIGGER_SOURCE,
        operation_type: `${BACKFILL_OPERATION_TYPE}_run`,
        model_id: "-",
        status: failed > 0 ? "error" : "success",
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        metadata: {
          planned: plan.batchSize,
          ran,
          failed,
          missing,
          offset,
          limit,
          cursor: effectiveCursor,
          nextCursor: plan.nextCursor,
          inputTokens,
          outputTokens
        }
      });
    } catch (error) {
      logger?.warn?.(`dsh-mneme: entity backfill run receipt failed: ${String(error)}`);
    }
  }
  return {
    dryRun: false,
    plan,
    ran,
    failed,
    missing,
    results,
    inputTokens,
    outputTokens,
    nextCursor: plan.nextCursor,
    checkpoint: finalCheckpoint
  };
}
