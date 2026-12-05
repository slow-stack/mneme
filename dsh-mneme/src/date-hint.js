/**
 * 模型可见的时间线索：注入行与三个工具回执原来只给 updated_at（memory_get 连它
 * 都不给），而巩固合并会刷新 updated_at —— 全库实测「updated_at 比 created_at 真
 * 落后 ≥1 天」的有 656 行，最长 51 天。所以「多旧」一律看 created_at；事件本身有
 * occurred_at 时以它为准（那是「这件事什么时候发生的」，created_at 只是「什么时候
 * 被记下来」）。
 *
 * 为什么给**相对时间**而不是 `YYYY-MM-DD`（#801）：日期串是从 UTC ISO 串切前十位
 * 得来的，而读它的模型活在宿主本地时区里。UTC+8 的凌晨（本地 00:00–08:00，占一天
 * 三分之一）每一条都会显示成前一天：十几分钟前刚写下的事，模型对着日期会读成「昨天」。
 * 这不再是「差一天不影响『多旧』的判断」——「多久以前」恰恰就是注入行要回答的那个
 * 问题，差一整天是量级错，不是标签少一格。
 *
 * 相对时间还顺手省预算：`3 小时前` 比 `2026-11-11` 短，且省掉模型自己再做一次时区
 * 换算（它没有可靠办法知道该换算多少，只能猜）。存储层不动：库里照旧是 UTC ISO 串，
 * 换算只发生在渲染这一刻。
 */
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * 时间串 → 毫秒。解析不出返回 null 而不是 0（0 是 1970，会被当成「很久以前」）。
 * 只收字符串与 Date：数字时间戳来历不明（秒/毫秒都可能），宁可当坏值。
 */
export function parseTime(value) {
  if (typeof value === "string") {
    if (!value.trim()) return null;
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * 毫秒跨度 → 人话。中英各一套，粒度随跨度变粗：几分钟前精确到分钟有意义，两年前
 * 按月算就够。
 *
 * 负数（未来时间、时钟回拨）不需要单独夹：任何负数都天然落进 `span < MINUTE`
 * 那一档、返回「刚刚」。报「-2 小时前」比不报更糟，这条由第一档兜住。
 */
export function formatAgo(ms, language = "zh") {
  const zh = language !== "en";
  if (!Number.isFinite(ms)) return "";
  const span = ms;
  if (span < MINUTE) return zh ? "刚刚" : "just now";
  const minutes = Math.floor(span / MINUTE);
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes} min ago`;
  const hours = Math.floor(span / HOUR);
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours} h ago`;
  const days = Math.floor(span / DAY);
  if (days < 30) return zh ? `${days} 天前` : `${days} d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return zh ? `${months} 个月前` : `${months} mo ago`;
  const years = Math.max(1, Math.floor(days / 365));
  return zh ? `${years} 年前` : `${years} y ago`;
}

/**
 * 单个时间戳（created_at / updated_at 之一）→ 人话。坏值返回空串，调用方据此跳过，
 * 不渲染占位符也不抛错。
 */
export function formatTimeAgo(iso, nowMs = Date.now(), language = "zh") {
  const at = parseTime(iso);
  return at === null ? "" : formatAgo(nowMs - at, language);
}

/**
 * 条目年龄：occurred_at 优先，缺省回落 created_at（schema 必填列，永远有值）。
 * 一步到位给渲染层用。
 */
export function formatMemoryAge(memory, nowMs = Date.now(), language = "zh") {
  const at = parseTime(memory?.occurred_at) ?? parseTime(memory?.created_at);
  return at === null ? "" : formatAgo(nowMs - at, language);
}
