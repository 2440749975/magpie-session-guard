export const tag = "【Codex 自动续接】";

function textOf(item) {
  return typeof item?.text === "string" ? item.text.trim() : "";
}

/** Extracts only visible, user-facing content from a client event. */
export function visibleContext(event = {}) {
  const requests = [];
  let goal;
  let lastAnswer;
  for (const item of event.messages ?? []) {
    const text = textOf(item);
    if (!text) continue;
    if (item.role === "user") {
      if (text.startsWith(tag)) {
        // 跨多次续接时只继承结构化目标和用户纠偏，避免摘要递归膨胀。
        if (event.inherited && !requests.length) {
          for (const line of text.split("\n")) {
            if (line.startsWith("原始目标：")) goal = line.slice(5).trim();
            if (line.startsWith("后续要求：")) requests.push(line.slice(5).trim());
          }
        }
        continue;
      }
      const request = text.split("## My request:").at(-1).trim();
      if (!request || /^(?:# AGENTS\.md instructions|<environment_context>|<turn_aborted>|<INSTRUCTIONS>|<permissions instructions>)/.test(request)) continue;
      goal ||= request;
      requests.push(request);
    }
    if ((item.role === "agent" || item.role === "assistant") && item.phase !== "commentary") lastAnswer = text;
  }
  return {
    goal,
    requests,
    lastAnswer,
    completed: event.completed,
    updates: event.updates,
    next: event.next,
    decisions: event.decisions,
    operations: event.operations,
    environment: event.environment,
    tools: event.tools
  };
}

export const codexhost = {
  capabilities: { handoff: true, session_limit: true, follow: true },
  context: visibleContext,
  render(event, summary) {
    const lines = [tag + " [原会话](codex://threads/" + event.source + ")", summary];
    lines.push("需要细节时通过 CodexHost thread read 查原会话，不要重新启动旧任务。");
    return lines.join("\n");
  }
};

/**
 * Binds the generic coordinator to the small CodexHost surface. Session creation
 * remains host-owned because only the host knows how to submit a message. View
 * switching is deliberately conditional so an active draft or another open thread
 * is never taken over.
 */
export function createCodexHostAdapter({ api, createSession, readViewState } = {}) {
  const adapter = { ...codexhost };
  if (typeof createSession === "function") adapter.createSession = createSession;
  if (typeof readViewState === "function" || typeof api?.session?.getActive === "function") {
    adapter.getViewState = async input => {
      if (typeof readViewState === "function") return readViewState(input);
      const active = await api.session.getActive();
      return active ? {
        activeSessionId: active.threadId ?? active.sessionId ?? active.id,
        hasDraft: Boolean(active.hasDraft ?? active.draftId),
        isComposing: Boolean(active.isComposing)
      } : {};
    };
  }
  if (typeof api?.navigate?.openThread === "function") {
    adapter.switchView = async ({ childSessionId }) => {
      await api.navigate.openThread(childSessionId);
      return { status: "followed" };
    };
  }
  return adapter;
}
