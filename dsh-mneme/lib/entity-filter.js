// 实体目录的筛选参数。唯一一份清洗规则：store 的 SQL 与 API 的参数校验都读这里，
// 不让「目录条数」和「目录列表」各认一套类型/健康度。
export const ENTITY_KNOWN_TYPES = Object.freeze([
  "person",
  "project",
  "concept",
  "technology",
  "organization"
]);

export function isEntityType(value) {
  return value === "" || value === "all" || value === "other" || ENTITY_KNOWN_TYPES.includes(value);
}

export function isEntityHealth(value) {
  return value === "all" || value === "active" || value === "archived_only" || value === "orphan";
}

export function isEntitySort(value) {
  return value === "recent" || value === "mentions_desc" || value === "mentions_asc";
}

/**
 * 归一化 {q,type,health,sort}。非法/缺省值回到旧行为（不筛、全部、按最近出现），
 * 这样旧调用方和旧宿主不多传字段时行为不变。API 路由在此之前会显式拒绝非法值。
 */
export function normalizeEntityFilter(input = {}) {
  const raw = input && typeof input === "object" ? input : {};
  const q = typeof raw.q === "string" ? raw.q.trim() : "";
  // #807：工作区筛选（空串 = 全部）。与 /list 的 workspaceScope 同口径：
  // 选了哪个工作区，实体目录就只留「在这工作区的记忆里被 attr 或 relation
  // 任一条边提到过」的实体。只做 trim，不改大小写/分隔符——/list 的选料
  // 过滤是字面等值，两页必须按同一个标签字符串对齐。
  const workspaceScope = typeof raw.workspaceScope === "string" ? raw.workspaceScope.trim() : "";
  const rawType = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
  const type = rawType === "all" || rawType === "" ? "" : isEntityType(rawType) ? rawType : "";
  const rawHealth = typeof raw.health === "string" ? raw.health.trim().toLowerCase() : "";
  const health = isEntityHealth(rawHealth) ? rawHealth : "all";
  const rawSort = typeof raw.sort === "string" ? raw.sort.trim().toLowerCase() : "";
  const sort = isEntitySort(rawSort) ? rawSort : "recent";
  return { q, type, health, sort, workspaceScope };
}
