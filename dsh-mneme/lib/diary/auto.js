/**
 * 日记的**触发侧**：让「跨天了该写一篇」变成自动发生，而不是等人想起来点按钮。
 *
 * 为什么单独一个文件：compose.js 是纯逻辑（采集/生成/落盘），触发时机、去重、
 * 错误兜底是**宿主接线**问题。混在一起会让那层不再能被测试直接驱动。
 *
 * 三条执行侧边界（与 pipeline-nudge-auto.js 同一套口径）：
 * - **不 cron，但可选定时唤醒**：判定发生在三处——turn/end、插件启动、以及
 *   diaryWriteEveryMinutes > 0 时的定时器。定时器只负责「醒来问一句今天写了没」，
 *   写不写仍由 compose 按落盘日期去重，所以一天最多一篇；缺省 0 = 关，只有前两处
 *   （＝此前行为，整日不说话就不写）；
 * - **一次只补一篇**：睡得久一点回来了也就补一篇，不许醒来一次补十篇烧配额；
 * - **失败不冒泡**：session/event 那条链上还挂着摘要与续期，日记写砸了只能 warn。
 */
import { projectRootOf } from "../pipeline-runner.js";
import { isExcludedProject } from "../distill-guard.js";
import { localDateString } from "./rollover.js";
import { sessionAgentId } from "./session-provider.js";

/** 同一项目两次判定的最短间隔：turn/end 密度很高，而一天只需写一篇。 */
export const DIARY_MIN_INTERVAL_MS = 60 * 1000;

export function createDiaryAutoRun({
  ctx = null,
  composer = null,
  logger = null,
  sessionGate = null,
  now = () => Date.now(),
  minIntervalMs = DIARY_MIN_INTERVAL_MS,
  everyMs = 0,
  listProjects = null,
  /** #613 §5：给出时触发走 agent 维度（一个 Agent 一本）；缺席维持项目维度。 */
  agentResolver = null,
  listAgents = null,
  /** #827：与 distillExcludeProjects 同一份名单——排除项目不触发、不登记、不补写。 */
  excludeProjects = []
} = {}) {
  const log = logger || (ctx && ctx.logger) || null;
  /**
   * #760：把一处失败同时写进控制台与**磁盘总账**。
   *
   * 为什么要两条腿：`log?.warn` 在桌面端等于没写——app.asar 里的插件控制台没人
   * 看得到，`%APPDATA%` 下只有 10 月的 crash 日志（#758 报告人的原话）。这次故障
   * 的实际信号是「用户自己发现今天没日记」，而那一刻离出事已经隔了一天。
   *
   * 只用 composer.noteFailure 一个口子，不给 auto.js 拼账本路径的理由：账本格式
   * （补换行、v/ts 字段）只该有一处实现。composer 缺席（旧接线/测试桩）就只剩 warn，
   * 与改动前逐字节相同。
   */
  const record = (reason, detail, extra = {}, logText = null) => {
    // 控制台那句沿用改动前的措辞（旧日志、旧测试都按它搜），账本里用 kebab 的
    // reason——两个面服务两种读法，没必要为了统一把既有的 grep 习惯改掉。
    log?.warn?.("[dsh-mneme] " + (logText || reason) + ": " + detail);
    try {
      if (composer && typeof composer.noteFailure === "function") {
        composer.noteFailure({ reason, detail, ...extra });
      }
    } catch {
      // 诊断面失败不许反过来打断派发链。
    }
  };
  let disposed = false;
  let timer = null;
  /** 定时写的钟。与 timer（setTimeout(0) 的派发器）是两回事：那个只把待判项目挪到下一帧。 */
  let ticker = null;
  /** 每个项目最近一次判定时刻。注意是「判定」不是「写过」——写过与否在 compose 里按落盘判断。 */
  const checkedAt = new Map();
  /**
   * 待判项目 → { session, trigger }。带会话是因为素材主来源就是它（见 compose 的
   * session 参数）；带 trigger 是因为重扫要如实记账「这篇是谁叫醒的」。
   */
  const pending = new Map();

  const normalize = (p) => {
    let s = String(p).replace(/\\/g, "/").replace(/\/+$/, "");
    if (/^[a-zA-Z]:\//.test(s)) s = s.toLowerCase();
    return s;
  };

  const runOne = (key, trigger, payload = null) => {
    pending.delete(key);
    if (disposed || !composer) return null;
    // #827：排除名单在入口再挡一次——runNow（面板手动/内部直调）不经过
    // schedule/onSessionEvent，只靠上面那两道挡不住。agent 维度不在这里排除：
    // 它的素材是全局记忆，按项目排除在 store.diaryMaterial 逐行做。
    if (!(payload && payload.agentMode) && isExcludedProject((payload && payload.projectRoot) || key, excludeProjects)) return null;
    checkedAt.set(normalize(key), now());
    let task;
    if (payload && payload.agentMode) {
      // #613 §5：agent 维度——素材来自全局记忆（compose 内部按 agentId 查已落定
      // 会话），projectRoot 在 agent 桶里没有意义；会话只是身份来源之一。
      task = composer.compose({
        trigger,
        agentMode: true,
        agentId: payload.agentId,
        session: payload.session ?? null
      });
    } else {
      // projectRoot 用 pending 里记的**原始**路径：normalize 的键是小写正斜杠，
      // 只配去重，不能当路径传出去（Windows 下大小写/反斜杠是用户看到的路径）。
      const projectRoot = (payload && payload.projectRoot) || key;
      const session = payload ? payload.session ?? null : null;
      // session 与 agentId 一起传：素材取会话转录，声音取这个会话的人格卡。
      // 两者必须来自同一个会话，否则会写出「A 的人格 + B 的素材」那种缝合怪。
      task = composer.compose({ trigger, projectRoot, session, agentId: sessionAgentId(session) });
    }
    // compose 是异步的（要等模型），绝不能返回给 session/event 的派发方去 await——
    // 那会把回合收尾吊在模型延迟上（本机实测 p90 五十秒级）。
    return Promise.resolve(task).catch((error) => {
      // 这里**不**再记总账：compose 自己的出口已经写了 compose-threw（#760），
      // 同一次失败记两行会让「跑过几次」失去意义。控制台的 warn 保留——两条腿
      // 各自服务不同的读法。
      log?.warn?.("[dsh-mneme] diary compose failed (" + key + "): " + String((error && error.message) || error));
      return null;
    });
  };

  const flush = () => {
    timer = null;
    if (disposed) return;
    const first = pending.entries().next();
    if (first.done) return;
    const [key, queued] = first.value;
    runOne(key, queued.trigger, queued);
    if (pending.size > 0 && !disposed) defer();
  };

  const defer = () => {
    if (disposed || timer) return;
    // 当前这一帧是宿主的 turn/end 处理链。setTimeout(0) 挪到下一个宏任务，
    // 宿主先收尾；unref 让退出不被这根定时器吊住。
    timer = setTimeout(flush, 0);
    if (typeof timer.unref === "function") timer.unref();
  };

  const schedule = (projectRoot, session = null, trigger = "rollover") => {
    // #827：排除项目在排队前就挡掉，连 pending/checkedAt 都不碰。
    if (isExcludedProject(projectRoot, excludeProjects)) return;
    const key = normalize(projectRoot);
    const last = checkedAt.get(key);
    if (last !== undefined && now() - last < minIntervalMs) return;
    if (pending.has(key)) return;
    // projectRoot 原样进 pending：key 只做去重，跑的时候要原始路径。
    pending.set(key, { session, trigger, projectRoot });
    defer();
  };

  const scheduleAgent = (agentId, payload = {}, trigger = "rollover") => {
    const key = "agent:" + String(agentId);
    const last = checkedAt.get(key);
    if (last !== undefined && now() - last < minIntervalMs) return;
    if (pending.has(key)) return;
    // #758：**agentId 必须进 pending**。flush 取出的 queued 对象就是 runOne 唯一的
    // 输入，runOne 从 payload.agentId 取身份——这里漏了它就一路传 undefined 下去：
    // diaryAgentDir 拿空 id 返回 null → compose 落 agent-invalid → 而 auditFile 也
    // 是 null（root 为空时不算），连那条 skip 都写不出来。表现就是「桶建好了也
    // 一样毫无动静、runs.jsonl 一行没有」，与 issue 里手工建桶后仍无产出的现象一致。
    pending.set(key, { ...payload, agentId, agentMode: true, trigger });
    defer();
  };

  const onSessionEvent = (session, event) => {
    if (disposed) return;
    if (sessionGate?.isOff(session)) return;
    // #827：排除项目在 agentResolver 之前挡掉——不登记 sessions.json、不写
    // runs.jsonl、不排队。判定与蒸馏门卫共用 isExcludedProject（同一个 cwd 口径）。
    if (isExcludedProject(session?.header?.cwd, excludeProjects)) return;
    if (!event || event.type !== "turn/end") return;
    // #795：**项目维度不再由 turn/end 触发**，这条路径现在只有 agent 维度。
    //
    // 这里原本写着「有解析器走 agent 维度、解析器缺席维持项目维度」，但
    // `agentResolver` 由 src/index.js 无条件传入，而 settleAgent → resolveAgentId
    // 的四个返回分支（已落定 / 标题前缀命中 / preset / `_unnamed`）**没有一个返回
    // null 或空串**——于是 `if (resolved && resolved.agentId)` 恒真，紧随其后的
    // `if (resolved !== null) return;` 与再往下的 projectRootOf 分支在任何机器上
    // 都走不到。留着它不是「保留了项目维度的能力」，是留了一段读起来像有、实际
    // 永远不执行的代码，而 CHANGELOG 0.16.0 那句「agentResolver 缺席时维持项目
    // 维度」正是照这段写的。
    //
    // 两个桶同时写会重复消耗 token，#613 本来就是往 agent 维度改的，所以这里
    // 不做「恢复项目维度」——存量项目桶只读保留（面板仍能翻、能导出），新写入
    // 一律进 agent 桶。解析器真的缺席时（旧接线 / 纯测试）也不回落到项目维度：
    // 那种情况下没有任何身份可言，写出来的只会是 `_unnamed` 桶里的一堆无名正文。
    if (!agentResolver) return;
    let resolved = null;
    try {
      resolved = agentResolver(session);
    } catch (error) {
      // 这条失败发生在「还不知道身份」的时候，但它未必与项目无关：会话带着
      // header.cwd 时，项目页应该看得到这一行（否则项目页永远只报自己的毛病，
      // 而真正让今天没写的是身份解析这一下）。读取本身再包一层——诊断面不许
      // 因为诊断自己抛错而丢掉整条记录。
      let projectRoot = null;
      try {
        projectRoot = projectRootOf(session);
      } catch { projectRoot = null; }
      record(
        "agent-resolve-failed",
        String((error && error.message) || error),
        {
          trigger: "turn-end",
          // 这一刻还不知道是谁，但**这次运行确实走的是 agent 维度**（解析器在场才会
          // 进来）。不标 agentMode 的话，agent 页按 agentOnly 问总账永远问不到这一行
          // ——而那正是「连桶都没有时用户最该看到的原因」。
          agentMode: true,
          sessionId: session && typeof session === "object" ? (session.id ?? null) : null,
          ...(projectRoot ? { projectRoot } : {})
        },
        "diary agent resolve failed"
      );
      return;
    }
    // 解析器在场却不给身份：这是解析器本身的契约问题，不是「改走项目维度」的
    // 信号。记一笔，别静默。
    if (!resolved || !resolved.agentId) {
      record(
        "agent-resolve-empty",
        "agentResolver returned no agentId",
        {
          trigger: "turn-end",
          agentMode: true,
          sessionId: session && typeof session === "object" ? (session.id ?? null) : null
        },
        "diary agent resolve returned no agentId"
      );
      return;
    }
    scheduleAgent(resolved.agentId, { session });
  };

  const unsubscribe = ctx && typeof ctx.on === "function" ? ctx.on("session/event", onSessionEvent) : null;

  /**
   * 定时写：每隔 everyMs 醒来问一次「今天写了没」。
   *
   * 为什么需要它：原来的判定全挂在 turn/end 上，等于「你不说话它就不写」。桉桉
   * 2026-11-09 说的「日记本按理来说应该需要定时写」就是这件事。唤醒后走的是同一条
   * schedule → compose 路径，去重仍在 compose 里按落盘日期做，所以：
   * - 一天最多一篇（跟手点「写一篇」共用那个去重）；
   * - 失败只 warn，不打断宿主（session/event 那条链上还挂着摘要与续期）；
   * - 醒来时不知道该扫哪个项目就什么都不做——宁可漏一次，不猜别人的项目根。
   *
   * 不用 setInterval 的理由：写完一篇要等模型（本机 p90 五十秒级），固定节拍会在
   * 慢的那次之后立刻再来一次。这里改成「跑完再排下一次」，天然不重叠。
   */
  const tick = async () => {
    if (disposed) return;
    ticker = null;
    if (!composer || everyMs <= 0) return;
    try {
      // #613 §5：agent 维度在位时，定时巡检扫的是 agent 名单（素材来自全局记忆，
      // 不需要会话在场）；否则维持项目清单（v0.13 行为）。
      if (agentResolver) {
        const agents = typeof listAgents === "function" ? listAgents() : [];
        const list = Array.isArray(agents) ? agents.filter(Boolean) : [];
        for (const agentId of list) {
          if (disposed) break;
          scheduleAgent(agentId, {}, "timer");
        }
      } else {
        const projects = typeof listProjects === "function" ? listProjects() : [];
        const list = Array.isArray(projects) ? projects.filter(Boolean) : [];
        for (const projectRoot of list) {
          if (disposed) break;
          // 同一个项目由 turn/end 刚判过就不必再判（minIntervalMs 已经在 schedule 里
          // 拦了一道，这里只是省掉一次 map 写入）。
          schedule(projectRoot, null, "timer");
        }
      }
    } catch (error) {
      // 运行域跟着这一轮实际扫的名单走：扫的是 agent 名单就是 agent 域。不标的话
      // agent 页按 agentOnly 问不到它，而「名单本身就炸了」恰恰是那次没写的正因。
      record("timer-scan-failed", String((error && error.message) || error), { trigger: "timer", agentMode: !!agentResolver }, "diary timer scan failed");
    }
    arm();
  };

  const arm = () => {
    if (disposed || everyMs <= 0 || ticker) return;
    ticker = setTimeout(() => {
      Promise.resolve(tick()).catch((error) => {
        record("timer-tick-failed", String((error && error.message) || error), { trigger: "timer", agentMode: !!agentResolver }, "diary timer tick failed");
      });
    }, everyMs);
    // unref：不因为一根日记的钟让宿主退不出去。
    if (typeof ticker.unref === "function") ticker.unref();
  };

  // 只有明确配了间隔才起钟。缺省 0 = 完全不起，行为与 v0.13 之前一致。
  arm();

  /**
   * 启动补写：只补上次关宿主那段时间留下的那一篇。
   *
   * 为什么是启动而不是「每隔几小时」：宿主退出期间没有任何东西在跑，唯一能知道
   * 「昨天没写」的时刻就是下次启动或下次说话。两处都判，效果对用户是一样的。
   * 不知道该补哪个项目（启动时没有会话）→ 什么都不做，等第一次 turn/end。
   */
  const catchUp = (projects = []) => {
    if (disposed || !composer) return Promise.resolve([]);
    // #613 §5：agent 维度在位时，启动补写扫 agent 名单（knownAgents——compose 的
    // 落盘去重保证一天一篇）；项目维度在 agent 模式下不再接收新写入。
    if (agentResolver) {
      const agents = typeof listAgents === "function" ? listAgents() : [];
      const list = Array.isArray(agents) ? agents.filter(Boolean) : [];
      return Promise.all(
        list.map((agentId) =>
          Promise.resolve(composer.compose({ trigger: "startup", agentMode: true, agentId })).catch((error) => {
            // 与 runOne 同理：compose 出口已经记过 compose-threw，这里只留控制台。
            log?.warn?.("[dsh-mneme] diary startup catch-up failed (" + agentId + "): " + String((error && error.message) || error));
            return null;
          })
        )
      );
    }
    // #827：项目维度的启动补写同样跳过排除项目（agent 维度不受影响：素材是全局
    // 记忆，排除按行在 store.diaryMaterial 里做）。
    const list = (Array.isArray(projects) ? projects.filter(Boolean) : []).filter((p) => !isExcludedProject(p, excludeProjects));
    return Promise.all(
      list.map((projectRoot) =>
        Promise.resolve(composer.compose({ trigger: "startup", projectRoot })).catch((error) => {
          // 同上：compose 出口已记 compose-threw。
          log?.warn?.("[dsh-mneme] diary startup catch-up failed (" + projectRoot + "): " + String((error && error.message) || error));
          return null;
        })
      )
    );
  };

  const dispose = () => {
    disposed = true;
    pending.clear();
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (ticker) {
      clearTimeout(ticker);
      ticker = null;
    }
    if (typeof unsubscribe === "function") unsubscribe();
  };
  dispose.runNow = (projectRoot, trigger = "manual", session = null) => (disposed || !projectRoot ? null : runOne(projectRoot, trigger, session));
  dispose.pendingCount = () => pending.size;
  dispose.timerArmed = () => ticker !== null;
  dispose.tickNow = () => (disposed ? Promise.resolve() : Promise.resolve(tick()));
  dispose.catchUp = catchUp;
  dispose.today = () => localDateString(new Date(now()));
  return dispose;
}
