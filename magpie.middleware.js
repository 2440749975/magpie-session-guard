import { inspectHistory } from "./core/guard.js";
import { createCoordinator, SessionRegistry } from "./core/session.js";

function normalizeOptions(options = {}) {
  return {
    observeHistory: options.observeHistory === true,
    providers: Array.isArray(options.providers) ? [...options.providers] : [],
    warnAt: Number.isSafeInteger(options.warnAt) && options.warnAt > 0 ? options.warnAt : 85,
    policies: Array.isArray(options.policies) ? options.policies : []
  };
}

/**
 * Creates a Magpie-facing middleware instance. The provider hook observes history
 * only. Continuation is started from onFailure after a concrete provider error.
 */
export function createMiddleware({ adapter, options = {}, registry, onPressure, onLifecycle } = {}) {
  const config = normalizeOptions(options);
  const coordinator = adapter ? createCoordinator({
    adapter,
    policies: config.policies,
    registry: registry ?? new SessionRegistry(),
    onEvent: onLifecycle
  }) : null;

  return {
    options: config,
    onProvider(body, context = {}) {
      const pressure = inspectHistory(body, { ...context, options: { ...config, ...context.options } });
      if (pressure) {
        try { onPressure?.(pressure); } catch { /* observation callbacks are optional */ }
      }
      // Magpie interprets a returned object as a replacement request and null as
      // a dropped request. Observation-only middleware must return undefined.
      return undefined;
    },
    onFailure(event) {
      if (!coordinator) return null;
      return coordinator.handleFailure(event);
    },
    prepareContinuation(event) {
      if (!coordinator) return null;
      return coordinator.prepare(event);
    },
    executeContinuation(prepared, event) {
      if (!coordinator) return null;
      return coordinator.execute(prepared, event);
    },
    retryFollow(key, event) {
      if (!coordinator) return null;
      return coordinator.retryFollow(key, event);
    },
    registry: coordinator?.registry ?? registry ?? null
  };
}

// Magpie can load a module-level hook. It is intentionally observation-only until
// the host supplies an adapter and an onFailure event, so merely inspecting a
// request cannot create a new session or retry a provider call.
export function onProvider(body, context = {}) {
  const pressure = inspectHistory(body, context);
  if (pressure) {
    // The gateway log is shared. Never include request content or session identifiers.
    console.log(`[magpie-session-guard] history turns=${pressure.turns} threshold=${pressure.warnAt}`);
  }
  // Returning null makes Magpie drop the provider request. This hook observes only.
  return undefined;
}

export { inspectHistory } from "./core/guard.js";
export { classifyFailure } from "./core/guard.js";
export { buildHandoff, buildHandoffPacket, excerpt } from "./core/handoff.js";
export { createCoordinator, planContinuation, SessionRegistry } from "./core/session.js";
export default createMiddleware;
