/**
 * Flow definitions (hybrid model, SDK side).
 *
 * The server auto-mines frequent flows from raw session traces. On top of that,
 * customers can DEFINE named funnels they care about precisely (e.g. "checkout").
 * The SDK's only job here is lightweight: tag a session trace with any defined flow
 * whose steps appear, in order, as a subsequence of the trace — and whether the
 * conversion goal was reached. All funnel/drop-off math stays server-side.
 *
 * Defined steps are templated at definition time so they match the templated steps
 * stored in traces (`/api/users/123` -> `/api/users/:id`).
 */
import type { PathRule } from './url-template.ts';
import { templatePath } from './url-template.ts';

export interface FlowDefinition {
  name: string;
  /** Ordered, templated endpoint steps. */
  steps: string[];
  /** Templated step that marks conversion. Defaults to the last step. */
  goal: string;
}

export interface FlowTag {
  name: string;
  /** The flow's steps appeared, in order, in the trace. */
  matched: boolean;
  /** The conversion goal was reached. */
  converted: boolean;
}

export interface FlowRegistry {
  define(name: string, steps: string[], options?: { goal?: string }): void;
  getFlows(): FlowDefinition[];
  /** Tags for every defined flow whose steps matched the trace (unmatched flows omitted). */
  matchTrace(traceSteps: string[]): FlowTag[];
  clear(): void;
}

export function createFlowRegistry(rules?: PathRule[]): FlowRegistry {
  const flows = new Map<string, FlowDefinition>();

  function define(name: string, steps: string[], options?: { goal?: string }): void {
    const templatedSteps = steps.map((s) => templatePath(s, rules));
    const goal = options?.goal
      ? templatePath(options.goal, rules)
      : templatedSteps[templatedSteps.length - 1];
    flows.set(name, { name, steps: templatedSteps, goal });
  }

  function matchTrace(traceSteps: string[]): FlowTag[] {
    const tags: FlowTag[] = [];

    for (const flow of flows.values()) {
      // Greedy ordered-subsequence match; lastIdx = trace position of the final step.
      let si = 0;
      let lastIdx = -1;
      for (let i = 0; i < traceSteps.length && si < flow.steps.length; i++) {
        if (traceSteps[i] === flow.steps[si]) {
          lastIdx = i;
          si++;
        }
      }
      const matched = si === flow.steps.length;
      if (!matched) continue;

      // Converted if the goal appears at or after the final matched step.
      const converted = traceSteps.indexOf(flow.goal, lastIdx) !== -1;
      tags.push({ name: flow.name, matched, converted });
    }

    return tags;
  }

  return {
    define,
    getFlows: () => Array.from(flows.values()),
    matchTrace,
    clear: () => flows.clear(),
  };
}
