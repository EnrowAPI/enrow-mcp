import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { CARD_MIME_TYPE, CARD_RESOURCE_URI } from './card/types.js';
import type { ChannelSecretProvider } from './channel-proof.js';
import { resetPlansAccessCache, setPlansAccessTimeout } from './server.js';

// Test credentials only: an API key, and plugin tokens (the prefix of the
// tokens of the Enrow OAuth server). A fictional person and test ids.
const API_KEY = 'test-credential-0001';
const PLUGIN_TOKEN = 'enrow_mcp_test-credential-0001';
const OPEN_TOKEN = 'enrow_mcp_test-credential-0002';
const CLOSED_TOKEN = 'enrow_mcp_test-credential-0003';
const EMAIL_ID = '3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f';
const PHONE_ID = '7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d';
const INES = 'ines.garnier@netflix.com';
const NUMBER = '+33639981234';
const REFUSED = 'This connection to Enrow is not valid. Please reconnect Enrow and try again.';

// The answer to tools/list of the server of 1.2.0 (see plans.test.ts).
const REFERENCE = JSON.parse(readFileSync(new URL('./fixtures/tools-list-1.2.0.json', import.meta.url), 'utf8'));
const THIRTEEN: string[] = REFERENCE.tools.map((tool: { name: string }) => tool.name);
const CARD_TOOL = 'show_contact_card';
const UI = { csp: { resourceDomains: ['https://logos.enrow.io'] }, permissions: { clipboardWrite: {} }, prefersBorder: true };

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
const RESOURCES_LIST = { jsonrpc: '2.0', id: 2, method: 'resources/list' };
const TEMPLATES_LIST = { jsonrpc: '2.0', id: 3, method: 'resources/templates/list' };
const RESOURCES_READ = { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: CARD_RESOURCE_URI } };
const SHOW_CARD = toolCall(5, CARD_TOOL, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID, company_name: 'Netflix' });
const ACCOUNT_INFO = toolCall(7, 'get_account_info');

// Answers of the Enrow API.
type Answer = { status: number; body: string };
const answer = (status: number, body: unknown): Answer => ({ status, body: JSON.stringify(body) });
const CARD_ONLY = answer(200, { card: true, plans: false });
const CARD_AND_PLANS = answer(200, { card: true, plans: true });
const PLANS_ONLY = answer(200, { card: false, plans: true });
const CLOSED = answer(200, { card: false, plans: false });
// The answer of an Enrow API that does not know the card yet.
const BEFORE_THE_CARD = answer(200, { plans: true });
const EMAIL_FOUND = answer(200, {
  email: INES,
  qualification: 'valid',
  info: { fullname: 'Inès Garnier', firstname: 'Inès', lastname: 'Garnier', company_domain: 'netflix.com' },
  credits_used: 1,
});
const PHONE_FOUND = answer(200, { qualification: 'found', number: NUMBER, country: 'FR', mobile_verified: true });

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
// The paths that went upstream, with their query, and what the server logged.
let sent: string[];
let logged: string[];

beforeEach(() => {
  upstream = answer(200, { credits: 42 });
  upstreamAt = {};
  accessFor = {};
  sent = [];
  logged = [];
  resetPlansAccessCache();
  mock.method(globalThis, 'fetch', async (input: URL | string, init?: RequestInit) => {
    const { pathname, search } = new URL(String(input));
    const credential = new Headers(init?.headers).get('x-api-key');
    sent.push(`${pathname}${search}`);
    const { status, body } = (pathname === '/mpp/access' && credential !== null && accessFor[credential]) || upstreamAt[pathname] || upstream;
    return new Response(body, { status });
  });
  mock.method(console, 'log', (line: string) => {
    logged.push(line);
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

const toolError = (id: number, text: string) => ({ result: { content: [{ type: 'text', text }], isError: true }, jsonrpc: '2.0', id });
const methodNotFound = (id: number) => ({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
const names = (listed: { result: { tools: { name: string }[] } }) => listed.result.tools.map((tool) => tool.name);

// What a connection without the card gets: the server of 1.2.0, whatever it asks.
async function assertNoCard(credential: string, initializeOf1_2_0: unknown) {
  assert.deepEqual(await post(credential, INITIALIZE), initializeOf1_2_0);
  assert.deepEqual(await post(credential, TOOLS_LIST), { status: 200, body: { result: REFERENCE, jsonrpc: '2.0', id: 1 } });
  assert.deepEqual(await post(credential, RESOURCES_LIST), { status: 200, body: methodNotFound(2) });
  assert.deepEqual(await post(credential, TEMPLATES_LIST), { status: 200, body: methodNotFound(3) });
  assert.deepEqual(await post(credential, RESOURCES_READ), { status: 200, body: methodNotFound(4) });
  assert.deepEqual(await post(credential, SHOW_CARD), { status: 200, body: toolError(5, `MCP error -32602: Tool ${CARD_TOOL} not found`) });
}

// The answer of the server of 1.2.0 to an initialize: the one an API key
// gets, which the Enrow API is never asked about.
async function initializeOf1_2_0() {
  const answered = await post(API_KEY, INITIALIZE);
  assert.equal(answered.status, 200);
  assert.deepEqual(answered.body.result.capabilities, { tools: { listChanged: true } });
  assert.deepEqual(answered.body.result.serverInfo, { name: 'enrow', version: '1.2.0' });
  assert.deepEqual(sent, []);
  return answered;
}

test('closed, nothing of the card exists: the initialize, the list and the errors are those of 1.2.0, and no result is read', async () => {
  const reference = await initializeOf1_2_0();
  // Only `true` opens the card: a string or a number that reads as true does not.
  const NOT_TRUE = [answer(200, { card: 'true', plans: false }), answer(200, { card: 1, plans: false }), answer(200, { card: {}, plans: false })];
  for (const access of [CLOSED, PLANS_ONLY, BEFORE_THE_CARD, ...NOT_TRUE, answer(403, { message: 'refused' }), answer(503, {})]) {
    resetPlansAccessCache();
    sent = [];
    upstreamAt['/mpp/access'] = access;
    // The plan tools are another matter: this list is checked without them.
    if (access === PLANS_ONLY || access === BEFORE_THE_CARD) {
      assert.deepEqual(await post(PLUGIN_TOKEN, INITIALIZE), reference);
      assert.deepEqual(names((await post(PLUGIN_TOKEN, TOOLS_LIST)).body), [...THIRTEEN, 'list_plans', 'get_plan_payment_link']);
      assert.deepEqual(await post(PLUGIN_TOKEN, RESOURCES_READ), { status: 200, body: methodNotFound(4) });
      assert.deepEqual(await post(PLUGIN_TOKEN, SHOW_CARD), { status: 200, body: toolError(5, `MCP error -32602: Tool ${CARD_TOOL} not found`) });
    } else {
      await assertNoCard(PLUGIN_TOKEN, reference);
    }
    assert.ok(
      sent.every((path) => path === '/mpp/access'),
      `only the access check goes upstream: ${sent.join(' ')}`,
    );
  }
  assert.deepEqual(logged, []);
});

test('an API key is never asked about, and gets nothing of the card', async () => {
  const reference = await initializeOf1_2_0();
  upstream = CARD_AND_PLANS;
  await assertNoCard(API_KEY, reference);
  assert.deepEqual(sent, []);
});

test('opened, show_contact_card is the last tool, after the thirteen, with the page it shows', async () => {
  upstreamAt['/mpp/access'] = CARD_ONLY;
  const { status, body } = await post(PLUGIN_TOKEN, TOOLS_LIST);
  assert.equal(status, 200);
  assert.deepEqual(names(body), [...THIRTEEN, CARD_TOOL]);
  // The thirteen are those of 1.2.0, to the byte.
  assert.deepEqual(body.result.tools.slice(0, 13), REFERENCE.tools);
  const card = body.result.tools[13];
  assert.deepEqual(card._meta, { ui: { resourceUri: CARD_RESOURCE_URI }, 'ui/resourceUri': CARD_RESOURCE_URI });
  assert.deepEqual(card.annotations, { title: 'Show contact card', readOnlyHint: true, destructiveHint: false, openWorldHint: false });
  assert.deepEqual(Object.keys(card.inputSchema.properties), ['email_search_id', 'phone_search_id', 'verification_id', 'company_name']);
  assert.deepEqual(sent, ['/mpp/access']);
});

test('opened with the plans, the order is the thirteen, the two plan tools, then show_contact_card', async () => {
  upstreamAt['/mpp/access'] = CARD_AND_PLANS;
  const { body } = await post(PLUGIN_TOKEN, [TOOLS_LIST, { ...TOOLS_LIST, id: 2 }]);
  assert.deepEqual(body.map(names), Array(2).fill([...THIRTEEN, 'list_plans', 'get_plan_payment_link', CARD_TOOL]));
  // One question for both, and for the whole batch.
  assert.deepEqual(sent, ['/mpp/access']);
});

test('opened, an initialize asks once and answers with the resources capability, and nothing else changes', async () => {
  const reference = await initializeOf1_2_0();
  upstreamAt['/mpp/access'] = CARD_ONLY;
  const { status, body } = await post(PLUGIN_TOKEN, INITIALIZE);
  assert.equal(status, 200);
  assert.deepEqual(body.result.capabilities, { tools: { listChanged: true }, resources: { listChanged: true } });
  assert.deepEqual({ ...body.result, capabilities: reference.body.result.capabilities }, reference.body.result);
  assert.deepEqual(sent, ['/mpp/access']);
});

test('opened, the page is listed and read, with its type, its CSP and its permission', async () => {
  upstreamAt['/mpp/access'] = CARD_ONLY;
  const listed = await post(PLUGIN_TOKEN, RESOURCES_LIST);
  assert.deepEqual(listed, {
    status: 200,
    body: {
      result: {
        resources: [
          {
            uri: CARD_RESOURCE_URI,
            name: 'Enrow contact card',
            mimeType: CARD_MIME_TYPE,
            description: 'The page that shows the contact card of show_contact_card.',
            _meta: { ui: UI },
          },
        ],
      },
      jsonrpc: '2.0',
      id: 2,
    },
  });
  assert.deepEqual(await post(PLUGIN_TOKEN, TEMPLATES_LIST), { status: 200, body: { result: { resourceTemplates: [] }, jsonrpc: '2.0', id: 3 } });

  const read = await post(PLUGIN_TOKEN, RESOURCES_READ);
  assert.equal(read.status, 200);
  const [content, ...others] = read.body.result.contents;
  assert.deepEqual(others, []);
  assert.deepEqual({ ...content, text: '' }, { uri: CARD_RESOURCE_URI, mimeType: CARD_MIME_TYPE, text: '', _meta: { ui: UI } });
  // The built page (`npm run build:card`, which `npm test` runs first).
  assert.match(content.text, /^<!doctype html>/i);
  assert.ok(content.text.length > 10_000, 'the page is the built one');
  // Asked once, then kept; reading the page asks the Enrow API nothing else.
  assert.deepEqual(sent, ['/mpp/access']);
});

test('opened, show_contact_card reads the results of the connection and answers a card and its text', async () => {
  upstreamAt['/mpp/access'] = CARD_ONLY;
  upstreamAt['/email/find/single'] = EMAIL_FOUND;
  upstreamAt['/phone/single'] = PHONE_FOUND;
  const { status, body } = await post(PLUGIN_TOKEN, SHOW_CARD);
  assert.equal(status, 200);
  assert.deepEqual(body, {
    result: {
      content: [{ type: 'text', text: `Contact card for Inès Garnier (Netflix, netflix.com). Email: ${INES}. Mobile: ${NUMBER} (FR).` }],
      structuredContent: {
        version: 1,
        name: 'Inès Garnier',
        company: { name: 'Netflix', domain: 'netflix.com' },
        logoDomain: 'netflix.com',
        email: { status: 'valid', address: INES },
        emailSource: 'search',
        phone: { status: 'found', number: NUMBER, country: 'FR' },
      },
    },
    jsonrpc: '2.0',
    id: 5,
  });
  // The two readings go in either order, after the access check.
  assert.equal(sent[0], '/mpp/access');
  assert.deepEqual(sent.slice(1).sort(), [`/email/find/single?id=${EMAIL_ID}`, `/phone/single?id=${PHONE_ID}`]);
  // One line of log, with statuses only.
  assert.equal(logged.length, 1);
  const line = JSON.parse(logged[0]);
  assert.deepEqual(
    { ...line, duration_ms: 0 },
    { event: 'contact_card', email: 'valid', phone: 'found', source: 'search', logo: true, waited_ms: 0, duration_ms: 0, outcome: 'card' },
  );
  for (const personal of ['Inès', 'Garnier', 'etflix', '@', '639981234', EMAIL_ID, PHONE_ID, 'test-credential']) {
    assert.ok(!logged[0].includes(personal), `the log holds ${personal}`);
  }
});

test('opened, a plugin token refused while the card reads gets the HTTP 401, as on the thirteen tools', async () => {
  upstreamAt['/mpp/access'] = CARD_ONLY;
  upstreamAt['/email/find/single'] = answer(401, { message: REFUSED, reason: 'credential_refused' });
  upstreamAt['/phone/single'] = PHONE_FOUND;
  assert.deepEqual(await post(PLUGIN_TOKEN, SHOW_CARD), {
    status: 401,
    body: { jsonrpc: '2.0', error: { code: -32001, message: `Error 401: ${REFUSED}` }, id: null },
  });
});

test('opened, results that cannot be read are a tool error in a 200', async () => {
  upstreamAt['/mpp/access'] = CARD_ONLY;
  upstreamAt['/email/find/single'] = answer(500, { message: 'Could not retrieve single search results' });
  upstreamAt['/phone/single'] = answer(500, { message: 'Could not retrieve single search results' });
  assert.deepEqual(await post(PLUGIN_TOKEN, SHOW_CARD), {
    status: 200,
    body: toolError(5, 'Error: the result could not be read.\nError 500: Could not retrieve single search results'),
  });
});

test('an initialize, the list, the page and a card in a row ask the Enrow API once: the answer is kept', async () => {
  upstreamAt['/mpp/access'] = CARD_ONLY;
  upstreamAt['/email/find/single'] = EMAIL_FOUND;
  upstreamAt['/phone/single'] = PHONE_FOUND;
  // The transport takes an initialize alone, never in a batch.
  for (const body of [INITIALIZE, TOOLS_LIST, RESOURCES_LIST, RESOURCES_READ, SHOW_CARD, [TOOLS_LIST, RESOURCES_READ]]) {
    assert.equal((await post(PLUGIN_TOKEN, body)).status, 200);
  }
  assert.equal(sent.filter((path) => path === '/mpp/access').length, 1);
});

test('an answer that opened the card is kept 5 minutes and no longer: after that, an Enrow API that fails closes it', async () => {
  let clock = Date.now();
  mock.method(Date, 'now', () => clock);
  upstreamAt['/mpp/access'] = CARD_ONLY;
  assert.deepEqual(names((await post(PLUGIN_TOKEN, TOOLS_LIST)).body), [...THIRTEEN, CARD_TOOL]);
  // From now on the API fails: the answer kept still serves, for 5 minutes.
  upstreamAt['/mpp/access'] = answer(503, {});
  clock += 5 * 60 * 1000 - 1;
  assert.deepEqual(names((await post(PLUGIN_TOKEN, TOOLS_LIST)).body), [...THIRTEEN, CARD_TOOL]);
  assert.equal((await post(PLUGIN_TOKEN, RESOURCES_READ)).body.result.contents.length, 1);
  assert.deepEqual(sent, ['/mpp/access']);
  clock += 1;
  assert.deepEqual((await post(PLUGIN_TOKEN, TOOLS_LIST)).body.result, REFERENCE);
  assert.deepEqual(await post(PLUGIN_TOKEN, RESOURCES_READ), { status: 200, body: methodNotFound(4) });
  assert.deepEqual(await post(PLUGIN_TOKEN, SHOW_CARD), { status: 200, body: toolError(5, `MCP error -32602: Tool ${CARD_TOOL} not found`) });
  // Asked again each time, and nothing of a failure is kept.
  assert.deepEqual(sent, ['/mpp/access', '/mpp/access', '/mpp/access', '/mpp/access']);
});

test('a call of one of the thirteen tools asks nothing, opened or not', async () => {
  upstreamAt['/mpp/access'] = CARD_AND_PLANS;
  assert.equal((await post(PLUGIN_TOKEN, ACCOUNT_INFO)).status, 200);
  assert.equal((await post(PLUGIN_TOKEN, { jsonrpc: '2.0', id: 9, method: 'ping' })).status, 200);
  assert.deepEqual(sent, ['/account/info']);
});

test('two tokens in one process each get their own answer: the card kept for one never serves the other', async () => {
  accessFor[OPEN_TOKEN] = CARD_ONLY;
  accessFor[CLOSED_TOKEN] = CLOSED;
  const reference = await initializeOf1_2_0();
  for (const order of [
    [OPEN_TOKEN, CLOSED_TOKEN],
    [CLOSED_TOKEN, OPEN_TOKEN],
    // Both answers kept by now.
    [OPEN_TOKEN, CLOSED_TOKEN],
  ]) {
    for (const token of order) {
      const listed = await post(token, TOOLS_LIST);
      const initialized = await post(token, INITIALIZE);
      if (token === OPEN_TOKEN) {
        assert.deepEqual(names(listed.body), [...THIRTEEN, CARD_TOOL]);
        assert.deepEqual(initialized.body.result.capabilities.resources, { listChanged: true });
      } else {
        assert.deepEqual(listed.body.result, REFERENCE);
        assert.deepEqual(initialized, reference);
      }
    }
  }
  assert.equal(sent.filter((path) => path === '/mpp/access').length, 2);
});

test('an access check that does not answer in time closes the card for that request, and nothing is kept', async () => {
  // A deadline of 50 ms instead of 2 s, so that the test does not wait.
  setPlansAccessTimeout(50);
  const reference = await initializeOf1_2_0();
  upstreamAt['/mpp/access'] = CARD_ONLY;
  const never: ChannelSecretProvider = () => new Promise(() => {});
  assert.deepEqual(await post(PLUGIN_TOKEN, INITIALIZE, never), reference);
  assert.deepEqual(await post(PLUGIN_TOKEN, RESOURCES_READ, never), { status: 200, body: methodNotFound(4) });
  assert.deepEqual(sent, []);
  // Nothing kept: with the secret back, the API is asked and opens the card.
  const { body } = await post(PLUGIN_TOKEN, TOOLS_LIST, async () => undefined);
  assert.deepEqual(names(body), [...THIRTEEN, CARD_TOOL]);
  assert.deepEqual(sent, ['/mpp/access']);
});

test('the limits of the body come first: an oversized batch or body with an initialize asks nothing', async () => {
  upstreamAt['/mpp/access'] = CARD_ONLY;
  const batch = await post(PLUGIN_TOKEN, [INITIALIZE, ...Array(100).fill(RESOURCES_READ)]);
  assert.equal(batch.status, 400);
  assert.equal(batch.body.error.message, 'Invalid Request: Batch must not exceed 100 messages');
  const elements = await post(PLUGIN_TOKEN, [INITIALIZE, toolCall(6, CARD_TOOL, { ids: Array(50_001).fill(0) })]);
  assert.equal(elements.status, 413);
  assert.deepEqual(sent, []);
});

test('the hosted server never reads ENROW_MCP_CARD: only the stdio entry point opens the card by itself', () => {
  const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  for (const file of ['./lambda.ts', './http.ts', './http-handler.ts', './server.ts', './card/tool.ts', './card/page.ts', './card/contact.ts']) {
    assert.ok(!source(file).includes('ENROW_MCP_CARD'), file);
  }
  assert.match(source('./index.ts'), /process\.env\.ENROW_MCP_CARD === '1'/);
});
