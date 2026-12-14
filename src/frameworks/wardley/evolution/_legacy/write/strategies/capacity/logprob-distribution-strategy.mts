// Logprob distribution strategy: uses LLM token-level log-probabilities
// to build a probability distribution over the 4 Wardley evolution phases,
// then reduces it to a scalar evolution + entropy-based confidence.
//
// Requires an LLM logprob call function to be injected at construction time.
//
// The strategy:
//   1. Asks the LLM to classify the component into exactly one phase
//      (phase1..phase4)
//   2. Extracts logprobs for the four phase tokens from the response
//   3. Converts logprobs to probabilities via softmax → PhaseDistribution
//   4. Computes evolution via centroidEvolution()
//   5. Confidence via entropyConfidence() (peaked = high, uniform = low)

import { BaseStrategy } from './base-strategy.mjs';
import type { ComponentInput, EvolutionResult } from '#types/evolution.mjs';
import { PHASE_CENTROIDS, phase4Distribution } from '#schemas/inputs.schema.mjs';
import { centroidEvolution, entropyConfidence } from '#lib/phase-distribution.mjs';
import { getPrompt } from '#lib/prompts/registry.mjs';

const PHASE_NAMES = ['phase1', 'phase2', 'phase3', 'phase4'] as const;
type PhaseName = (typeof PHASE_NAMES)[number];

// Prompt text lives in prompts/logprob-distribution.md. Resolved via getPrompt().

interface LogprobEntry {
  token: string;
  logprob: number;
}

/**
 * Extract per-phase probabilities from a top-logprobs response.
 * Matches tokens that contain or are contained by a phase name (lowercased).
 * Throws when no token matches a phase, or when none discriminates.
 */
function extractPhaseProbabilities(
  logprobs: LogprobEntry[] | null | undefined,
): Record<PhaseName, number> {
  const phaseLogprobs: Record<PhaseName, number> = {
    phase1: -Infinity,
    phase2: -Infinity,
    phase3: -Infinity,
    phase4: -Infinity,
  };

  if (logprobs && logprobs.length > 0) {
    for (const entry of logprobs) {
      const token = entry.token.trim().toLowerCase();
      for (const phase of PHASE_NAMES) {
        if (phase.startsWith(token) || token.startsWith(phase)) {
          phaseLogprobs[phase] = Math.max(phaseLogprobs[phase], entry.logprob);
        }
      }
    }
  }

  // Both cases used to answer the uniform distribution (evolution ≈ 0.43 on
  // every component): a guess under this strategy's name. They throw now, as in
  // the wardley-evolution-benchmark port. A token matching every phase (a bare
  // "Phase") pins the four pooled logprobs to one value: no discrimination.
  const pooled = Object.values(phaseLogprobs);
  const tokens = () => (logprobs ?? []).map((e) => JSON.stringify(e.token)).join(', ');
  if (pooled.every((lp) => lp === -Infinity)) {
    throw new Error(
      `LogprobDistributionStrategy: no phase token among the alternatives: ${tokens()}`,
    );
  }
  if (pooled.every((lp) => lp === pooled[0])) {
    throw new Error(
      `LogprobDistributionStrategy: no alternative discriminates between the phases: ${tokens()}`,
    );
  }

  const maxLp = Math.max(...Object.values(phaseLogprobs).filter((v) => v > -Infinity));
  const expValues: Record<PhaseName, number> = { phase1: 0, phase2: 0, phase3: 0, phase4: 0 };
  let sumExp = 0;
  for (const phase of PHASE_NAMES) {
    if (phaseLogprobs[phase] === -Infinity) {
      expValues[phase] = 0;
    } else {
      expValues[phase] = Math.exp(phaseLogprobs[phase] - maxLp);
    }
    sumExp += expValues[phase];
  }

  const out: Record<PhaseName, number> = { phase1: 0, phase2: 0, phase3: 0, phase4: 0 };
  for (const phase of PHASE_NAMES) {
    out[phase] = sumExp > 0 ? expValues[phase] / sumExp : 1 / PHASE_NAMES.length;
  }
  return out;
}

/**
 * Text-only fallback when logprobs are not available: parse the phase name
 * from the response and produce a peaked distribution.
 */
export function parseFallbackPhase(text: string): Record<PhaseName, number> {
  const lower = (text || '').toLowerCase().trim();
  let matched: PhaseName | null = null;
  for (const phase of PHASE_NAMES) {
    if (lower.includes(phase)) {
      matched = phase;
      break;
    }
  }
  const out: Record<PhaseName, number> = { phase1: 0, phase2: 0, phase3: 0, phase4: 0 };
  for (const phase of PHASE_NAMES) {
    if (phase === matched) out[phase] = 0.85;
    else out[phase] = matched ? 0.05 : 0.25;
  }
  return out;
}

export class LogprobDistributionStrategy extends BaseStrategy {
  _llmLogprobCall: import('#types/llm.mjs').LogprobLLMCall;

  // any: constructor options bag — test/integration harness shape varies
  constructor({ llmLogprobCall }: any = {}) {
    super();
    if (typeof llmLogprobCall !== 'function') {
      throw new Error('LogprobDistributionStrategy requires an llmLogprobCall function');
    }
    this._llmLogprobCall = llmLogprobCall;
  }

  static get method() {
    return 'write:capacity:logprob-distribution';
  }

  async evaluate(component: ComponentInput): Promise<EvolutionResult> {
    const p = getPrompt('logprob-fallback');
    const built = p.build({
      component: component.name || '',
      description: component.description ?? '',
      context: component.context ?? '',
    });

    if (!component.context) {
      console.warn(
        `[${LogprobDistributionStrategy.method}] no context provided for "${component.name}" — evaluation accuracy may be degraded`,
      );
    }

    const { text, logprobs } = await this._llmLogprobCall(built.user, undefined, {
      systemPrompt: built.system,
    });

    // Without logprobs this method has no signal: the former text fallback
    // (0.85 on the phase named in the reply) is a weaker method that answered
    // under this one's name. It throws now, as in the benchmark port.
    if (!logprobs || logprobs.length === 0) {
      throw new Error(
        `LogprobDistributionStrategy: the provider returned no logprobs — this method has no signal without them (reply: ${(text ?? '').slice(0, 100)})`,
      );
    }
    const probs = extractPhaseProbabilities(logprobs);

    const distribution = phase4Distribution(probs.phase1, probs.phase2, probs.phase3, probs.phase4);

    const result = {
      evolution: centroidEvolution(distribution),
      confidence: entropyConfidence(distribution),
      method: LogprobDistributionStrategy.method,
      trace: [{ distribution }],
    };

    return BaseStrategy.validateResult(result);
  }
}

// Export internals for testing
export { extractPhaseProbabilities, PHASE_CENTROIDS };

// ─── Core BaseStrategy adapter ──────────────────────────────────────────────
//
// Wraps the legacy `LogprobDistributionStrategy` in the core BaseStrategy
// contract (StrategyResult shape, 5-segment methodId).

import { BaseStrategy as CoreBaseStrategy, type StrategyResult } from '#core/ast/base-strategy.mjs';
import type { RequestContext } from '#core/context/request-context.mjs';
import { getStrategyLogprobLLM } from '#lib/llm/registry.mjs';

const NEW_METHOD_ID_LOGPROB =
  'wardley:map:climate:position-functional-in-evolution:logprob-distribution';

export class LogprobDistributionStrategyCore extends CoreBaseStrategy<
  ComponentInput,
  EvolutionResult
> {
  private readonly _llmLogprobCall: import('#types/llm.mjs').LogprobLLMCall | null;

  constructor(options: { llmLogprobCall?: import('#types/llm.mjs').LogprobLLMCall } = {}) {
    super();
    this._llmLogprobCall = options.llmLogprobCall ?? null;
  }

  static get method(): string {
    return NEW_METHOD_ID_LOGPROB;
  }

  async evaluate(
    component: ComponentInput,
    _context: RequestContext,
  ): Promise<StrategyResult<EvolutionResult>> {
    const llmLogprobCall = this._llmLogprobCall ?? getStrategyLogprobLLM('logprob-distribution');
    const legacy = new LogprobDistributionStrategy({ llmLogprobCall });
    // any: legacy result carries trace[0].distribution = PhaseDistribution
    const result = (await legacy.evaluate(component)) as EvolutionResult & {
      trace?: Array<{ distribution?: Record<string, number> }>;
    };
    const wrapped: EvolutionResult = { ...result, method: NEW_METHOD_ID_LOGPROB };

    const capturedAt = new Date().toISOString();
    const distribution = result.trace?.[0]?.distribution;
    const signals = [
      { name: 'component', value: component.name ?? '', source: 'user-input' as const, capturedAt },
      ...(component.context
        ? [{ name: 'context', value: component.context, source: 'user-input' as const, capturedAt }]
        : []),
      ...(distribution
        ? [
            {
              name: 'distribution',
              value: distribution,
              source: 'llm-internal' as const,
              capturedAt,
            },
          ]
        : []),
    ];
    // Peak phase + concentration insight: which phase carries the most mass?
    let insights: StrategyResult<EvolutionResult>['insights'] = [];
    if (distribution) {
      const entries = Object.entries(distribution);
      const peak = entries.reduce((a, b) => (b[1] > a[1] ? b : a));
      insights = [
        {
          text: `Peak phase: ${peak[0]} with probability ${peak[1].toFixed(3)} (confidence ${result.confidence.toFixed(3)} from distribution entropy)`,
          by: NEW_METHOD_ID_LOGPROB,
          type: 'cluster' as const,
          confidence: result.confidence,
        },
      ];
    }
    return {
      signals,
      reasoning: [],
      insights,
      result: wrapped,
    };
  }
}
