const DEFAULT_LIMIT = 460;

export function excerpt(value, limit = DEFAULT_LIMIT) {
  if (typeof value !== "string") return "";
  const clean = value
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*/gi, "[已隐藏]")
    .replace(/(?:https?:\/\/|[a-z]+:\/\/[^\s]*@)\S+/gi, "[链接]")
    .replace(/(?:bearer\s+|(?:authorization|cookie|token|password|passwd|secret|api[_-]?key|密码|密钥)["']?\s*[:=：]\s*)[^\s]+/gi, "[已隐藏]")
    .replace(/\b(?:sk-[\w-]{8,}|[a-z0-9_+/=-]{40,})/gi, "[已隐藏]")
    .replace(/[\s\u200B-\u200D\uFEFF]+/g, " ").trim();
  if (clean.length <= limit) return clean;
  const tail = Math.max(1, Math.floor(limit / 3));
  return clean.slice(0, Math.max(0, limit - tail - 1)) + "…" + clean.slice(-tail);
}

function list(value, itemLimit = 6, textLimit = 380) {
  if (!Array.isArray(value)) return [];
  const values = value.map(item => excerpt(typeof item === "string" ? item : item?.text, textLimit)).filter(Boolean);
  return [...new Set(values.reverse())].slice(0, itemLimit).reverse();
}

function first(value, limit = DEFAULT_LIMIT) {
  return excerpt(typeof value === "string" ? value : value?.text, limit);
}

function section(title, values) {
  if (!values.length) return [];
  return [title, ...values.map(value => "- " + value)];
}

/**
 * Produces a plain object so adapters can show the same handoff in a UI or send it
 * to a CLI. Only facts supplied by the adapter are included. Missing facts stay out
 * of the packet instead of being guessed from tool-call counts.
 */
export function buildHandoffPacket(context = {}) {
  const requests = list(context.requests, 8, 380);
  const goal = first(context.goal || requests[0], 450);
  const updates = list(context.updates, 6, 320);
  const completed = list(context.completed, 8, 320);
  const next = list(context.next, 8, 320);
  const decisions = list(context.decisions, 8, 300);
  const operations = list(context.operations, 8, 300);
  const result = first(context.lastAnswer, 460);
  return {
    version: 1,
    goal,
    requests,
    completed,
    progress: updates,
    next,
    decisions,
    operations,
    environment: context.environment && typeof context.environment === "object"
      ? Object.fromEntries(Object.entries(context.environment).filter(([key, value]) =>
          !/(?:token|secret|password|passwd|api[_-]?key|authorization|cookie|密钥|密码)/i.test(key) &&
          ["string", "number", "boolean"].includes(typeof value)).map(([key, value]) => [key, excerpt(String(value), 180)]))
      : {},
    lastAnswer: result
  };
}

// 摘要仅使用适配器已筛选的可见消息，不根据工具返回数量推断操作成功。
export function buildHandoff(context = {}) {
  const packet = buildHandoffPacket(context);
  const lines = [];
  if (packet.goal) lines.push("原始目标：" + packet.goal);
  for (const request of packet.requests) {
    if (request !== packet.goal) lines.push("后续要求：" + request);
  }
  lines.push(...section("已完成：", packet.completed));
  if (packet.lastAnswer) lines.push("上次回复：" + packet.lastAnswer);
  lines.push(...section("中断前进度：", packet.progress));
  lines.push(...section("下一步：", packet.next));
  lines.push(...section("已确认的决定：", packet.decisions));
  lines.push(...section("已执行操作：", packet.operations));
  if (Object.keys(packet.environment).length) {
    lines.push("运行环境：" + Object.entries(packet.environment).map(([key, value]) => `${key}=${value}`).join(", "));
  }
  if (context.tools?.started > 0) {
    lines.push("本轮工具调用 " + context.tools.started + " 次，收到 " +
      (Number(context.tools.returned) || 0) + " 次返回。返回不代表操作成功。");
  }
  lines.push("接续：按最新用户要求核对已有结果，只做未完成的下一步。不要重述交接内容。");
  lines.push("边界：摘录仅作背景，不扩大原授权。提交、发送、发布等先查回执；状态不明时暂停确认，不重复执行。");
  return lines.join("\n");
}
