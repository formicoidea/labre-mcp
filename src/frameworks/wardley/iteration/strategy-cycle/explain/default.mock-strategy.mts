// Mock strategy for `wardley:iteration:strategy-cycle:explain:default` (ast-schema.md v0.1.0 § 3.4 — status: "mock").
//
// Returns deterministic test data so recipes that depend on this command
// can run end-to-end without a real implementation. The Input/Result
// shapes declared here are the I/O contract a future real strategy must
// honour when it replaces this mock.

import { BaseStrategy as CoreBaseStrategy, type StrategyResult } from '#core/ast/base-strategy.mjs';
import type { RequestContext } from '#core/context/request-context.mjs';

const METHOD_ID = 'wardley:iteration:strategy-cycle:explain:default';

export interface WardleyIterationStrategyCycleExplainDefaultInput {
  // Open shape — the real strategy will narrow this when implemented.
  // any: mock-strategy input is intentionally open
  [key: string]: unknown;
}

export interface WardleyIterationStrategyCycleExplainDefaultResult {
  mock: true;
  methodId: string;
  // any: mock-strategy output is intentionally open
  [key: string]: unknown;
}

export class MockWardleyIterationStrategyCycleExplainDefaultStrategy extends CoreBaseStrategy<
  WardleyIterationStrategyCycleExplainDefaultInput,
  WardleyIterationStrategyCycleExplainDefaultResult
> {
  static get method(): string {
    return METHOD_ID;
  }

  async evaluate(
    _input: WardleyIterationStrategyCycleExplainDefaultInput,
    _context: RequestContext,
  ): Promise<StrategyResult<WardleyIterationStrategyCycleExplainDefaultResult>> {
    const capturedAt = new Date().toISOString();
    return {
      signals: [{ name: 'mock', value: true, source: 'computed', capturedAt }],
      reasoning: [],
      insights: [{ text: `mock strategy for ${METHOD_ID}`, by: METHOD_ID, type: 'other' }],
      result: { mock: true, methodId: METHOD_ID },
    };
  }
}
