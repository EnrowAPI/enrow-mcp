import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, mock, test } from 'node:test';
import type { ChannelSecretProvider } from './channel-proof.js';
import { resetPlansAccessCache, setPlansAccessTimeout } from './server.js';

// Test credentials only: an API key, and a plugin token (the prefix of the
// tokens of the Enrow OAuth server).
const API_KEY = 'test-credential-0001';
const PLUGIN_TOKEN = 'enrow_mcp_test-credential-0001';
// Two more plugin tokens: the Enrow API opens the plan tools to the first only.
const OPEN_TOKEN = 'enrow_mcp_test-credential-0002';
const CLOSED_TOKEN = 'enrow_mcp_test-credential-0003';
const ID = '3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f';
const REFUSED = 'This connection to Enrow is not valid. Please reconnect Enrow and try again.';

// The answer to tools/list of the server of 1.2.0 (see plans.test.ts).
const REFERENCE = JSON.parse(readFileSync(new URL('./fixtures/tools-list-1.2.0.json', import.meta.url), 'utf8'));

const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
const withCredential = (credential: string) => ({ ...HEADERS, authorization: `Bearer ${credential}` });

const toolCall = (id: number, name: string, args: Record<string, unknown> = {}) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: args },
});
const TOOLS_LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const INITIALIZE = {
  jsonrpc: '2.0',
  id: 0,
  method: 'initialize',
  params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test-client', version: '0.0.0' } },
};
const INITIALIZED = { jsonrpc: '2.0', method: 'notifications/initialized' };
const ACCOUNT_INFO = toolCall(7, 'get_account_info');
const FIND_EMAIL = toolCall(8, 'find_email', { fullname: 'Ada Lovelace', company_domain: 'example.com' });
const LIST_PLANS = toolCall(3, 'list_plans');
const PAYMENT_LINK = toolCall(4, 'get_plan_payment_link', { credits: 1000 });

// Answers of the Enrow API.
type Answer = { status: number; body: string };
const answer = (status: number, body: unknown): Answer => ({ status, body: JSON.stringify(body) });
const OPEN = answer(200, { plans: true });
const CLOSED = answer(200, { plans: false });
const CATALOG = { plans: [{ amounts: { eur: 1500, gbp: 1500, usd: 1700 }, credits: 1000, interval: 'month', tier: 'starter' }] };
const LINK_READY = { detail: 'Test detail for the agent.', payment_url: 'https://api.enrow.io/mpp/subscribe/test-link-0001', status: 402 };

// The flag and the public URL are read when the module loads.
delete process.env.MCP_PATH;
delete process.env.MCP_PUBLIC_URL;
delete process.env.OAUTH_DISCOVERY_ENABLED;
const { listener } = (await import('./http-handler.js')) as typeof import('./http-handler.js');

const realFetch = globalThis.fetch;
// What the Enrow API answers: `accessFor` to the access check of a credential,
// `upstreamAt` by path, `upstream` for any other.
let upstream: Answer;
let upstreamAt: Record<string, Answer>;
let accessFor: Record<string, Answer>;
// The paths that went upstream, and the credential of each access check.
let sent: string[];
let asked: (string | null)[];

beforeEach(() => {
  upstream = answer(200, { credits: 42 });
  upstreamAt = {};
  accessFor = {};
  sent = [];
  asked = [];
  resetPlansAccessCache();
  mock.method(globalThis, 'fetch', async (input: URL | string, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    const credential = new Headers(init?.headers).get('x-api-key');
    sent.push(pathname);
    if (pathname === '/mpp/access') asked.push(credential);
    const { status, body } = (pathname === '/mpp/access' && credential !== null && accessFor[credential]) || upstreamAt[pathname] || upstream;
    return new Response(body, { status });
  });
});
afterEach(() => {
  setPlansAccessTimeout();
  mock.restoreAll();
});

// As http.ts runs the listener: behind a standalone Node server.
async function post(credential: string, body: unknown, getChannelSecret?: ChannelSecretProvider) {
  const server = createServer((req, res) => void listener(req, res, getChannelSecret));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const res = await realFetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: withCredential(credential), body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : text };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const toolResult = (id: number, text: string) => ({ result: { content: [{ type: 'text', text }] }, jsonrpc: '2.0', id });
const toolError = (id: number, text: string) => ({ result: { content: [{ type: 'text', text }], isError: true }, jsonrpc: '2.0', id });
const names = (listed: { result: { tools: { name: string }[] } }) => listed.result.tools.map((tool) => tool.name);

test('a tools/list asks the Enrow API once; closed, the list is the one of 1.2.0', async () => {
  upstreamAt['/mpp/access'] = CLOSED;
  assert.deepEqual(await post(PLUGIN_TOKEN, TOOLS_LIST), { status: 200, body: { result: REFERENCE, jsonrpc: '2.0', id: 1 } });
  assert.deepEqual(sent, ['/mpp/access']);
});

test('opened, the list has the two plan tools after the thirteen', async () => {
  upstreamAt['/mpp/access'] = OPEN;
  const { status, body } = await post(PLUGIN_TOKEN, TOOLS_LIST);
  assert.equal(status, 200);
  assert.deepEqual(names(body), [...REFERENCE.tools.map((tool: { name: string }) => tool.name), 'list_plans', 'get_plan_payment_link']);
  assert.deepEqual(sent, ['/mpp/access']);
});

test('a batch with two tools/list asks once', async () => {
  upstreamAt['/mpp/access'] = OPEN;
  const { body } = await post(PLUGIN_TOKEN, [TOOLS_LIST, { ...TOOLS_LIST, id: 2 }]);
  assert.deepEqual(body.map(names), Array(2).fill([...REFERENCE.tools.map((tool: { name: string }) => tool.name), 'list_plans', 'get_plan_payment_link']));
  assert.deepEqual(sent, ['/mpp/access']);
});

test('an API key is never asked about, and gets the list of 1.2.0', async () => {
  upstream = OPEN;
  assert.deepEqual(await post(API_KEY, TOOLS_LIST), { status: 200, body: { result: REFERENCE, jsonrpc: '2.0', id: 1 } });
  assert.deepEqual(sent, []);
});

test('a notification, or a call of one of the thirteen tools asks nothing; an initialize asks once, for the contact card', async () => {
  upstreamAt['/mpp/access'] = OPEN;
  assert.equal((await post(PLUGIN_TOKEN, INITIALIZE)).status, 200);
  assert.deepEqual(await post(PLUGIN_TOKEN, INITIALIZED), { status: 202, body: '' });
  assert.deepEqual(await post(PLUGIN_TOKEN, ACCOUNT_INFO), { status: 200, body: toolResult(7, '{\n  "credits": 42\n}') });
  upstream = answer(200, { id: ID });
  await post(PLUGIN_TOKEN, [FIND_EMAIL, ACCOUNT_INFO]);
  // The calls of a batch go in either order.
  assert.deepEqual([...sent].sort(), ['/account/info', '/account/info', '/email/find/single', '/mpp/access']);
});

test('closed, a call of either plan tool is an unknown tool, and the Enrow API is never asked for plans or a link', async () => {
  for (const credential of [PLUGIN_TOKEN, API_KEY]) {
    for (const access of [CLOSED, answer(403, { code: 'channel_not_supported', message: 'refused' }), answer(503, {})]) {
      resetPlansAccessCache();
      upstreamAt['/mpp/access'] = access;
      assert.deepEqual(await post(credential, LIST_PLANS), { status: 200, body: toolError(3, 'MCP error -32602: Tool list_plans not found') });
      assert.deepEqual(await post(credential, PAYMENT_LINK), {
        status: 200,
        body: toolError(4, 'MCP error -32602: Tool get_plan_payment_link not found'),
      });
    }
  }
  assert.ok(!sent.includes('/mpp/plans'));
  assert.ok(!sent.includes('/mpp/plans/1000'));
  // The plugin token was asked about, the API key never.
  assert.deepEqual(sent, ['/mpp/access', '/mpp/access', '/mpp/access', '/mpp/access']);
});

test('opened, list_plans and get_plan_payment_link reach the Enrow API', async () => {
  upstreamAt['/mpp/access'] = OPEN;
  upstreamAt['/mpp/plans'] = answer(200, CATALOG);
  upstreamAt['/mpp/plans/1000'] = answer(402, LINK_READY);
  assert.deepEqual(await post(PLUGIN_TOKEN, LIST_PLANS), { status: 200, body: toolResult(3, JSON.stringify(CATALOG, null, 2)) });
  // The 402 of the link is a result in a 200.
  assert.deepEqual(await post(PLUGIN_TOKEN, PAYMENT_LINK), { status: 200, body: toolResult(4, JSON.stringify(LINK_READY, null, 2)) });
  // The answer of the access check is kept: asked once.
  assert.deepEqual(sent, ['/mpp/access', '/mpp/plans', '/mpp/plans/1000']);
});

test('a plugin token that the access check refuses gets the list of 1.2.0, not a 401: the refusal comes with a tool call', async () => {
  upstreamAt['/mpp/access'] = answer(401, { message: REFUSED, reason: 'credential_refused' });
  assert.deepEqual(await post(PLUGIN_TOKEN, TOOLS_LIST), { status: 200, body: { result: REFERENCE, jsonrpc: '2.0', id: 1 } });
});

test('opened, a refused plugin token on get_plan_payment_link gets the HTTP 401, as on the thirteen tools', async () => {
  upstreamAt['/mpp/access'] = OPEN;
  upstreamAt['/mpp/plans/1000'] = answer(401, { message: REFUSED, reason: 'credential_refused' });
  assert.deepEqual(await post(PLUGIN_TOKEN, PAYMENT_LINK), {
    status: 401,
    body: { jsonrpc: '2.0', error: { code: -32001, message: `Error 401: ${REFUSED}` }, id: null },
  });
});

test('closed, a batch of a tools/list and a call of get_plan_payment_link gets the list of 1.2.0 and an unknown tool', async () => {
  upstreamAt['/mpp/access'] = CLOSED;
  upstreamAt['/mpp/plans/1000'] = answer(402, LINK_READY);
  assert.deepEqual(await post(PLUGIN_TOKEN, [TOOLS_LIST, PAYMENT_LINK]), {
    status: 200,
    body: [{ result: REFERENCE, jsonrpc: '2.0', id: 1 }, toolError(4, 'MCP error -32602: Tool get_plan_payment_link not found')],
  });
  assert.deepEqual(sent, ['/mpp/access']);
});

test('two tokens in one process each get their own list, in either order: the answer kept for one never serves the other', async () => {
  accessFor[OPEN_TOKEN] = OPEN;
  accessFor[CLOSED_TOKEN] = CLOSED;
  const FIFTEEN = [...REFERENCE.tools.map((tool: { name: string }) => tool.name), 'list_plans', 'get_plan_payment_link'];
  const listOf = async (token: string) => {
    const { status, body } = await post(token, TOOLS_LIST);
    assert.equal(status, 200);
    return token === OPEN_TOKEN ? names(body) : body.result;
  };
  const expected = (token: string) => (token === OPEN_TOKEN ? FIFTEEN : REFERENCE);
  const orders = [
    [OPEN_TOKEN, CLOSED_TOKEN],
    [CLOSED_TOKEN, OPEN_TOKEN],
  ];
  for (const order of orders) {
    resetPlansAccessCache();
    for (const token of order) assert.deepEqual(await listOf(token), expected(token), token);
  }
  // Both answers kept now: each token still gets its own list, without asking again.
  for (const token of [OPEN_TOKEN, CLOSED_TOKEN, OPEN_TOKEN, CLOSED_TOKEN]) assert.deepEqual(await listOf(token), expected(token), token);
  assert.deepEqual(asked, [OPEN_TOKEN, CLOSED_TOKEN, CLOSED_TOKEN, OPEN_TOKEN]);
});

test('a channel secret that never comes holds a tools/list until the deadline, then gets the list of 1.2.0, and nothing is kept', async () => {
  // A deadline of 50 ms instead of 2 s, so that the test does not wait; the
  // 2 s are proven in plans.test.ts.
  setPlansAccessTimeout(50);
  upstreamAt['/mpp/access'] = OPEN;
  const never: ChannelSecretProvider = () => new Promise(() => {});
  assert.deepEqual(await post(PLUGIN_TOKEN, TOOLS_LIST, never), { status: 200, body: { result: REFERENCE, jsonrpc: '2.0', id: 1 } });
  assert.deepEqual(sent, []);
  // Nothing kept: with the secret back, the API is asked and opens the tools.
  const { body } = await post(PLUGIN_TOKEN, TOOLS_LIST, async () => undefined);
  assert.equal(body.result.tools.length, 15);
  assert.deepEqual(sent, ['/mpp/access']);
});
