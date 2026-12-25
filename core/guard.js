const compact = value => String(value ?? "").replace(/\s+/g, " ").trim();

// 这些模式只识别“必须换会话”的明确措辞。普通限流、余额不足和模型上下文超长
// 不应触发续接，否则插件会在没有新会话的情况下反复创建任务。
const sessionLimitPatterns = [
  /(?:本会话|当前会话|会话|对话|线程)[^。.!！\n]{0,48}(?:累计调用|已达|达到|超过)[^。.!！\n]{0,24}(?:次|轮)?上限/i,
  /(?:session|conversation|thread)[^.!?\n]{0,64}(?:call|turn|request|usage)[^.!?\n]{0,24}(?:limit|maximum|max|cap|quota)/i,
  /(?:session|conversation|thread)[^.!?\n]{0,64}(?:limit|maximum|max|cap)[^.!?\n]{0,32}(?:reached|exceeded|hit)/i,
  /(?:please|请)\s*(?:start|create|open|新开|开启)\s*(?:a\s+)?(?:new\s+)?(?:session|conversation|thread|会话|对话)/i,
  /(?:new\s+session\s+required|session\s+expired\s+because\s+of\s+the\s+limit)/i
];

function same(value, expected) {
  if (expected === undefined || expected === null || expected === "") return true;
  const actual = typeof value === "object" ? (value?.id ?? value?.name ?? value?.provider) : value;
  const wanted = typeof expected === "object" ? (expected?.id ?? expected?.name ?? expected?.provider) : expected;
  return String(actual ?? "").toLowerCase() === String(wanted ?? "").toLowerCase();
}

function matchesPolicy(failure, rule) {
  if (!rule || typeof rule !== "object" || !rule.phrase) return false;
  if (!same(failure.provider, rule.provider) || !same(failure.code, rule.code) || !same(failure.status, rule.status)) return false;
  const text = compact(failure.message);
  const phrase = rule.phrase instanceof RegExp ? rule.phrase : compact(rule.phrase);
  return phrase instanceof RegExp ? phrase.test(text) : text.toLowerCase().includes(phrase.toLowerCase());
}

export function classifyFailure(failure = {}, policies = []) {
  const text = compact(failure.message);
  const explicit = sessionLimitPatterns.some(pattern => pattern.test(text));
  const policy = Array.isArray(policies) && policies.some(rule => matchesPolicy(failure, rule));
  if (policy) return "session_limit";
  if (!explicit) return null;

  // 没有明确的供应商错误码时，只接受强提示语。自定义策略可显式声明 status/code。
  if (explicit && failure.status !== undefined && failure.status !== null &&
      ![400, 409, 422].includes(Number(failure.status)) &&
      !/(?:session|conversation|thread|invalid[_-]?request|会话|对话|线程)/i.test(String(failure.code ?? ""))) return null;
  return "session_limit";
}

function providerId(provider) {
  if (typeof provider === "string") return provider;
  return provider?.id ?? provider?.name ?? provider?.provider ?? null;
}

export function inspectHistory(body, context = {}) {
  const { options = {}, provider, path = "" } = context;
  const id = providerId(provider);
  if (!body || options.observeHistory !== true || !id || /\/compact\/?$/.test(path)) return null;
  if (Array.isArray(options.providers) && options.providers.length && !options.providers.includes(id)) return null;
  const history = Array.isArray(body.input) ? body.input : body.messages;
  if (!Array.isArray(history)) return null;
  const configured = Number(options.warnAt);
  const warnAt = Number.isSafeInteger(configured) && configured > 0 ? configured : 85;
  let previous = false;
  let turns = 0;
  for (const part of history) {
    const model = part?.role === "assistant" ||
      ["function_call", "custom_tool_call", "reasoning"].includes(part?.type);
    if (model && !previous) turns++;
    previous = model;
  }
  return turns < warnAt ? null : { type: "history_pressure", provider: id, turns, warnAt };
}
