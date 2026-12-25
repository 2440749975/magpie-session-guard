import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyFailure, inspectHistory } from "../core/guard.js";
import { buildHandoff, excerpt } from "../core/handoff.js";
import { createCoordinator, planContinuation, SessionRegistry } from "../core/session.js";
import { createCodexHostAdapter } from "../adapters/codexhost.js";
import { createMiddleware, onProvider } from "../magpie.middleware.js";

test("Magpie loads the package only as gateway middleware", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.magpie.middleware, "./magpie.middleware.js");
  // A provider entry would make Magpie call the exported helpers as plugins.
  assert.equal("main" in pkg || "exports" in pkg, false);
  assert.equal(pkg.magpie.options.observeHistory, false);
});

test("recognizes an explicit session cap without binding to a provider", () => {
  assert.equal(classifyFailure({ status: 400, code: "invalid_request_error", provider: "any", message: "本会话累计调用已达 100 次上限，请新开会话继续" }), "session_limit");
  assert.equal(classifyFailure({ status: 429, message: "rate limit exceeded" }), null);
  assert.equal(classifyFailure({ status: 429, code: "rate_limit", message: "session limit reached" }), null);
  assert.equal(classifyFailure({ status: 402, message: "quota exceeded" }), null);
  assert.equal(classifyFailure({ provider: "vendor-x", code: "session_exhausted", message: "start a new session" }, [{ provider: "vendor-x", code: "session_exhausted", phrase: "start a new session" }]), "session_limit");
});

test("history pressure is observation-only and never reports calls", () => {
  const history = [];
  for (let i = 0; i < 4; i++) history.push({ role: "user", content: "u" }, { role: "assistant", content: "a" });
  const pressure = inspectHistory({ messages: history }, { options: { observeHistory: true, warnAt: 3 }, provider: { id: "vendor-x" }, path: "/responses" });
  assert.deepEqual(pressure, { type: "history_pressure", provider: "vendor-x", turns: 4, warnAt: 3 });
  assert.equal(inspectHistory({ messages: history }, { options: { observeHistory: true }, provider: { id: "vendor-x" }, path: "/compact" }), null);
});

test("Magpie provider hook never returns null and cannot drop a request", () => {
  const body = { messages: [{ role: "user", content: "hello" }] };
  assert.equal(onProvider(body, { options: { observeHistory: true }, provider: { id: "vendor-x" }, path: "/responses" }), undefined);
  const middleware = createMiddleware({ options: { observeHistory: true } });
  assert.equal(middleware.onProvider(body, { provider: { id: "vendor-x" }, path: "/responses" }), undefined);
});

test("gateway warnings are opt-in and log only the two counts", t => {
  const log = t.mock.method(console, "log", () => {});
  const body = { messages: [{ role: "assistant", content: "private response" }] };
  const original = structuredClone(body);
  const ctx = { provider: { id: "private provider" }, session: "private session", options: { warnAt: 1 } };
  assert.equal(onProvider(body, ctx), undefined);
  assert.equal(log.mock.callCount(), 0);
  ctx.options.observeHistory = true;
  assert.equal(onProvider(body, ctx), undefined);
  assert.deepEqual(body, original);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [["[magpie-session-guard] history turns=1 threshold=1"]]);
});

test("handoff redacts secrets and carries structured progress", () => {
  const summary = buildHandoff({
    goal: "完成界面衔接",
    completed: ["已写入 C:/work/file.js"],
    updates: ["正在验证续接"],
    next: ["读取真实回执"],
    lastAnswer: "token=sk-1234567890abcdef",
    environment: { cwd: "C:/work", apiKey: "short-secret", ignored: { nested: true } }
  });
  assert.match(summary, /原始目标：完成界面衔接/);
  assert.match(summary, /下一步：/);
  assert.doesNotMatch(summary, /sk-1234567890abcdef/);
  assert.doesNotMatch(summary, /short-secret/);
  assert.equal(excerpt("https://example.test/private?token=secret"), "[链接]");
});

function event(overrides = {}) {
  return {
    source: "parent-thread",
    key: "event-1",
    turn: 100,
    final: true,
    pending: false,
    title: "原标题",
    failure: { status: 400, code: "invalid_request_error", message: "session limit reached, start a new session", provider: "vendor-x" },
    messages: [{ role: "user", text: "实现任务" }],
    ...overrides
  };
}

test("plan is generic and stable for arbitrary client IDs", () => {
  const adapter = { capabilities: { session_limit: true }, context: e => ({ requests: e.messages.map(x => x.text) }), render: (_e, summary) => summary };
  const plan = planContinuation(event(), adapter);
  assert.equal(plan.source, "parent-thread");
  assert.equal(plan.title, "原标题");
  assert.match(plan.message, /实现任务/);
});

test("coordinator deduplicates, requires a child ID, and follows only the old view", async () => {
  let created = 0;
  let switched = 0;
  const adapter = createCodexHostAdapter({
    createSession: async () => { created++; return { sessionId: "child-thread" }; },
    readViewState: async () => ({ activeSessionId: "parent-thread", hasDraft: false }),
    api: { navigate: { openThread: async () => { switched++; } } }
  });
  const coordinator = createCoordinator({ adapter, registry: new SessionRegistry() });
  const first = await coordinator.handleFailure(event());
  const second = await coordinator.handleFailure(event());
  assert.equal(first.status, "created");
  assert.equal(first.follow.status, "followed");
  assert.equal(second.status, "duplicate");
  assert.equal(created, 1);
  assert.equal(switched, 1);
});

test("drafts defer navigation and missing child IDs are failures", async () => {
  const adapter = createCodexHostAdapter({
    createSession: async () => ({}),
    readViewState: async () => ({ activeSessionId: "parent-thread", hasDraft: true }),
    api: { navigate: { openThread: async () => { throw new Error("must not navigate"); } } }
  });
  const result = await createCoordinator({ adapter }).handleFailure(event({ key: "event-2" }));
  assert.equal(result.status, "failed");
  assert.match(result.error, /child session id/);
});

test("deferred follow can be retried after the draft is gone", async () => {
  let draft = true;
  let switched = 0;
  const adapter = createCodexHostAdapter({
    createSession: async () => ({ sessionId: "child-thread" }),
    readViewState: async () => ({ activeSessionId: "parent-thread", hasDraft: draft }),
    api: { navigate: { openThread: async () => { switched++; } } }
  });
  const coordinator = createCoordinator({ adapter });
  const result = await coordinator.handleFailure(event({ key: "event-3" }));
  assert.equal(result.follow.status, "deferred");
  draft = false;
  assert.equal((await coordinator.retryFollow("event-3")).status, "followed");
  assert.equal(switched, 1);
});
