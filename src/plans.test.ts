// Needs Node 20.11 or later (mock.timers on Date).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { JSONRPCMessage, RequestId } from '@modelcontextprotocol/sdk/types.js';
import { computeChannelProof } from './channel-proof.js';
import { createEnrowServer, fetchPlansAccess, resetPlansAccessCache } from './server.js';

// Test secret and test credentials only: an API key, and a plugin token (the
// prefix of the tokens of the Enrow OAuth server).
const SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const API_KEY = 'test-credential-0001';
const PLUGIN_TOKEN = 'enrow_mcp_test-credential-0001';
const NOW_SECONDS = 1790000000;
const FIVE_MINUTES = 5 * 60 * 1000;

// The answer to tools/list of the server of 1.2.0 (src/server.ts of origin/main
// at 2e4d8da), as it is sent, written once with JSON.stringify(result, null, 2).
const REFERENCE_TEXT = readFileSync(new URL('./fixtures/tools-list-1.2.0.json', import.meta.url), 'utf8');
const REFERENCE = JSON.parse(REFERENCE_TEXT);
const THIRTEEN = [
  'find_email',
  'get_email_result',
  'find_emails_bulk',
  'get_emails_bulk_result',
  'verify_email',
  'get_verification_result',
  'verify_emails_bulk',
  'get_verifications_bulk_result',
  'find_phone',
  'get_phone_result',
  'find_phones_bulk',
  'get_phones_bulk_result',
  'get_account_info',
];

// What the Enrow API answers from now on (an error: fetch throws it; a
// function: fetch returns what it returns), and what went to it.
type Answer = { status: number; body: string };
const answerWith = (status: number, body: unknown): Answer => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body) });
let upstream: Answer | Error | (() => Promise<Response>);
type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown; signal: unknown };
let sent: Sent[];

beforeEach(() => {
  upstream = answerWith(200, {});
  sent = [];
  resetPlansAccessCache();
  mock.timers.enable({ apis: ['Date'], now: NOW_SECONDS * 1000 });
  mock.method(globalThis, 'fetch', async (input: URL | string, init: RequestInit) => {
    sent.push({
      url: String(input),
      method: String(init.method),
      headers: { ...(init.headers as Record<string, string>) },
      body: init.body,
      signal: init.signal,
    });
    if (upstream instanceof Error) throw upstream;
    if (typeof upstream === 'function') return upstream();
    return new Response(upstream.body, { status: upstream.status });
  });
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

// The result of a tools/list request, as it is sent: the JSON-RPC message is
// taken from the client end of an in-memory transport, then serialized.
async function toolsList(server: McpServer): Promise<{ tools: Record<string, unknown>[] }> {
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  const answered = new Promise<JSONRPCMessage>((resolve) => {
    client.onmessage = (message) => {
      if ('id' in message && message.id === 1) resolve(message);
    };
  });
  await client.start();
  await client.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const message = (await answered) as { result?: unknown };
  await server.close();
  return JSON.parse(JSON.stringify(message.result));
}

async function connect(
  options?: { plans?: boolean },
  getChannelSecret?: () => Promise<string | undefined>,
  onCredentialRefused?: (message: string, requestId: RequestId) => void,
) {
  const server = createEnrowServer(() => PLUGIN_TOKEN, getChannelSecret, onCredentialRefused, options);
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

// ── tools/list ──

test('the reference holds the thirteen tools of 1.2.0', () => {
  assert.deepEqual(REFERENCE.tools.map((tool: { name: string }) => tool.name), THIRTEEN);
});

test('without the plan option, tools/list is the one of 1.2.0, to the byte', async () => {
  const servers = {
    'as index.ts calls it': createEnrowServer(() => API_KEY),
    'as http-handler.ts called it': createEnrowServer(() => PLUGIN_TOKEN, async () => SECRET, () => {}),
    'with no options': createEnrowServer(() => PLUGIN_TOKEN, undefined, undefined, {}),
    'with plans: false': createEnrowServer(() => PLUGIN_TOKEN, undefined, undefined, { plans: false }),
  };
  for (const [label, server] of Object.entries(servers)) {
    const listed = await toolsList(server);
    assert.deepEqual(listed, REFERENCE, label);
    assert.equal(`${JSON.stringify(listed, null, 2)}\n`, REFERENCE_TEXT, label);
  }
  assert.equal(sent.length, 0);
});

test('with the plan option, the two plan tools follow the thirteen, and only get_account_info says more', async () => {
  const listed = await toolsList(createEnrowServer(() => PLUGIN_TOKEN, undefined, undefined, { plans: true }));
  assert.deepEqual(listed.tools.map((tool) => tool.name), [...THIRTEEN, 'list_plans', 'get_plan_payment_link']);
  const accountInfo = REFERENCE.tools[12];
  assert.deepEqual(listed.tools.slice(0, 13), [
    ...REFERENCE.tools.slice(0, 12),
    {
      ...accountInfo,
      description:
        'Get the remaining credit balance and the registered webhook URLs of the connected Enrow account. Use only when the user asks about their Enrow credits or webhooks, or after the user says a payment made through get_plan_payment_link is done, to confirm the new balance.',
    },
  ]);
  assert.deepEqual(listed.tools.slice(13), [
    {
      name: 'list_plans',
      description:
        'List the monthly credit plans of Enrow with their prices excluding tax, in the smallest unit of each currency. Read-only, no charge. Use only when the user asks what Enrow plans cost or wants to buy one.',
      inputSchema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: {} },
      annotations: { title: 'List plans', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      execution: { taskSupport: 'forbidden' },
    },
    {
      name: 'get_plan_payment_link',
      description:
        'Get a payment link for one monthly Enrow plan, for the connected Enrow account. The link opens a Stripe-hosted page where the user pays by card themselves: this tool charges nothing and the assistant never pays. Use only when the user asked to buy a plan, or agreed to after a search could not run for lack of credits. Give payment_url to the user as it is. Once the user says the payment is done, call get_account_info to read the new balance.',
      inputSchema: {
        type: 'object',
        properties: {
          credits: { type: 'integer', exclusiveMinimum: 0, description: 'Monthly credits of the plan, exactly as returned by list_plans' },
        },
        required: ['credits'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      },
      annotations: { title: 'Get plan payment link', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      execution: { taskSupport: 'forbidden' },
    },
  ]);
});

test('without the plan option, a call of either plan tool is an unknown tool, and nothing goes upstream', async () => {
  const client = await connect();
  for (const [name, args] of [['list_plans', {}], ['get_plan_payment_link', { credits: 1000 }]] as const) {
    assert.deepEqual(await client.callTool({ name, arguments: args }), {
      content: [{ type: 'text', text: `MCP error -32602: Tool ${name} not found` }],
      isError: true,
    });
  }
  assert.equal(sent.length, 0);
});

// ── get_plan_payment_link ──

const PAYMENT_URL = 'https://api.enrow.io/mpp/subscribe/test-link-0001';
const PURCHASE_URL = 'https://app.example.com/plans';
const LINK_READY = {
  detail: 'Test detail for the agent.',
  payment_url: PAYMENT_URL,
  payment_url_expires_at: '2026-12-01T18:00:00.000Z',
  plan: { amount: 1800, amount_excluding_tax: 1500, credits: 1000, currency: 'eur', interval: 'month', replaces_current_plan: false, tier: 'starter' },
  status: 402,
  terms_url: 'https://enrow.io/en/legal/terms-and-conditions',
  title: 'Payment Required',
  type: 'about:blank',
};
const BILLING_DETAILS = { code: 'billing_details_required', message: 'Test message: billing details are missing.', payment_url: PAYMENT_URL };

test('get_plan_payment_link sends POST /mpp/plans/{credits}, without a body, signed when a secret is given', async () => {
  upstream = answerWith(402, LINK_READY);
  for (const getChannelSecret of [undefined, async () => SECRET]) {
    const client = await connect({ plans: true }, getChannelSecret);
    await client.callTool({ name: 'get_plan_payment_link', arguments: { credits: 1000 } });
  }
  const proof = computeChannelProof(SECRET, { credential: PLUGIN_TOKEN, method: 'POST', path: '/mpp/plans/1000', query: '' }, NOW_SECONDS);
  assert.deepEqual(
    sent.map(({ url, method, headers, body }) => ({ url, method, headers, body })),
    [
      { url: 'https://api.enrow.io/mpp/plans/1000', method: 'POST', headers: { 'x-api-key': PLUGIN_TOKEN, 'Content-Type': 'application/json' }, body: undefined },
      {
        url: 'https://api.enrow.io/mpp/plans/1000',
        method: 'POST',
        headers: { 'x-api-key': PLUGIN_TOKEN, 'Content-Type': 'application/json', 'x-enrow-mcp-proof': proof },
        body: undefined,
      },
    ],
  );
});

test('a 402 is a result, not an error: the body of the Enrow API as it is', async () => {
  upstream = answerWith(402, LINK_READY);
  const client = await connect({ plans: true });
  const result = await client.callTool({ name: 'get_plan_payment_link', arguments: { credits: 1000 } });
  assert.deepEqual(result, { content: [{ type: 'text', text: JSON.stringify(LINK_READY, null, 2) }] });
  assert.ok(JSON.stringify(result).includes(PAYMENT_URL));
});

test('a 409 with a payment link is a result too', async () => {
  upstream = answerWith(409, BILLING_DETAILS);
  const client = await connect({ plans: true });
  const result = await client.callTool({ name: 'get_plan_payment_link', arguments: { credits: 1000 } });
  assert.deepEqual(result, { content: [{ type: 'text', text: JSON.stringify(BILLING_DETAILS, null, 2) }] });
});

test('any other refusal is a tool error with its message, and the purchase page when the body gives one', async () => {
  const client = await connect({ plans: true });
  const refusals: [Answer, string][] = [
    [answerWith(409, { code: 'already_subscribed', message: 'Test message: already on this plan.' }), 'Error 409: Test message: already on this plan.'],
    [answerWith(409, { code: 'billing_details_required', message: 'Test message: no link.', payment_url: '' }), 'Error 409: Test message: no link.'],
    [
      answerWith(409, { code: 'plan_change_in_app', message: 'Test message: change it in the app.', purchase_url: PURCHASE_URL }),
      `Error 409: Test message: change it in the app.\npurchase_url: ${PURCHASE_URL}`,
    ],
    [answerWith(403, { code: 'channel_not_supported', message: 'Test message: not from this channel.' }), 'Error 403: Test message: not from this channel.'],
    [answerWith(404, { code: 'unknown_plan', message: 'Test message: no such plan.' }), 'Error 404: Test message: no such plan.'],
    [answerWith(429, { code: 'rate_limited', message: 'Test message: slow down.' }), 'Error 429: Test message: slow down.'],
    [answerWith(503, 'Service Unavailable'), 'Error 503: Service Unavailable'],
  ];
  for (const [refusal, text] of refusals) {
    upstream = refusal;
    assert.deepEqual(await client.callTool({ name: 'get_plan_payment_link', arguments: { credits: 1000 } }), {
      content: [{ type: 'text', text }],
      isError: true,
    });
  }
  upstream = new Error('fetch failed');
  assert.deepEqual(await client.callTool({ name: 'get_plan_payment_link', arguments: { credits: 1000 } }), {
    content: [{ type: 'text', text: 'Network error calling Enrow API: fetch failed' }],
    isError: true,
  });
});

test('a plugin token that the Enrow API refuses itself reaches the refusal hook, as for the thirteen tools', async () => {
  const refused = mock.fn((_message: string, _requestId: RequestId) => {});
  const client = await connect({ plans: true }, undefined, refused);
  upstream = answerWith(401, { message: 'refused', reason: 'credential_refused' });
  const result = await client.callTool({ name: 'get_plan_payment_link', arguments: { credits: 1000 } });
  assert.deepEqual(result, { content: [{ type: 'text', text: 'Error 401: refused' }], isError: true });
  // The client sent its initialize request as id 0, then this call as id 1.
  assert.deepEqual(refused.mock.calls.map((call) => call.arguments), [['Error 401: refused', 1]]);
});

test('get_plan_payment_link refuses credits that are not a positive integer, before any request', async () => {
  const client = await connect({ plans: true });
  for (const credits of [0, -1000, 1000.5, '1000', null]) {
    const result = await client
      .callTool({ name: 'get_plan_payment_link', arguments: { credits } })
      .catch((err: unknown) => ({ isError: true, thrown: String(err) }));
    assert.equal(result.isError, true, JSON.stringify(credits));
  }
  assert.equal(sent.length, 0);
});

// ── list_plans ──

test('list_plans sends GET /mpp/plans and gives the body', async () => {
  const catalog = {
    plans: [{ amounts: { eur: 1500, gbp: 1500, usd: 1700 }, credits: 1000, interval: 'month', tier: 'starter' }],
    terms_url: 'https://enrow.io/en/legal/terms-and-conditions',
  };
  upstream = answerWith(200, catalog);
  const client = await connect({ plans: true });
  const result = await client.callTool({ name: 'list_plans', arguments: {} });
  assert.deepEqual(result, { content: [{ type: 'text', text: JSON.stringify(catalog, null, 2) }] });
  assert.deepEqual(
    sent.map(({ url, method, body }) => [method, url, body]),
    [['GET', 'https://api.enrow.io/mpp/plans', undefined]],
  );
});

// ── fetchPlansAccess ──

test('fetchPlansAccess never asks for an API key', async () => {
  for (const credential of [API_KEY, '', 'enrow_mcp', 'ENROW_MCP_test-credential-0001', 'x enrow_mcp_test-credential-0001']) {
    assert.equal(await fetchPlansAccess(credential, async () => SECRET), false, JSON.stringify(credential));
  }
  assert.equal(sent.length, 0);
});

test('fetchPlansAccess asks GET /mpp/access for a plugin token, signed when a secret is given', async () => {
  upstream = answerWith(200, { plans: true });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), true);
  resetPlansAccessCache();
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN, async () => SECRET), true);
  const proof = computeChannelProof(SECRET, { credential: PLUGIN_TOKEN, method: 'GET', path: '/mpp/access', query: '' }, NOW_SECONDS);
  assert.deepEqual(
    sent.map(({ url, method, headers, body }) => ({ url, method, headers, body })),
    [
      { url: 'https://api.enrow.io/mpp/access', method: 'GET', headers: { 'x-api-key': PLUGIN_TOKEN, 'Content-Type': 'application/json' }, body: undefined },
      {
        url: 'https://api.enrow.io/mpp/access',
        method: 'GET',
        headers: { 'x-api-key': PLUGIN_TOKEN, 'Content-Type': 'application/json', 'x-enrow-mcp-proof': proof },
        body: undefined,
      },
    ],
  );
  for (const { signal } of sent) assert.ok(signal instanceof AbortSignal);
});

test('fetchPlansAccess reads the prefix of the credential as it goes on the wire, without surrounding whitespace', async () => {
  upstream = answerWith(200, { plans: true });
  for (const credential of [` ${PLUGIN_TOKEN}`, `${PLUGIN_TOKEN}\t`, `\t${PLUGIN_TOKEN}\n`]) {
    resetPlansAccessCache();
    assert.equal(await fetchPlansAccess(credential), true, JSON.stringify(credential));
  }
  assert.equal(sent.length, 3);
});

test('fetchPlansAccess is true only on a 200 whose JSON body says plans: true, and never throws', async () => {
  const answers: [Answer, boolean][] = [
    [answerWith(200, { plans: true }), true],
    [answerWith(200, { plans: false }), false],
    [answerWith(200, { plans: 'true' }), false],
    [answerWith(200, { plans: 1 }), false],
    [answerWith(200, {}), false],
    [answerWith(200, null), false],
    [answerWith(200, [true]), false],
    [answerWith(200, '{"plans": tru'), false],
    [answerWith(200, ''), false],
    [answerWith(201, { plans: true }), false],
    [answerWith(401, { message: 'refused', reason: 'credential_refused' }), false],
    [answerWith(403, { code: 'channel_not_supported', message: 'refused' }), false],
    [answerWith(429, { message: 'slow down' }), false],
    [answerWith(500, { plans: true }), false],
    [answerWith(503, 'Service Unavailable'), false],
  ];
  for (const [access, plans] of answers) {
    resetPlansAccessCache();
    upstream = access;
    assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), plans, `${access.status} ${access.body}`);
  }
  resetPlansAccessCache();
  upstream = new Error('fetch failed');
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), false);
  // A body that fails while it is read.
  mock.method(globalThis, 'fetch', async () => {
    const body = new ReadableStream({
      pull(controller) {
        controller.error(new Error('reset'));
      },
    });
    return new Response(body, { status: 200 });
  });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), false);
  // A secret provider that fails: the request goes unsigned, as any other.
  mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ plans: true }), { status: 200 }));
  assert.equal(
    await fetchPlansAccess(PLUGIN_TOKEN, async () => {
      throw new Error('unavailable');
    }),
    true,
  );
});

// The deadline runs on a simulated clock: nothing waits 2 real seconds.
function simulateTimers() {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW_SECONDS * 1000 });
}
// Lets every pending callback and promise run (setImmediate is not simulated).
const flush = () => new Promise((resolve) => setImmediate(resolve));

// Something that never answers, and a promise that resolves once it is reached.
function hanging<T>() {
  let reached!: () => void;
  const isReached = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const never = () => {
    reached();
    return new Promise<T>(() => {});
  };
  return { isReached, never };
}

// `pending` has not answered 1,999 ms after the call, and answers false at 2,000.
async function answersFalseAtTheDeadline(pending: Promise<boolean>) {
  let answer: boolean | undefined;
  void pending.then((value) => {
    answer = value;
  });
  await flush();
  mock.timers.tick(1999);
  await flush();
  assert.equal(answer, undefined, 'answered before the deadline');
  mock.timers.tick(1);
  await flush();
  assert.equal(answer, false);
}

test('fetchPlansAccess answers false 2 seconds after the call when the channel secret never comes, and keeps nothing', async () => {
  simulateTimers();
  const secret = hanging<string | undefined>();
  const pending = fetchPlansAccess(PLUGIN_TOKEN, secret.never);
  await secret.isReached;
  await answersFalseAtTheDeadline(pending);
  assert.equal(sent.length, 0);
  // Nothing kept: the next call asks, and gets the answer of the API.
  upstream = answerWith(200, { plans: true });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), true);
  assert.equal(sent.length, 1);
});

test('fetchPlansAccess answers false 2 seconds after the call when the request never answers, even deaf to its abort', async () => {
  simulateTimers();
  const request = hanging<Response>();
  upstream = request.never;
  const pending = fetchPlansAccess(PLUGIN_TOKEN, async () => SECRET);
  await request.isReached;
  await answersFalseAtTheDeadline(pending);
  // The request was aborted at the deadline.
  assert.equal((sent[0].signal as AbortSignal).aborted, true);
  upstream = answerWith(200, { plans: true });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), true);
  assert.equal(sent.length, 2);
});

test('fetchPlansAccess answers false 2 seconds after the call when the body never ends', async () => {
  simulateTimers();
  const body = hanging<void>();
  upstream = async () =>
    new Response(
      new ReadableStream({
        pull: () => body.never(),
      }),
      { status: 200 },
    );
  const pending = fetchPlansAccess(PLUGIN_TOKEN);
  await body.isReached;
  await answersFalseAtTheDeadline(pending);
  upstream = answerWith(200, { plans: true });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), true);
  assert.equal(sent.length, 2);
});

test('fetchPlansAccess drops an answer that comes after the deadline', async () => {
  simulateTimers();
  let giveSecret!: (secret: string) => void;
  const late = new Promise<string>((resolve) => {
    giveSecret = resolve;
  });
  let asked!: () => void;
  const isAsked = new Promise<void>((resolve) => {
    asked = resolve;
  });
  upstream = answerWith(200, { plans: true });
  const pending = fetchPlansAccess(PLUGIN_TOKEN, () => {
    asked();
    return late;
  });
  await isAsked;
  await answersFalseAtTheDeadline(pending);
  // The secret comes, the request goes and the API opens the tools: too late.
  giveSecret(SECRET);
  await flush();
  assert.equal(sent.length, 1);
  assert.equal((sent[0].signal as AbortSignal).aborted, true);
  upstream = answerWith(200, { plans: false });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), false);
  assert.equal(sent.length, 2);
});

test('the deadline waits 2 seconds, and its timer never keeps the process alive', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const timers: { ms: unknown; timer: NodeJS.Timeout }[] = [];
  mock.method(globalThis, 'setTimeout', (callback: () => void, ms?: number) => {
    const timer = realSetTimeout(callback, ms);
    timers.push({ ms, timer });
    return timer;
  });
  upstream = answerWith(200, { plans: true });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), true);
  assert.deepEqual(timers.map(({ ms, timer }) => [ms, timer.hasRef()]), [[2000, false]]);
});

test('fetchPlansAccess keeps an answer of the Enrow API for 5 minutes, true or false', async () => {
  upstream = answerWith(200, { plans: true });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), true);
  upstream = answerWith(200, { plans: false });
  mock.timers.setTime(NOW_SECONDS * 1000 + FIVE_MINUTES - 1);
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), true);
  assert.equal(sent.length, 1);
  mock.timers.setTime(NOW_SECONDS * 1000 + FIVE_MINUTES);
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), false);
  assert.equal(sent.length, 2);
  upstream = answerWith(200, { plans: true });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), false);
  assert.equal(sent.length, 2);
  // A refusal of the API is an answer too.
  resetPlansAccessCache();
  upstream = answerWith(403, { code: 'channel_not_supported', message: 'refused' });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), false);
  upstream = answerWith(200, { plans: true });
  assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), false);
  assert.equal(sent.length, 3);
});

test('fetchPlansAccess does not keep a failure', async () => {
  const failures = [answerWith(503, 'Service Unavailable'), answerWith(500, {}), answerWith(429, {}), answerWith(200, 'not json'), new Error('fetch failed')];
  for (const failure of failures) {
    resetPlansAccessCache();
    sent = [];
    upstream = failure;
    assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), false);
    upstream = answerWith(200, { plans: true });
    assert.equal(await fetchPlansAccess(PLUGIN_TOKEN), true, String(failure instanceof Error ? failure : failure.status));
    assert.equal(sent.length, 2);
  }
});

test('fetchPlansAccess keeps 1,000 connections at most, the oldest answer going first', async () => {
  upstream = answerWith(200, { plans: true });
  const token = (i: number) => `enrow_mcp_test-credential-${String(i).padStart(4, '0')}`;
  for (let i = 0; i <= 1000; i++) await fetchPlansAccess(token(i));
  assert.equal(sent.length, 1001);
  // Kept: the 1,000 latest.
  await fetchPlansAccess(token(1));
  await fetchPlansAccess(token(1000));
  assert.equal(sent.length, 1001);
  // Gone: the first one.
  await fetchPlansAccess(token(0));
  assert.equal(sent.length, 1002);
});
