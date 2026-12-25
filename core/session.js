import { classifyFailure } from "./guard.js";
import { buildHandoff, buildHandoffPacket, excerpt } from "./handoff.js";

const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

function safeKey(value) {
  return typeof value === "string" && keyPattern.test(value) ? value : null;
}

function errorSummary(error) {
  return excerpt(error?.message ?? String(error), 300) || "unknown error";
}

// 会话标题显示在侧栏。过滤旧名称、附件路径和自动交接正文，避免把机器标识当作主题。
function titleTopic(value, source) {
  if (typeof value !== "string" || value.trimStart().startsWith("【Codex 自动续接】")) return "";
  const text = value.split("## My request:").at(-1).trim();
  if (!text || text === source || /^(?:自动续接\s*[·:：]|# Files mentioned|# AGENTS\.md|<|\[链接\]|\[已隐藏\])/i.test(text)) return "";
  if (/(?:[\w+.-]+:\/\/|[a-z]:[\\/]|^\/|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b|^[\da-f]{8,}$)/i.test(text)) return "";
  if (/(?:token|password|secret|api[_-]?key|authorization|cookie|密码|密钥)["']?\s*[:=：]|bearer\s+/i.test(text)) return "";
  const clean = excerpt(text, 200);
  return clean.includes("[已隐藏]") ? "" : clean;
}

/** chainDepth 是父会话已续接的次数。未传时，兼容只保存了上次标题的客户端。 */
export function continuationTitle({ title, source, chainDepth, inherited } = {}, goal = "") {
  let topic = titleTopic(title, source);
  const depth = Number.isSafeInteger(chainDepth) && chainDepth >= 0 ? chainDepth : null;
  let previous = inherited || /^自动续接\s*[·:：]/.test(title) ? 1 : 0;
  // 已知是原始会话时保留完整标题，包括「续费提醒」这类自然开头。
  if (depth !== 0) {
    const numbered = /^([1-9]\d{0,5})-续\s*(.+)$/.exec(topic);
    if (numbered) {
      previous = Number(numbered[1]);
      topic = numbered[2];
    } else if (topic.startsWith("续") && (inherited || depth === 1 || (depth === null && !/^续[费签航约租写]/.test(topic)))) {
      previous = 1;
      topic = topic.slice(1).trim();
    }
  }
  previous = depth ?? previous;
  const base = topic || titleTopic(goal, source) || "未命名会话";
  const prefix = previous ? `${previous + 1}-续` : "续";
  return prefix + Array.from(base).slice(0, 100 - prefix.length).join("");
}

/**
 * In-memory lifecycle records prevent duplicate handoffs during retries and stop a
 * client that keeps returning the same limit error from creating an endless chain.
 * A host can provide a small store with get/set/delete when it needs persistence.
 */
export class SessionRegistry {
  constructor({ store, maxDepth = 3, ttlMs = 24 * 60 * 60 * 1000, now = () => Date.now() } = {}) {
    this.store = store ?? new Map();
    this.maxDepth = Number.isSafeInteger(maxDepth) && maxDepth > 0 ? maxDepth : 3;
    this.ttlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 24 * 60 * 60 * 1000;
    this.now = now;
  }

  get(key) {
    const record = this.store.get(key);
    if (!record) return null;
    if (this.now() - record.updatedAt > this.ttlMs) {
      this.store.delete(key);
      return null;
    }
    return { ...record };
  }

  reserve(plan) {
    const key = safeKey(plan?.key);
    if (!key) return { ok: false, status: "invalid_key" };
    const existing = this.get(key);
    if (existing && ["reserved", "creating", "created", "followed"].includes(existing.status)) {
      return { ok: false, status: "duplicate", record: existing };
    }
    const depth = Number(plan?.chainDepth) || 0;
    if (depth >= this.maxDepth) return { ok: false, status: "loop_blocked", depth };
    const record = {
      key,
      parentSessionId: plan.parentSessionId ?? plan.source ?? null,
      reason: plan.reason,
      depth,
      status: "reserved",
      createdSessionId: null,
      updatedAt: this.now()
    };
    this.store.set(key, record);
    return { ok: true, record: { ...record } };
  }

  update(key, patch) {
    const current = this.get(key);
    if (!current) return null;
    const next = { ...current, ...patch, key, updatedAt: this.now() };
    this.store.set(key, next);
    return { ...next };
  }

  clear(key) {
    this.store.delete(key);
  }

  list() {
    if (typeof this.store.values !== "function") return [];
    return [...this.store.values()].map(record => this.get(record.key)).filter(Boolean);
  }
}

// 只生成计划，跨客户端的投递、去重和重试仍由持有实际会话的适配器确认。
export function planContinuation(event = {}, adapter, policies = []) {
  if (!event.source || event.turn === undefined || event.turn === null || !event.key || event.pending || !event.final) return null;
  const reason = event.explicit ? "handoff" : classifyFailure(event.failure ?? {}, policies);
  if (!reason || !adapter?.capabilities?.[reason]) return null;
  const context = typeof adapter.context === "function" ? adapter.context(event) : {};
  const packet = buildHandoffPacket(context);
  const summary = buildHandoff(context);
  return {
    version: 1,
    key: event.key,
    reason,
    source: event.source,
    parentSessionId: event.source,
    turn: event.turn,
    chainDepth: Number(event.chainDepth) || 0,
    title: continuationTitle(event, packet.goal),
    packet,
    summary,
    message: typeof adapter.render === "function" ? adapter.render(event, summary, packet) : summary,
    follow: Boolean(adapter.capabilities.follow)
  };
}

/**
 * Optional side-effect layer for a Magpie host. It never reports success merely
 * because a request was started. The record is marked created only after the
 * adapter returns a concrete child session id.
 */
export function createCoordinator({ adapter, policies = [], registry = new SessionRegistry(), onEvent } = {}) {
  if (!adapter) throw new TypeError("createCoordinator requires an adapter");
  const emit = value => {
    try { onEvent?.(value); } catch { /* observer failures must not change lifecycle state */ }
    return value;
  };

  async function prepare(event) {
    const plan = planContinuation(event, adapter, policies);
    if (!plan) return null;
    const reservation = registry.reserve(plan);
    if (!reservation.ok) return emit({ status: reservation.status, plan, record: reservation.record });
    return emit({ status: "reserved", plan, record: reservation.record });
  }

  async function execute(prepared, event = {}) {
    if (!prepared?.plan || prepared.status !== "reserved") return prepared ?? null;
    const { plan } = prepared;
    registry.update(plan.key, { status: "creating" });
    try {
      if (typeof adapter.createSession !== "function") {
        return emit({ ...prepared, status: "planned", record: registry.update(plan.key, { status: "reserved" }) });
      }
      const created = await adapter.createSession({ event, plan, message: plan.message, title: plan.title });
      const childSessionId = created?.sessionId ?? created?.threadId ?? created?.id;
      if (!childSessionId || typeof childSessionId !== "string") {
        const record = registry.update(plan.key, { status: "failed", error: "adapter returned no child session id" });
        return emit({ ...prepared, status: "failed", error: record.error, record });
      }
      const createdRecord = registry.update(plan.key, { status: "created", createdSessionId: childSessionId });
      let follow = { status: "skipped", reason: "unsupported" };
      if (plan.follow && typeof adapter.switchView === "function") {
        follow = await followView(adapter, { event, plan, childSessionId });
        if (follow.status === "followed") registry.update(plan.key, { status: "followed" });
        else if (["deferred", "failed", "skipped"].includes(follow.status)) registry.update(plan.key, { followPending: true });
      }
      return emit({ status: "created", plan, childSessionId, follow, record: registry.get(plan.key) ?? createdRecord });
    } catch (error) {
      const message = errorSummary(error);
      const record = registry.update(plan.key, { status: "failed", error: message });
      return emit({ ...prepared, status: "failed", error: message, record });
    }
  }

  async function handleFailure(event) {
    const prepared = await prepare(event);
    return prepared ? execute(prepared, event) : null;
  }

  async function retryFollow(key, event = {}) {
    const record = registry.get(key);
    if (!record?.createdSessionId) return { status: "unavailable", reason: "child_session_missing" };
    if (record.status === "followed") return { status: "duplicate", reason: "already_followed" };
    const plan = {
      key: record.key,
      source: record.parentSessionId,
      parentSessionId: record.parentSessionId,
      reason: record.reason,
      follow: true,
      chainDepth: record.depth
    };
    const follow = await followView(adapter, { event, plan, childSessionId: record.createdSessionId });
    if (follow.status === "followed") registry.update(key, { status: "followed", followPending: false });
    return follow;
  }

  return { prepare, execute, handleFailure, retryFollow, registry };
}

async function followView(adapter, { event, plan, childSessionId }) {
  try {
    if (typeof adapter.getViewState === "function") {
      const view = await adapter.getViewState({ event, plan });
      if (view?.activeSessionId && view.activeSessionId !== plan.source) return { status: "skipped", reason: "view_changed" };
      if (view?.hasDraft || view?.isComposing) return { status: "deferred", reason: "draft_present" };
    }
    const result = await adapter.switchView({ event, plan, childSessionId });
    return result?.status ? result : { status: result === false ? "failed" : "followed" };
  } catch (error) {
    return { status: "failed", reason: errorSummary(error) };
  }
}
