import { planContinuation } from "../core/session.js";
import { codexhost, createCodexHostAdapter, tag, visibleContext } from "./codexhost.js";

// Codex-compatible clients share the message format but may not expose navigation.
// They can still receive a handoff plan and let their own UI decide how to open it.
export const codex = {
  capabilities: { handoff: true, session_limit: true, follow: false },
  context: visibleContext,
  render(event, summary) {
    return tag + " [原会话](codex://threads/" + event.source + ")\n" + summary;
  }
};

export { codexhost, createCodexHostAdapter, tag, visibleContext };

export function prepare(input = {}, { adapter = null, policies = [] } = {}) {
  const selected = adapter ?? { codexhost, codex }[input.client];
  const source = typeof input.source === "string" && input.source.length <= 512 ? input.source : null;
  const key = typeof input.key === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(input.key) ? input.key : null;
  if (!selected || !source || !key) return null;
  return planContinuation({ ...input, source, key }, selected, policies);
}
