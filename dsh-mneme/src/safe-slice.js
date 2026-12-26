// Issue #334：UTF-16 截断切开 emoji 代理对会留下孤立代理项（如 🔴 = D83D DD34
// 在 800 处切，D83D 留下、DD34 被切走）。DSH 把它序列化成非法 UTF-8，DeepSeek
// API 对每个请求回 400 INVALID_REQUEST——而且畸形文本随注入消息被永久写进会话
// 历史，此后**每一轮**都带着它，表现为会话从某一轮起连续 400、换话题/重启都不
// 恢复（会话级不可逆损坏）。防法是「少一个字符都行，绝不留半个」：尾字符是
// 高位代理（0xD800–0xDBFF）说明它的低位搭档被切走了，把这个高位代理整个丢掉。
// （反过来尾字符是低位代理不可能孤立——它的搭档必然紧邻在前、同在切点之内。）
// ASCII-only 的文本零开销（length 相等直接短路）。
// （原为 inject.js 模块私有；热记忆的轮次抽取同样要做正文截断，收拢成共享模块
// 以免两份实现漂移。）
export function safeSlice(text, limit) {
  const s = String(text);
  if (s.length <= limit) return s;
  let cut = s.slice(0, limit);
  const tail = cut.charCodeAt(cut.length - 1);
  if (tail >= 0xd800 && tail <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

// 同标题合并（service.js 的 appendContent）写下的分隔符：`旧文 + SEP + [ts] 新文`。
// 写入侧与截断侧共用这一个常量——两边各写一份字面量的话，改格式时截断侧会静默
// 失配，退化成「只留开头」的老行为而没有任何报错。
// mirror.js 的 readHumanEdits 认的也是这条结构性 `---`（只剥最后一处）。
export const CONTENT_APPEND_SEPARATOR = "\n\n---\n";

// 头尾保留截断时，头尾之间插入的省略标记（3 字符，计入预算）。
const HEAD_TAIL_MARK = "\n…\n";
// 头部至少留这么多字符才算「留下了开头」：更短的头只剩类型词或半个词，不如
// 把预算全给尾段——尾段是最新值，宁可多留它。
const MIN_HEAD = 24;

/**
 * 头尾保留截断（#532 方向 2）。
 *
 * 只留开头的截断在「同标题合并」的行上会吃掉更正：appendContent 把新值追加在
 * 尾部（`旧文 + \n\n---\n[ts] 新值`），而注入默认上限 300 字符——旧文一长，
 * 切点就落在旧文中间，注入面上只剩旧值、更正完全不可见，模型据此答回更正前
 * 的事实。这不是「截断太狠」，是截断方向与「哪一段是最新值」相反。
 *
 * 判据是结构而非相似度：最后一段分隔符之后就是最新值（appendContent 的唯一
 * 写入形态），把它整段保留，剩余预算给头部。没有分隔符时退化成 safeSlice，
 * 与既有行为逐字节一致。
 *
 * 代理对安全由 safeSlice 保证（头部与退化的整段截断都过它）；尾段是整段取的，
 * 不产生切点。
 */
export function safeSliceHeadTail(text, limit) {
  const s = String(text);
  if (s.length <= limit) return s;
  const at = s.lastIndexOf(CONTENT_APPEND_SEPARATOR);
  if (at < 0) return safeSlice(s, limit);
  const tail = s.slice(at + CONTENT_APPEND_SEPARATOR.length).replace(/^\s+/, "");
  // 分隔符后面是空的（只写了分隔符没写内容）：按无分隔符处理，别造出空尾段。
  if (!tail) return safeSlice(s, limit);
  const overhead = HEAD_TAIL_MARK.length;
  // 尾段自己就吃满预算：整段让给最新值，头部不留（留一个残头只会误导）。
  if (tail.length + overhead + MIN_HEAD >= limit) return safeSlice(tail, limit);
  const head = safeSlice(s.slice(0, at), limit - tail.length - overhead);
  if (head.length < MIN_HEAD) return safeSlice(tail, limit);
  return `${head}${HEAD_TAIL_MARK}${tail}`;
}
