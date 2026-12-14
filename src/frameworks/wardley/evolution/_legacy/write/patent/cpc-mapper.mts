// CPC Mapper: translate Wardley component capabilities into CPC codes
// via progressive discovery through the CPC hierarchy.
//
// Resolution strategy:
//   1. LLM identifies the CPC section + class (e.g., "G06")
//   2. Cache/BigQuery provides real subclasses → LLM picks (e.g., "G06F")
//   3. Cache/BigQuery provides real groups → LLM picks (e.g., "G06F9/")
//   4. Optionally: cache provides subgroups → LLM picks (e.g., "G06F9/455")
//
// At each level, the LLM chooses from REAL codes that exist in the patent
// database — no guessing in the void.
//
// Fallback: if BigQuery/cache is unavailable, the LLM returns a 4-char code
// from its training knowledge (graceful degradation).
//
// No last resort: when both paths come back empty the mapper throws instead of
// answering ['G06F'] (product-owner decision: a guess must never pass as an
// answer). Scoring every unresolved component as "generic computing" would put
// a default position in the results. Mirrors wardley-evolution-benchmark
// (evaluators/_cpc-mapper.ts).
//
// Pipeline integration:
//   cpc-evolution-strategy.mjs calls mapCapabilityToCPC(capability, options)
//   which returns 1-5 CPC codes at the most specific level discovered.

import { getStrategyLLM } from '#lib/llm/registry.mjs';
import type { CpcEntry, CpcMappingResult } from '#types/patent.mjs';
import type { LLMCall } from '#types/llm.mjs';
import { getPrompt } from '#lib/prompts/registry.mjs';
import { getCurrentCollector } from '#lib/degradation/index.mjs';

// ─── CPC code validation ───────────────────────────────────────────────────

/**
 * Regex for a valid CPC code at any level of the hierarchy:
 *   - Subclass:  G06F           (4 chars)
 *   - Group:     G06F9/         (subclass + digits + slash)
 *   - Subgroup:  G06F9/455      (group + digits)
 *   - Full:      G06F9/45558    (group + longer digits)
 */
export const CPC_CODE_REGEX = /^[A-H]\d{2}[A-Z](\d+\/([\d]+)?)?$/;

/**
 * Validate a CPC code string at any hierarchy level.
 * @param {string} code
 * @returns {boolean}
 */
export function isValidCpcCode(code: unknown): boolean {
  return typeof code === 'string' && CPC_CODE_REGEX.test(code);
}

// ─── LLM prompt templates ──────────────────────────────────────────────────

// Prompt text lives in prompts/cpc-mapper.{pick-class,pick-from-list,fallback}.md.

// ─── Response parsers (registered in src/lib/prompts/init.mts) ─────────────

export function parseCpcPickClass(response: string): string | null {
  const match = response.match(/\b([A-H]\d{2})\b/);
  return match ? match[1] : null;
}

export function parseCpcPickFromList(response: string, ctx: { codeEntries: CpcEntry[] }): string[] {
  const availableCodes = new Set(ctx.codeEntries.map((e) => e.code));
  const selected = response
    .split(/[\s,;\n]+/)
    .map((s) => s.trim())
    .filter((s) => availableCodes.has(s));
  return [...new Set(selected)].slice(0, 3);
}

export function parseCpcFallback(response: string): string[] {
  const codes = response
    .split(/[\s,;\n]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^[A-H]\d{2}[A-Z]$/.test(s));
  return [...new Set(codes)].slice(0, 5);
}

// ─── Internal LLM helpers ───────────────────────────────────────────────────

/**
 * Ask LLM to identify the CPC class (3 chars) for a capability.
 * @param {string} capability
 * @param {function} llmCall
 * @returns {Promise<string|null>} 3-char class code or null
 */
async function llmPickClass(capability: string, llmCall: LLMCall): Promise<string | null> {
  const p = getPrompt('cpc-mapper', 'pick-class');
  const built = p.build({ capability });
  const response = await llmCall(built.user, undefined, { systemPrompt: built.system });
  return p.parse(response);
}

/**
 * Ask LLM to pick from a list of real CPC codes (with titles and parent context).
 * @param {string} capability
 * @param {Array<{code: string, cnt: number, title?: string}>} codeEntries - Available codes
 * @param {function} llmCall
 * @param {Object} [options]
 * @param {Array<{code: string, title: string}>} [options.parentPath] - Breadcrumb of parent selections
 * @returns {Promise<string[]>} Selected codes (1-3)
 */
async function llmPickFromList(
  capability: string,
  codeEntries: CpcEntry[],
  llmCall: LLMCall,
  options: { parentPath?: Array<{ code: string; title: string }> } = {},
): Promise<string[]> {
  if (codeEntries.length === 0) return [];
  if (codeEntries.length === 1) return [codeEntries[0].code];

  // Format codes with titles and patent counts
  const codesList = codeEntries
    .map((e) => {
      const title = e.title && e.title !== e.code ? ` — ${e.title}` : '';
      return `${e.code}${title} (${formatCount(e.cnt)} patents)`;
    })
    .join('\n');

  // Format parent context as breadcrumb
  const parentContext = options.parentPath?.length
    ? `\nParent classification path:\n${options.parentPath.map((p: any) => `  ${p.code} (${p.title})`).join(' > ')}\n`
    : '';

  const p = getPrompt('cpc-mapper', 'pick-from-list');
  const built = p.build({ capability, parent_context: parentContext, codes_list: codesList });
  const response = await llmCall(built.user, undefined, { systemPrompt: built.system });
  return p.parse(response, { codeEntries });
}

/**
 * Format a number for display (e.g., 8780599 → "8.8M").
 * @param {number} n
 * @returns {string}
 */
function formatCount(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(0) + 'K';
  return String(n);
}

// ─── Standalone LLM fallback (no cache) ─────────────────────────────────────

// LLM_FALLBACK_PROMPT moved to prompts/cpc-mapper.fallback.md.

/**
 * Fallback: ask LLM to produce CPC codes without progressive discovery.
 * Used when BigQuery/cache is unavailable.
 * @param {string} capability
 * @param {function} llmCall
 * @returns {Promise<string[]>} Array of 4-char CPC codes
 */
async function llmFallbackMapping(capability: string, llmCall: LLMCall): Promise<string[]> {
  const p = getPrompt('cpc-mapper', 'fallback');
  const built = p.build({ capability });
  const response = await llmCall(built.user, undefined, { systemPrompt: built.system });
  return p.parse(response);
}

// ─── Progressive discovery engine ───────────────────────────────────────────

/**
 * Progressively discover CPC codes through the hierarchy.
 *
 * Flow:
 *   1. LLM picks class (3 chars)
 *   2. Cache → subclasses (with titles) → LLM picks (4 chars)
 *   3. Cache → groups (with titles) → LLM picks (e.g., "G06F9/")
 *   4. Cache → subgroups (with titles) → LLM picks (e.g., "G06F9/455")
 *
 * At each level, the LLM sees:
 *   - The parent classification path (breadcrumb)
 *   - Code titles from cpc.definition (not just raw codes)
 *
 * @param {string} capability - Technology capability text
 * @param {function} llmCall - LLM call function
 * @param {import('./cpc-taxonomy-cache.mjs').CpcTaxonomyCache} taxonomyCache
 * @returns {Promise<{codes: string[], titles: Record<string, string>}>}
 */
async function progressiveDiscovery(
  capability: string,
  llmCall: LLMCall,
  taxonomyCache: {
    getSubclasses: (c: string) => Promise<CpcEntry[]>;
    getGroups: (c: string) => Promise<CpcEntry[]>;
    getSubgroups: (c: string) => Promise<CpcEntry[]>;
  },
): Promise<CpcMappingResult> {
  const parentPath: Array<{ code: string; title: string }> = [];
  const titles: Record<string, string> = {};

  // Helper: find entry by code in a list
  const findEntry = (list: CpcEntry[], code: string) => list.find((e: CpcEntry) => e.code === code);

  // Step 1: LLM identifies the class
  const classCode = await llmPickClass(capability, llmCall);
  if (!classCode) return { codes: [], titles };

  // Step 2: Get real subclasses from cache/BigQuery (with titles)
  const subclasses = await taxonomyCache.getSubclasses(classCode);
  if (subclasses.length === 0) return { codes: [], titles };

  const selectedSubclasses = await llmPickFromList(capability, subclasses, llmCall, { parentPath });
  if (selectedSubclasses.length === 0) return { codes: [], titles };

  // Record titles and build parent path
  for (const code of selectedSubclasses) {
    const entry = findEntry(subclasses, code);
    if (entry?.title) titles[code] = entry.title;
  }
  const scEntry = findEntry(subclasses, selectedSubclasses[0]);
  parentPath.push({ code: selectedSubclasses[0], title: scEntry?.title || selectedSubclasses[0] });

  // Step 3: For each selected subclass, get groups
  const allGroups = [];
  for (const sc of selectedSubclasses.slice(0, 2)) {
    const groups = await taxonomyCache.getGroups(sc);
    if (groups.length > 0) allGroups.push(...groups);
  }

  if (allGroups.length === 0) return { codes: selectedSubclasses, titles };

  const selectedGroups = await llmPickFromList(capability, allGroups, llmCall, { parentPath });
  if (selectedGroups.length === 0) return { codes: selectedSubclasses, titles };

  for (const code of selectedGroups) {
    const entry = findEntry(allGroups, code);
    if (entry?.title) titles[code] = entry.title;
  }
  const grpEntry = findEntry(allGroups, selectedGroups[0]);
  parentPath.push({ code: selectedGroups[0], title: grpEntry?.title || selectedGroups[0] });

  // Step 4: For each selected group, get subgroups
  const allSubgroups = [];
  for (const grp of selectedGroups.slice(0, 2)) {
    const subgroups = await taxonomyCache.getSubgroups(grp);
    if (subgroups.length > 0) allSubgroups.push(...subgroups);
  }

  if (allSubgroups.length === 0) return { codes: selectedGroups, titles };

  const selectedSubgroups = await llmPickFromList(capability, allSubgroups, llmCall, {
    parentPath,
  });
  if (selectedSubgroups.length === 0) return { codes: selectedGroups, titles };

  for (const code of selectedSubgroups) {
    const entry = findEntry(allSubgroups, code);
    if (entry?.title) titles[code] = entry.title;
  }

  return { codes: selectedSubgroups, titles };
}

// ─── Main public API ────────────────────────────────────────────────────────

/**
 * Map a capability string to 1-5 CPC codes via progressive discovery.
 *
 * Resolution cascade:
 *   1. Progressive discovery (LLM + cache/BigQuery hierarchy with titles)
 *   2. LLM fallback (no cache — LLM guesses from training knowledge)
 *
 * **Return contract:** Returns { codes: string[] (1-5), titles: Record<string,string> },
 * codes never empty. Throws when the capability is empty or both paths
 * resolve nothing — there is no default code (see the file header).
 *
 * @param {string} capability - Technology capability or component description
 * @param {Object} [options]
 * @param {function} [options.llmCall] - Injected LLM call function
 * @param {import('./cpc-taxonomy-cache.mjs').CpcTaxonomyCache} [options.taxonomyCache] - CPC cache
 * @returns {Promise<{codes: string[], titles: Record<string, string>}>}
 */
export async function mapCapabilityToCPC(
  capability: string,
  options: { llmCall?: LLMCall; taxonomyCache?: any } = {},
): Promise<CpcMappingResult> {
  const cap = (typeof capability === 'string' ? capability : '').trim();
  if (!cap) throw new Error('cpc-mapper: no CPC code could be resolved — the capability is empty');

  // Resolve LLM call function
  const llmCall =
    typeof options.llmCall === 'function' ? options.llmCall : getStrategyLLM('cpc-mapper');

  // Path 1: Progressive discovery with taxonomy cache. Failures fall
  // through to the LLM fallback below — record on the ambient collector
  // so the user can correlate an eventual refusal with its root cause.
  if (options.taxonomyCache) {
    const collector = getCurrentCollector();
    try {
      const result = await progressiveDiscovery(cap, llmCall, options.taxonomyCache);
      if (result.codes.length > 0) {
        return { codes: result.codes.slice(0, 5), titles: result.titles };
      }
    } catch (err) {
      if (collector) collector.recordError('cpc-mapper:progressive', err, { recoverable: true });
    }
  }

  // Path 2: LLM fallback (no cache, returns 4-char codes, no titles)
  let llmError: unknown = null;
  try {
    const codes = await llmFallbackMapping(cap, llmCall);
    if (codes.length > 0) {
      return { codes: codes.slice(0, 5), titles: {} };
    }
  } catch (err) {
    llmError = err;
  }

  // No default code: an unresolved component must not be scored as G06F.
  const cause = llmError instanceof Error ? `: ${llmError.message}` : '';
  throw new Error(`cpc-mapper: no CPC code could be resolved for "${cap}"${cause}`, {
    cause: llmError ?? undefined,
  });
}

/**
 * Map a component to CPC codes.
 *
 * Uses component.capability (from identify-capability pipeline) if available,
 * otherwise falls back to component.name.
 *
 * @param {import('../strategies/capacity/base-strategy.mjs').ComponentInput} component
 * @param {function} [llmCall] - Optional LLM call function
 * @param {Object} [options]
 * @param {import('./cpc-taxonomy-cache.mjs').CpcTaxonomyCache} [options.taxonomyCache]
 * @returns {Promise<{codes: string[], titles: Record<string, string>}>}
 */
export async function mapComponentToCpc(
  component: {
    name?: string;
    capability?: string;
    description?: string;
    metadata?: Record<string, unknown>;
  },
  llmCall: LLMCall,
  options: { taxonomyCache?: any } = {},
): Promise<CpcMappingResult> {
  const capability = component.capability || component.name || '';
  return mapCapabilityToCPC(capability, {
    llmCall,
    taxonomyCache: options.taxonomyCache,
  });
}

// ─── Exports for testing ────────────────────────────────────────────────────

export { llmPickClass, llmPickFromList, llmFallbackMapping, progressiveDiscovery, formatCount };
