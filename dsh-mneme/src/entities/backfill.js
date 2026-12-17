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
import { extractEntities } from "./extractor.js";

export const BACKFILL_TRIGGER_SOURCE = "entityBackfill";
export const BACKFILL_OPERATION_TYPE = "entity_backfill";

export const DEFAULT_LIMIT = 50;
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
    createdTo
  });
  const candidates = includeRelationsOnly ? all : all.filter((row) => !row.relationsOnly);
  const skippedRelationsOnly = includeRelationsOnly ? 0 : all.length - candidates.length;
  const batch = Number.isSafeInteger(limit) && limit > 0
    ? candidates.slice(Math.max(0, Number.isSafeInteger(offset) ? offset : 0), Math.max(0, offset) + limit)
    : candidates.slice(Math.max(0, Number.isSafeInteger(offset) ? offset : 0));
  const enabled = config?.entityExtractionEnabled === true;
  return {
    // 抽取开关关着时真跑没有意义（每条都会因 extractor 未装配而失败）。dry-run 照样
    // 出数字——它本来就只是读数，与能不能跑无关。
    extractionEnabled: enabled,
    total: stats.total,
    relationsOnly: stats.relationsOnly,
    skippedRelationsOnly,
    pending: candidates.length,
    batchSize: batch.length,
    callsPlanned: enabled ? batch.length : 0,
    estInputTokens: enabled ? batch.length * EST_INPUT_TOKENS : 0,
    estOutputTokens: enabled ? batch.length * EST_OUTPUT_TOKENS : 0,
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
  createdFrom = null,
  createdTo = null,
  includeRelationsOnly = false
} = {}) {
  const plan = planEntityBackfill({
    store, config, includeRelationsOnly, limit, offset, createdFrom, createdTo
  });
  if (dryRun) return { dryRun: true, plan };
  // 真跑的三道前置：缺一条就一条都不跑，并给出可解释的 error——「跑了 0 条但返回
  // 成功」会被调用方当成「已经补过了」，这是比失败更坏的假成功。
  if (!plan.extractionEnabled) {
    return { dryRun: false, plan, error: "entity-extraction-disabled", ran: 0, failed: 0, results: [] };
  }
  if (typeof callLLM !== "function") {
    return { dryRun: false, plan, error: "no-llm-route", ran: 0, failed: 0, results: [] };
  }
  if (plan.batchSize === 0) {
    return { dryRun: false, plan, ran: 0, failed: 0, results: [] };
  }

  const results = [];
  let inputTokens = 0;
  let outputTokens = 0;
  for (const candidate of plan.candidates) {
    // 只把 id + content 交给 extractor：它只认这两个字段，多给的字段它也不读。
    // content 必须现查——plan 里的候选只带元数据（id/type/title/created_at），
    // 不带正文，这样 dry-run 不必把几千条正文读进内存。
    const memory = typeof store.getById === "function" ? store.getById(candidate.id) : null;
    if (!memory || typeof memory.content !== "string") {
      results.push({ id: candidate.id, status: "missing", error: "memory not found" });
      continue;
    }
    let outcome;
    try {
      outcome = await extractEntities(memory, { store, config, callLLM, logger });
    } catch (error) {
      outcome = { ok: false, error: String(error?.message ?? error) };
    }
    if (outcome?.ok) {
      const attrs = Array.isArray(outcome.attrs) ? outcome.attrs.length : 0;
      const relations = Array.isArray(outcome.relations) ? outcome.relations.length : 0;
      results.push({ id: candidate.id, status: "ran", attrs, relations });
    } else {
      // 失败逐条落账：#757 明确要求补抽失败进 llm_audit_logs，可在面板审计页看到。
      // 审计写失败只 warn，不能反噬回填本身（同 maintenance.js:56 的口径）。
      const message = String(outcome?.error ?? "unknown");
      results.push({ id: candidate.id, status: "failed", error: message });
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
  }
  const ran = results.filter((item) => item.status === "ran").length;
  const failed = results.filter((item) => item.status === "failed").length;
  const missing = results.filter((item) => item.status === "missing").length;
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
          limit
        }
      });
    } catch (error) {
      logger?.warn?.(`dsh-mneme: entity backfill run receipt failed: ${String(error)}`);
    }
  }
  return { dryRun: false, plan, ran, failed, missing, results };
}
