// 记忆 section: list (search + filters + month view), detail, editor, and the
// conflict queue that mneme's own drawer keeps one click away from a memory.
import {
  FILTER_TYPE_OPTIONS,
  MINIMP_OPTIONS,
  RANGE_OPTIONS,
  SCOPE_OPTIONS,
  TYPE_OPTIONS,
  VIEW_OPTIONS,
  typeLabel,
} from "../text.js";
import { act, actions, b, badge, caption, divider, empty, fold, heading, kv, select, text, toggle } from "./common.js";

function filterBar(state) {
  return fold(
    "筛选与视图",
    [
      select(
        "类型",
        "data.filter",
        [
          { label: "全部类型", value: "all" },
          ...FILTER_TYPE_OPTIONS.map((type) => ({ label: typeLabel(type), value: type })),
        ],
        "type-filter",
      ),
      select("时间范围", "data.fRange", RANGE_OPTIONS, "set-range"),
      select("重要度", "data.fMin", MINIMP_OPTIONS, "set-minimp"),
      select("来源", "data.fScope", SCOPE_OPTIONS, "set-scope"),
      select("视图", "data.fView", VIEW_OPTIONS, "set-view"),
      toggle("语义检索", "data.fSemantic", "toggle-semantic"),
      toggle("热度优先", "data.fHeat", "toggle-heat"),
    ],
    state.filtersOpen,
  );
}

function monthsView(state) {
  const groups = Array.isArray(state.monthGroups) ? state.monthGroups : [];
  if (groups.length === 0) return [{ type: "list", items: b("data.rows") }];
  return groups.map((group) => fold(group.label, [{ type: "list", items: group.rows }], true));
}

function memoryList(state) {
  return [
    {
      type: "form",
      submit: { id: "search" },
      submitLabel: "搜索",
      children: [{ type: "textField", label: "搜索记忆", bind: "data.query", placeholder: "标题或正文，留空返回全部" }],
    },
    actions(act("新记忆", "new", undefined, "add"), act("刷新", "refresh", undefined, "refresh")),
    filterBar(state),
    ...(state.viewMode === "month" ? monthsView(state) : [{ type: "list", items: b("data.rows") }]),
    // 翻页用 App 原生的两段 segmented：每段最少 80dp、两段正好铺满一行，
    // 不会像按钮组那样折成上下两行（面板只有约 297dp 宽）。
    // 页码文案挂在 label 上（binding data.pageText），顺带替掉独立的说明行。
    // 空列表也走同一条路：视图结构在首屏就定死了，按数据决定「要不要这块」
    // 会留下错误的残影（列表已经推来 N 条，空状态块却还在），所以这里不放
    // 任何依赖数据的结构分支，只把「没有匹配」写进页码文案里。
    {
      type: "segmented",
      label: b("data.pageText"),
      bind: "data.pagePick",
      options: [
        { label: "上一页", value: "prev" },
        { label: "下一页", value: "next" },
      ],
      onChange: { id: "page" },
    },
  ];
}

function memoryDetail(state) {
  const archived = state.current?.archived === true;
  return [
    actions(
      act("返回", "back", undefined, "reply"),
      act("编辑", "edit", undefined, "edit"),
      archived ? act("恢复", "unarchive", undefined, "refresh") : act("归档", "archive", undefined, "archive"),
    ),
    text(b("data.detailTitle"), { size: "title", weight: "semibold" }),
    {
      type: "row",
      children: [
        badge(b("data.detailType"), state.detailTypeTone ?? "info"),
        text(b("data.detailStars"), { size: "caption", weight: "medium" }),
      ],
    },
    ...(state.detailConflict === true
      ? [{ type: "callout", text: "这条记忆已进入冲突队列，可在「设置 › 状态 › 冲突队列」里裁决。", tone: "warn" }]
      : []),
    kv(b("data.detailMeta")),
    fold("正文", [text(b("data.detailContent"))], true),
    fold("相关实体", [{ type: "list", items: b("data.detailEntities") }], false),
    fold(
      "来源与溯源",
      [
        actions(act("查看来源", "provenance", undefined, "history")),
        text(b("data.provenanceText"), { size: "caption" }),
      ],
      false,
    ),
    actions(act("复制", "copy", undefined, "copy"), act("插入输入框", "insert", undefined, "paste")),
    fold("删除这条记忆", [{ type: "confirm", id: "delete", confirmLabel: "删除", cancelLabel: "取消" }], false),
  ];
}

function memoryEditor(state) {
  return [
    actions(act("取消", "back")),
    {
      type: "form",
      submit: { id: "save" },
      submitLabel: "保存",
      children: [
        { type: "textField", label: "标题", bind: "data.form.title", required: true, maxLength: 200 },
        { type: "textField", label: "正文", bind: "data.form.content", multiline: true, maxLines: 6, maxLength: 2000 },
        ...(state.form?.id === "" || state.form?.id === undefined
          ? [
              select(
                "类型",
                "data.form.type",
                TYPE_OPTIONS.map((type) => ({ label: typeLabel(type), value: type })),
                "form-type",
              ),
            ]
          : [text(`类型：${typeLabel(state.form?.type)}（保存后不能改）`, { size: "caption" })]),
        { type: "stepper", label: "重要度", bind: "data.form.importance", min: 1, max: 5 },
        { type: "textField", label: "标签", bind: "data.form.tags", placeholder: "逗号分隔" },
        ...(state.form?.id === "" || state.form?.id === undefined
          ? []
          : [
              { type: "textField", label: "归属 Agent", bind: "data.form.agentScope", placeholder: "留空 = 全局" },
              { type: "textField", label: "归属工作区", bind: "data.form.workspaceScope", placeholder: "留空 = 全局" },
            ]),
      ],
    },
  ];
}

// ------------------------------------------------------------- conflict queue
// Issue #641：冲突页从「一条条待裁决的冻结对」改成「四档分诊账本 + 一档人工
// 指认」。旧页面是 v0.8 的人工裁决台：采用 A / 采用 B / 都不采用，确认后往
// 保留方正文追加「已否决」注记、把另一方归档。新的分诊设计要废掉的正是这两件
// 事——注记会把两条向量同向拉近（#533 复现过），归档让「矛盾」变成不可恢复的
// 删失。所以这里只渲染账本事实与 T4 的指认，绝不再提「注记」「归档」。
export function conflictPage(state) {
  const hasLedger = state.conflictLedgerTotal > 0;
  const tier = (label, statusKey, rowsKey) =>
    fold(
      label,
      [caption(b(`data.${statusKey}`)), { type: "list", items: b(`data.${rowsKey}`) }],
      false,
    );
  const nodes = [
    actions(act("返回", "back", undefined, "reply"), act("刷新", "refresh", undefined, "refresh")),
    heading("冲突与分诊"),
    caption(b("data.conflictLedgerModeText")),
  ];
  if (!hasLedger && state.conflictCount === 0) {
    nodes.push(empty("账本里还没有条目", "后台巩固跑完一轮、发现相似或矛盾的对之后，这里会出现四档分诊记录。", "check"));
    return nodes;
  }
  nodes.push(heading("分诊账本"));
  nodes.push(tier("T1 重复", "conflictDupStatus", "conflictDupRows"));
  nodes.push(tier("T2 跨作用域重复", "conflictCrossScopeStatus", "conflictCrossScopeRows"));
  nodes.push(tier("T3 时序演进", "conflictEvolutionStatus", "conflictEvolutionRows"));
  nodes.push(tier("T4 真矛盾", "conflictConflictStatus", "conflictConflictRows"));

  nodes.push(divider());
  nodes.push(heading("人工指认"));
  if (state.conflictPairReady !== true) {
    nodes.push(caption("真矛盾只记账、不自动处置。点上面 T4 里的一行即可在这一对之间指认；指认只落取代链或「各留各的」，不写正文、不归档。"));
  } else {
    nodes.push(
      fold(
        "版本 A",
        [
          text(b("data.conflictPairATitle"), { size: "subtitle", weight: "semibold" }),
          kv(b("data.conflictPairAMeta")),
        ],
        true,
      ),
    );
    nodes.push(
      fold(
        "版本 B",
        [
          text(b("data.conflictPairBTitle"), { size: "subtitle", weight: "semibold" }),
          kv(b("data.conflictPairBMeta")),
        ],
        false,
      ),
    );
    nodes.push(
      actions(
        act("A 成立", "conflict-ledger-choice", { winner: "a" }, "check"),
        act("B 成立", "conflict-ledger-choice", { winner: "b" }, "check"),
        act("两条都成立", "conflict-ledger-choice", { winner: "both" }, "remove"),
      ),
    );
    if (state.conflictPairPick !== "") {
      const label =
        state.conflictPairPick === "a" ? "A 成立" : state.conflictPairPick === "b" ? "B 成立" : "两条都成立";
      nodes.push({ type: "confirm", id: "conflict-ledger-win", confirmLabel: label, cancelLabel: "取消" });
      nodes.push(
        caption(
          state.conflictPairPick === "both"
            ? "确认后：这一对标为「各留各的」，不再互相提示矛盾。"
            : "确认后：被否的那条标为已取代（留链可回溯，正文与归档位都不动）。",
        ),
      );
    }
  }

  // 旧机制：只有开了「冻结人工确认」时才会有人排队。它不是本页的主角，但在
  // 有些人库里还开着，藏起来等于让人找不到出口——折起来放在最后。
  if (state.conflictCount > 0) {
    const legacy = [
      caption("这是旧的冻结人审队列，只在「冲突冻结」开着时出现。关掉冻结后，矛盾会改由上面的账本分诊处理。"),
      { type: "list", items: b("data.conflictRows") },
    ];
    if (state.conflictReady === true) {
      legacy.push(divider());
      legacy.push(
        fold(
          "版本 A",
          [
            text(b("data.conflictATitle"), { size: "subtitle", weight: "semibold" }),
            kv(b("data.conflictAMeta")),
            text(b("data.conflictAContent")),
          ],
          true,
        ),
      );
      legacy.push(
        fold(
          "版本 B",
          [
            text(b("data.conflictBTitle"), { size: "subtitle", weight: "semibold" }),
            kv(b("data.conflictBMeta")),
            text(b("data.conflictBContent")),
          ],
          false,
        ),
      );
      legacy.push(
        actions(
          act("采用 A", "conflict-pick", { winner: "a" }, "check"),
          act("采用 B", "conflict-pick", { winner: "b" }, "check"),
          act("都不采用", "conflict-pick", { winner: "none" }, "remove"),
        ),
      );
      if (state.conflictPick !== "") {
        const label = state.conflictPick === "a" ? "采用 A" : state.conflictPick === "b" ? "采用 B" : "都不采用";
        legacy.push({ type: "confirm", id: "conflict-win", confirmLabel: label, cancelLabel: "取消" });
        legacy.push(caption("确认后：保留方正文追加已否决注记，另一方归档。"));
      }
    }
    nodes.push(divider());
    nodes.push(fold(`人工队列（${state.conflictCount} 条）`, legacy, false));
  }
  return nodes;
}

export function memorySection(state) {
  if (state.page === "conflict") return conflictPage(state);
  if (state.page === "detail") return memoryDetail(state);
  if (state.page === "editor") return memoryEditor(state);
  return memoryList(state);
}
