// Unit tests for llm-call: interpolation + OpenCode provider routing with stubbed fetch.
// Real Agent SDK / OpenCode network calls are intentionally out of scope.

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  interpolate,
  createLLMCall,
  createStructuredLLMCall,
  createOpenCodeCall,
  createOpenCodeLogprobCall,
  rejectImageInput,
} from './llm-call.mjs';
import { runWithUsageCollector, type LlmUsageAggregate } from './usage-context.mjs';

describe('interpolate', () => {
  it('replaces {{var}} placeholders', () => {
    assert.equal(
      interpolate('Hello {{name}}, you are {{age}}', { name: 'World', age: 42 }),
      'Hello World, you are 42',
    );
  });

  it('returns template unchanged when variables map is empty', () => {
    assert.equal(interpolate('No vars here', {}), 'No vars here');
  });

  it('returns template unchanged when variables is undefined', () => {
    assert.equal(interpolate('Plain template'), 'Plain template');
  });

  it('preserves placeholder when variable is missing', () => {
    assert.equal(interpolate('Missing {{unknown}}', { other: 'val' }), 'Missing {{unknown}}');
  });

  it('stringifies numeric and boolean values', () => {
    assert.equal(interpolate('{{n}}/{{b}}', { n: 3, b: true }), '3/true');
  });
});

// ─── OpenCode fetch stubbing ────────────────────────────────────────────────

describe('createOpenCodeCall — fetch stubbed', () => {
  let originalFetch: typeof fetch;
  let capturedUrl: string | undefined;
  let capturedBody: any;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('throws a clear error when apiKey is missing', async () => {
    const call = createOpenCodeCall({ apiKey: undefined });
    await assert.rejects(() => call('hello', {}), /OPENCODE_API_KEY/);
  });

  it('POSTs interpolated prompt to the configured baseUrl', async () => {
    globalThis.fetch = (async (url: any, init: any) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: '42' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const call = createOpenCodeCall({ apiKey: 'test-key', baseUrl: 'https://example.test/v1' });
    const result = await call('Solve {{q}}', { q: '2+2' });

    assert.equal(result, '42');
    assert.equal(capturedUrl, 'https://example.test/v1/chat/completions');
    assert.equal(capturedBody.messages[0].content, 'Solve 2+2');
  });

  it('throws when the response status is not OK', async () => {
    globalThis.fetch = (async () => new Response('boom', { status: 500 })) as typeof fetch;
    const call = createOpenCodeCall({ apiKey: 'k' });
    await assert.rejects(() => call('x', {}), /OpenCode API error 500/);
  });

  it('throws when the response has no content', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ choices: [{}] }), { status: 200 })) as typeof fetch;
    const call = createOpenCodeCall({ apiKey: 'k' });
    await assert.rejects(() => call('x', {}), /empty response/);
  });

  it('injects factory-level systemPrompt as the first role:"system" message', async () => {
    globalThis.fetch = (async (_url: any, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
      });
    }) as typeof fetch;

    const call = createOpenCodeCall({ apiKey: 'k', systemPrompt: 'You are an expert.' });
    await call('hello', {});

    assert.equal(capturedBody.messages.length, 2);
    assert.deepEqual(capturedBody.messages[0], { role: 'system', content: 'You are an expert.' });
    assert.equal(capturedBody.messages[1].role, 'user');
    assert.equal(capturedBody.messages[1].content, 'hello');
  });

  it('lets per-call opts.systemPrompt override the factory-level systemPrompt', async () => {
    globalThis.fetch = (async (_url: any, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
      });
    }) as typeof fetch;

    const call = createOpenCodeCall({ apiKey: 'k', systemPrompt: 'factory default' });
    await call('hi', {}, { systemPrompt: 'per-call override' });

    assert.equal(capturedBody.messages[0].content, 'per-call override');
  });

  it('omits the system message when no systemPrompt is provided', async () => {
    globalThis.fetch = (async (_url: any, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
      });
    }) as typeof fetch;

    const call = createOpenCodeCall({ apiKey: 'k' });
    await call('hi', {});

    assert.equal(capturedBody.messages.length, 1);
    assert.equal(capturedBody.messages[0].role, 'user');
  });

  // ── Image input (vision) ──────────────────────────────────────────────────

  it('keeps the user content a plain string when no image is attached', async () => {
    globalThis.fetch = (async (_url: any, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
      });
    }) as typeof fetch;

    const call = createOpenCodeCall({ apiKey: 'k' });
    await call('hi', {}, { images: [] });

    // Empty list must be indistinguishable from no list at all: adding vision
    // support may not change the body of any existing text strategy.
    assert.equal(typeof capturedBody.messages[0].content, 'string');
    assert.equal(capturedBody.messages[0].content, 'hi');
  });

  it('encodes attached images as OpenAI-compatible image_url data URIs', async () => {
    globalThis.fetch = (async (_url: any, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
      });
    }) as typeof fetch;

    const call = createOpenCodeCall({ apiKey: 'k', systemPrompt: 'transcribe' });
    await call('read this', {}, { images: [{ mediaType: 'image/png', base64: 'QUJD' }] });

    assert.equal(capturedBody.messages[0].role, 'system');
    const user = capturedBody.messages[1];
    assert.equal(user.role, 'user');
    assert.deepEqual(user.content, [
      { type: 'text', text: 'read this' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
    ]);
  });

  it('carries several images in order, after the text part', async () => {
    globalThis.fetch = (async (_url: any, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
      });
    }) as typeof fetch;

    const call = createOpenCodeCall({ apiKey: 'k' });
    await call(
      'two maps',
      {},
      {
        images: [
          { mediaType: 'image/png', base64: 'AAA' },
          { mediaType: 'image/png', base64: 'BBB' },
        ],
      },
    );

    assert.deepEqual(
      capturedBody.messages[0].content.map((p: any) => p.type),
      ['text', 'image_url', 'image_url'],
    );
    assert.equal(capturedBody.messages[0].content[1].image_url.url, 'data:image/png;base64,AAA');
    assert.equal(capturedBody.messages[0].content[2].image_url.url, 'data:image/png;base64,BBB');
  });
});

describe('text-only backends refuse image input', () => {
  // These reject BEFORE any network / subprocess work, so no real LLM is
  // involved. Silently dropping the image would surface as an inexplicable
  // quality regression — the refusal is the contract.

  it('createLLMCall (agent-sdk) rejects attached images', async () => {
    const call = createLLMCall();
    await assert.rejects(
      () => call('describe', {}, { images: [{ mediaType: 'image/png', base64: 'AAA' }] }),
      /Provider "agent-sdk" does not support image input/,
    );
  });

  it('createStructuredLLMCall (agent-sdk) rejects attached images', async () => {
    const call = createStructuredLLMCall({ schema: { type: 'object' } });
    await assert.rejects(
      () => call('describe', {}, { images: [{ mediaType: 'image/png', base64: 'AAA' }] }),
      /Provider "agent-sdk" does not support image input/,
    );
  });

  it('createOpenCodeLogprobCall rejects attached images', async () => {
    const call = createOpenCodeLogprobCall({ apiKey: 'k' });
    await assert.rejects(
      () => call('classify', {}, { images: [{ mediaType: 'image/png', base64: 'AAA' }] }),
      /does not support image input/,
    );
  });

  it('is a pure guard: an empty list never trips it', () => {
    // Asserted on the guard directly — calling the agent-sdk drivers with an
    // empty list would proceed to a REAL subprocess call, which these unit
    // tests must never do.
    assert.doesNotThrow(() => rejectImageInput('agent-sdk', { images: [] }));
    assert.doesNotThrow(() => rejectImageInput('agent-sdk', {}));
    assert.doesNotThrow(() => rejectImageInput('agent-sdk', undefined));
    assert.throws(
      () => rejectImageInput('agent-sdk', { images: [{ mediaType: 'image/png', base64: 'A' }] }),
      /does not support image input/,
    );
  });
});

describe('createOpenCodeLogprobCall — fetch stubbed', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns the parsed text and logprobs (top token + alternatives)', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: 'Commodity' },
              logprobs: {
                content: [
                  {
                    token: 'Commodity',
                    logprob: -0.1,
                    top_logprobs: [
                      { token: 'Commodity', logprob: -0.1 },
                      { token: 'Product', logprob: -1.2 },
                    ],
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;

    const call = createOpenCodeLogprobCall({ apiKey: 'k' });
    const { text, logprobs } = await call('Classify {{x}}', { x: 'Electricity' });

    assert.equal(text, 'Commodity');
    assert.equal(logprobs.length, 2);
    assert.equal(logprobs[0].token, 'Commodity');
    assert.equal(logprobs[1].token, 'Product');
  });

  it('throws when apiKey missing', async () => {
    const call = createOpenCodeLogprobCall({ apiKey: undefined });
    await assert.rejects(() => call('x', {}), /OPENCODE_API_KEY/);
  });

  it('injects systemPrompt as role:"system" when provided', async () => {
    let capturedBody: any;
    globalThis.fetch = (async (_url: any, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'x' }, logprobs: { content: [] } }] }),
        { status: 200 },
      );
    }) as typeof fetch;

    const call = createOpenCodeLogprobCall({ apiKey: 'k', systemPrompt: 'classify strictly' });
    await call('q', {});

    assert.equal(capturedBody.messages[0].role, 'system');
    assert.equal(capturedBody.messages[0].content, 'classify strictly');
  });
});

// ─── CP9: provider records usage from a faked (stubbed) API response ─────────
// The http-api backend (createOpenCodeCall) reads token usage from the
// OpenAI-compatible `usage.{prompt_tokens,completion_tokens}` fields. With a
// stubbed fetch we can assert the record folds into the ambient collector.
describe('createOpenCodeCall — usage recording (CP9)', () => {
  let originalFetch: typeof fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('records prompt/completion tokens into the ambient usage collector', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'ok' } }],
          usage: { prompt_tokens: 31, completion_tokens: 12 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;

    let agg!: LlmUsageAggregate;
    await runWithUsageCollector(
      async () => {
        const call = createOpenCodeCall({ apiKey: 'k' });
        await call('hello', {});
      },
      (a) => {
        agg = a;
      },
    );

    assert.equal(agg.llmCalls, 1);
    assert.equal(agg.inputTokens, 31);
    assert.equal(agg.outputTokens, 12);
  });

  it('counts the call but leaves token sums undefined when the response omits usage', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), // no usage field
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;

    let agg!: LlmUsageAggregate;
    await runWithUsageCollector(
      async () => {
        const call = createOpenCodeCall({ apiKey: 'k' });
        await call('hello', {});
      },
      (a) => {
        agg = a;
      },
    );

    assert.equal(agg.llmCalls, 1);
    assert.equal(agg.inputTokens, undefined);
    assert.equal(agg.outputTokens, undefined);
  });
});
