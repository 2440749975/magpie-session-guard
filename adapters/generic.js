/**
 * Small adapter factory for clients that do not have a built-in integration yet.
 * The returned object contains no client-specific assumptions. A host can add
 * createSession and switchView later without changing the coordinator.
 */
export function createAdapter({
  capabilities = { handoff: true, session_limit: true, follow: false },
  context = () => ({}),
  render = (_event, summary) => summary,
  createSession,
  getViewState,
  switchView
} = {}) {
  if (typeof context !== "function" || typeof render !== "function") throw new TypeError("adapter context and render must be functions");
  return {
    capabilities: { ...capabilities },
    context,
    render,
    ...(typeof createSession === "function" ? { createSession } : {}),
    ...(typeof getViewState === "function" ? { getViewState } : {}),
    ...(typeof switchView === "function" ? { switchView } : {})
  };
}
