import assert from 'node:assert/strict';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, mock, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, JSONRPCMessage, RequestId } from '@modelcontextprotocol/sdk/types.js';
import { readCardPage, resetCardPage } from './card/page.js';
import { registerContactCard, type CardDeps, type CardSent } from './card/tool.js';
import { CARD_MIME_TYPE, CARD_RESOURCE_URI } from './card/types.js';

// Fictional people, test ids and a test credential only.
const EMAIL_ID = '3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f';
const PHONE_ID = '7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d';
const VERIFICATION_ID = 'c1d2e3f4-a5b6-4c7d-8e9f-a0b1c2d3e4f5';
const PLUGIN_TOKEN = 'enrow_mcp_test-credential-0001';
const INES = 'ines.garnier@netflix.com';
const NUMBER = '+33639981234';
const PAGE = '<!doctype html><title>Test page</title>';

const DESCRIPTION =
  "Show the user a contact card for one person: the result of an email search, of a phone search or of an email verification already run with find_email, find_phone or verify_email, or several of them for the same person. Call it once per person, after the matching get_* tool has returned a final result, with the ids of that person's searches. Read-only: it starts no search and uses no credits. A client that cannot display the card gets the same details as text.";
const UI = { csp: { resourceDomains: ['https://logos.enrow.io'] }, permissions: { clipboardWrite: {} }, prefersBorder: true };
const AGAIN = 'Call show_contact_card again with the same ids in a few seconds.';
const MIXED: Record<string, string> = {
  names: "Error: these ids are not results for the same person. Call show_contact_card once per person, with only the ids of that person's searches.",
  addresses:
    'Error: this verification is about another address than the one this email search found. Call show_contact_card once with the search ids of the person, and once with the verification id alone.',
  domains:
    'Error: this verification is about an address of another domain than this email search. Call show_contact_card once with the search ids of the person, and once with the verification id alone.',
};

// One answer of the Enrow API, as `sendSigned` of server.ts gives it.
function answer(status: number, body?: unknown): CardSent {
  const raw = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  let data: unknown;
  try {
    data = raw ? JSON.parse(raw) : undefined;
  } catch {
    data = undefined;
  }
  return { res: new Response(raw || null, { status }), raw, data, credential: PLUGIN_TOKEN };
}
const EMAIL_FOUND = answer(200, {
  email: INES,
  qualification: 'valid',
  info: { fullname: 'Inès Garnier', firstname: 'Inès', lastname: 'Garnier', company_domain: 'netflix.com' },
  credits_used: 1,
});
const PHONE_FOUND = answer(200, {
  qualification: 'found',
  number: NUMBER,
  country: 'FR',
  mobile_verified: true,
  params: { firstname: 'Inès', lastname: 'Garnier', company_domain: 'netflix.com' },
});
const VERIFIED_INVALID = answer(200, { email: INES, qualification: 'invalid' });
const EMAIL_NOT_FOUND = answer(200, {
  qualification: 'invalid',
  info: { fullname: 'Inès Garnier', firstname: 'Inès', lastname: 'Garnier', company_domain: 'netflix.com' },
  credits_used: 1,
});
// The results of another person.
const MAYA_PHONE = answer(200, {
  qualification: 'found',
  number: NUMBER,
  country: 'FR',
  params: { firstname: 'Maya', lastname: 'Lindgren', company_domain: 'nvidia.com' },
});
const MAYA_VERIFIED = answer(200, { email: 'maya.lindgren@nvidia.com', qualification: 'valid' });
const ONGOING = answer(202, { qualification: 'ongoing' });
const UNKNOWN_ID = answer(500, { message: 'Could not retrieve single search results' });
const REFUSED = answer(401, { message: 'refused', reason: 'credential_refused' });
const REFUSED_RESULT: CallToolResult = { content: [{ type: 'text', text: 'Error 401: refused' }], isError: true };

// The personal strings of the fixtures: none may reach the log.
const PERSONAL = ['Inès', 'Garnier', 'Netflix', 'netflix', '@', NUMBER, '639981234', EMAIL_ID, PHONE_ID, VERIFICATION_ID, PLUGIN_TOKEN, 'test-credential'];

type Line = 'email' | 'phone' | 'verification';
const lineOf = (url: string): Line =>
  url.startsWith('/email/find/single?') ? 'email' : url.startsWith('/phone/single?') ? 'phone' : url.startsWith('/email/verify/single?') ? 'verification' : assert.fail(url);

// What the Enrow API answers to each line, one answer per reading (the last
// one repeats): an Error is thrown by `read`. Time only moves when the tool
// sleeps, so no real timer runs and every duration is exact.
function setup(script: Partial<Record<Line, (CardSent | Error)[]>>, more: Partial<CardDeps> = {}) {
  let clock = 0;
  const reads: { url: string; at: number; signal: unknown }[] = [];
  const slept: number[] = [];
  const logs: string[] = [];
  const queues: Partial<Record<Line, (CardSent | Error)[]>> = {};
  for (const [line, answers] of Object.entries(script)) queues[line as Line] = [...answers];
  const refused = mock.fn((_extra: { requestId: RequestId }, _sent: CardSent): CallToolResult => REFUSED_RESULT);
  const deps: CardDeps = {
    read: async (url, signal) => {
      reads.push({ url, at: clock, signal });
      const queue = queues[lineOf(url)] ?? assert.fail(`unexpected reading of ${url}`);
      const next = queue.length > 1 ? queue.shift()! : queue[0];
      if (next instanceof Error) throw next;
      return next;
    },
    refused,
    readPage: async () => PAGE,
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
    now: () => clock,
    log: (line) => logs.push(line),
    ...more,
  };
  const server = new McpServer({ name: 'enrow', version: '1.2.0' });
  registerContactCard(server, deps);
  return { server, reads, slept, logs, refused, clock: () => clock };
}

async function connect(server: McpServer) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

async function call(script: Partial<Record<Line, (CardSent | Error)[]>>, args: Record<string, unknown>, more: Partial<CardDeps> = {}) {
  const harness = setup(script, more);
  const client = await connect(harness.server);
  const result = await client.callTool({ name: 'show_contact_card', arguments: args });
  return { ...harness, result };
}

// The result of one JSON-RPC request, as it is sent: the message is taken
// from the client end of an in-memory transport, then serialized.
async function raw(server: McpServer, method: string, params?: Record<string, unknown>): Promise<any> {
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  const answered = new Promise<JSONRPCMessage>((resolve) => {
    client.onmessage = (message) => {
      if ('id' in message && message.id === 1) resolve(message);
    };
  });
  await client.start();
  await client.send({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) });
  const message = (await answered) as { result?: unknown; error?: unknown };
  await server.close();
  return JSON.parse(JSON.stringify(message.result ?? { error: message.error }));
}

const logOf = (logs: string[]) => {
  assert.equal(logs.length, 1, logs.join('\n'));
  return JSON.parse(logs[0]);
};

// ── The tool and the resource, as they are listed ──

test('tools/list: the tool, its schema, its annotations and both keys of its _meta', async () => {
  const { server } = setup({});
  assert.deepEqual(await raw(server, 'tools/list'), {
    tools: [
      {
        name: 'show_contact_card',
        description: DESCRIPTION,
        inputSchema: {
          type: 'object',
          properties: {
            email_search_id: {
              type: 'string',
              format: 'uuid',
              description: 'Search ID returned from find_email, once get_email_result has returned its final result',
            },
            phone_search_id: {
              type: 'string',
              format: 'uuid',
              description: 'Search ID returned from find_phone, once get_phone_result has returned its final result',
            },
            verification_id: {
              type: 'string',
              format: 'uuid',
              description: 'Verification ID returned from verify_email, once get_verification_result has returned its final result',
            },
            company_name: {
              type: 'string',
              minLength: 1,
              maxLength: 100,
              description: 'Name of the company of the person, shown on the card only (e.g. "Netflix"), when the user or a result gave it',
            },
          },
          additionalProperties: false,
          $schema: 'http://json-schema.org/draft-07/schema#',
        },
        annotations: { title: 'Show contact card', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        execution: { taskSupport: 'forbidden' },
        _meta: { ui: { resourceUri: 'ui://enrow/contact-card-v1.html' }, 'ui/resourceUri': 'ui://enrow/contact-card-v1.html' },
      },
    ],
  });
});

test('the resources capability is announced, and resources/list gives the page with its type and its _meta.ui', async () => {
  const harness = setup({});
  const client = await connect(harness.server);
  assert.deepEqual(client.getServerCapabilities()?.resources, { listChanged: true });
  const { server } = setup({});
  assert.deepEqual(await raw(server, 'resources/list'), {
    resources: [
      {
        uri: 'ui://enrow/contact-card-v1.html',
        name: 'Enrow contact card',
        mimeType: 'text/html;profile=mcp-app',
        description: 'The page that shows the contact card of show_contact_card.',
        _meta: { ui: UI },
      },
    ],
  });
});

test('resources/read gives the page, its type, the CSP of the logos, the clipboard and the border, and nothing else', async () => {
  const { server } = setup({});
  assert.deepEqual(await raw(server, 'resources/read', { uri: CARD_RESOURCE_URI }), {
    contents: [{ uri: 'ui://enrow/contact-card-v1.html', mimeType: 'text/html;profile=mcp-app', text: PAGE, _meta: { ui: UI } }],
  });
  assert.equal(CARD_MIME_TYPE, 'text/html;profile=mcp-app');
});

test('resources/read is an error when the page cannot be read', async () => {
  const harness = setup({}, { readPage: async () => Promise.reject(new Error('The contact card page is not built.')) });
  const client = await connect(harness.server);
  await assert.rejects(client.readResource({ uri: CARD_RESOURCE_URI }), /The contact card page is not built/);
});

// ── Calls ──

test('an email search and a phone search make one card, read in parallel at the exact paths', async () => {
  const { result, reads, slept, refused } = await call({ email: [EMAIL_FOUND], phone: [PHONE_FOUND] }, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID });
  const card = {
    version: 1,
    name: 'Inès Garnier',
    company: { domain: 'netflix.com' },
    logoDomain: 'netflix.com',
    email: { status: 'valid', address: INES },
    emailSource: 'search',
    phone: { status: 'found', number: NUMBER, country: 'FR' },
  };
  assert.deepEqual(result, {
    content: [{ type: 'text', text: 'Contact card for Inès Garnier (netflix.com). Email: ines.garnier@netflix.com. Mobile: +33639981234 (FR).' }],
    structuredContent: card,
  });
  assert.deepEqual(
    reads.map(({ url, at }) => [url, at]),
    [
      [`/email/find/single?id=${EMAIL_ID}`, 0],
      [`/phone/single?id=${PHONE_ID}`, 0],
    ],
  );
  for (const { signal } of reads) assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(slept, []);
  assert.equal(refused.mock.callCount(), 0);
});

test('an email search alone, a phone search alone, a verification alone', async () => {
  const email = await call({ email: [EMAIL_FOUND] }, { email_search_id: EMAIL_ID });
  assert.deepEqual(email.result, {
    content: [{ type: 'text', text: 'Contact card for Inès Garnier (netflix.com). Email: ines.garnier@netflix.com.' }],
    structuredContent: {
      version: 1,
      name: 'Inès Garnier',
      company: { domain: 'netflix.com' },
      logoDomain: 'netflix.com',
      email: { status: 'valid', address: INES },
      emailSource: 'search',
    },
  });
  assert.deepEqual(email.reads.map(({ url }) => url), [`/email/find/single?id=${EMAIL_ID}`]);

  const phone = await call({ phone: [PHONE_FOUND] }, { phone_search_id: PHONE_ID });
  assert.deepEqual(phone.result, {
    content: [{ type: 'text', text: 'Contact card for Inès Garnier (netflix.com). Mobile: +33639981234 (FR).' }],
    structuredContent: {
      version: 1,
      name: 'Inès Garnier',
      company: { domain: 'netflix.com' },
      logoDomain: 'netflix.com',
      phone: { status: 'found', number: NUMBER, country: 'FR' },
    },
  });
  assert.deepEqual(phone.reads.map(({ url }) => url), [`/phone/single?id=${PHONE_ID}`]);

  const verification = await call({ verification: [VERIFIED_INVALID] }, { verification_id: VERIFICATION_ID });
  assert.deepEqual(verification.result, {
    content: [{ type: 'text', text: 'Email verification for netflix.com. Email: ines.garnier@netflix.com (invalid).' }],
    structuredContent: {
      version: 1,
      company: { domain: 'netflix.com' },
      logoDomain: 'netflix.com',
      email: { status: 'invalid', address: INES },
      emailSource: 'verification',
    },
  });
  assert.deepEqual(verification.reads.map(({ url }) => url), [`/email/verify/single?id=${VERIFICATION_ID}`]);
});

test('the three ids together: three readings, the verdict of the verification on the address found', async () => {
  const { result, reads } = await call(
    { email: [EMAIL_FOUND], phone: [PHONE_FOUND], verification: [VERIFIED_INVALID] },
    { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID, verification_id: VERIFICATION_ID, company_name: 'Netflix' },
  );
  assert.equal(
    (result.content as { text: string }[])[0].text,
    'Contact card for Inès Garnier (Netflix, netflix.com). Email: ines.garnier@netflix.com (invalid). Mobile: +33639981234 (FR).',
  );
  assert.deepEqual(
    reads.map(({ url }) => url),
    [`/email/find/single?id=${EMAIL_ID}`, `/phone/single?id=${PHONE_ID}`, `/email/verify/single?id=${VERIFICATION_ID}`],
  );
});

test('company_name is shown on the card', async () => {
  const { result } = await call({ email: [EMAIL_FOUND] }, { email_search_id: EMAIL_ID, company_name: 'Netflix' });
  assert.deepEqual((result.structuredContent as { company?: unknown }).company, { name: 'Netflix', domain: 'netflix.com' });
  assert.equal((result.content as { text: string }[])[0].text, 'Contact card for Inès Garnier (Netflix, netflix.com). Email: ines.garnier@netflix.com.');
});

test('without any id, the call is a tool error and nothing is read nor logged', async () => {
  for (const args of [{}, { company_name: 'Netflix' }]) {
    const { result, reads, logs } = await call({}, args);
    assert.deepEqual(result, {
      content: [{ type: 'text', text: 'Error: provide at least one of email_search_id, phone_search_id or verification_id.' }],
      isError: true,
    });
    assert.deepEqual(reads, []);
    assert.deepEqual(logs, []);
  }
});

test('an id that is not a UUID, or a company name out of bounds, is refused by the schema before any reading', async () => {
  const cases = [
    { email_search_id: 'not-a-uuid' },
    { phone_search_id: `${PHONE_ID}/../account/info` },
    { verification_id: '' },
    { email_search_id: EMAIL_ID, company_name: '' },
    { email_search_id: EMAIL_ID, company_name: 'N'.repeat(101) },
  ];
  for (const args of cases) {
    const { result, reads, logs } = await call({ email: [EMAIL_FOUND], phone: [PHONE_FOUND], verification: [VERIFIED_INVALID] }, args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match((result.content as { text: string }[])[0].text, /Input validation error/);
    assert.deepEqual(reads, []);
    assert.deepEqual(logs, []);
  }
});

test('an unknown id (500) on one line leaves that line unavailable, and the card shows the other', async () => {
  const { result } = await call({ email: [UNKNOWN_ID], phone: [PHONE_FOUND] }, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID });
  assert.deepEqual(result, {
    content: [{ type: 'text', text: 'Contact card for Inès Garnier (netflix.com). Email: could not be read. Mobile: +33639981234 (FR).' }],
    structuredContent: {
      version: 1,
      name: 'Inès Garnier',
      company: { domain: 'netflix.com' },
      logoDomain: 'netflix.com',
      email: { status: 'unavailable' },
      emailSource: 'search',
      phone: { status: 'found', number: NUMBER, country: 'FR' },
    },
  });
});

test('every other answer than a 200 with a JSON object or a 202 leaves its line unavailable', async () => {
  const unreadable = [
    answer(400, { message: 'Bad request' }),
    answer(401, { message: 'refused', reason: 'channel_refused' }),
    answer(401, { message: 'Unauthorized' }),
    answer(403, { message: 'Forbidden' }),
    answer(404, 'Not Found'),
    answer(429, { message: 'Too many requests' }),
    answer(503, 'Service Unavailable'),
    answer(200, 'not json'),
    answer(200),
    answer(200, [{ email: INES, qualification: 'valid' }]),
    answer(200, 'null'),
    answer(201, { email: INES, qualification: 'valid' }),
  ];
  for (const sent of unreadable) {
    const { result, refused } = await call({ email: [sent], phone: [PHONE_FOUND] }, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID });
    assert.deepEqual((result.structuredContent as { email?: unknown }).email, { status: 'unavailable' }, 'res' in sent ? `${sent.res.status} ${sent.raw}` : '');
    assert.equal(refused.mock.callCount(), 0);
  }
});

test('when every line fails, the call is a tool error with the detail of the first, without structuredContent', async () => {
  const cases: [Partial<Record<Line, (CardSent | Error)[]>>, Record<string, string>, string][] = [
    [{ email: [UNKNOWN_ID], phone: [UNKNOWN_ID] }, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID }, 'Error 500: Could not retrieve single search results'],
    [{ phone: [answer(503, 'Service Unavailable')], verification: [UNKNOWN_ID] }, { phone_search_id: PHONE_ID, verification_id: VERIFICATION_ID }, 'Error 503: Service Unavailable'],
    [{ email: [answer(401, { message: 'refused', reason: 'channel_refused' })] }, { email_search_id: EMAIL_ID }, 'Error 401: refused'],
    [{ verification: [{ failure: 'fetch failed' }] }, { verification_id: VERIFICATION_ID }, 'Network error calling Enrow API: fetch failed'],
    [{ email: [new Error('socket hang up')] }, { email_search_id: EMAIL_ID }, 'Network error calling Enrow API: socket hang up'],
  ];
  for (const [script, args, detail] of cases) {
    const { result, logs } = await call(script, args);
    assert.deepEqual(result, { content: [{ type: 'text', text: `Error: the result could not be read.\n${detail}` }], isError: true });
    assert.equal(logOf(logs).outcome, 'error');
  }
});

test('a network error on one line leaves it unavailable', async () => {
  const { result } = await call({ email: [EMAIL_FOUND], phone: [{ failure: 'fetch failed' }] }, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID });
  assert.deepEqual((result.structuredContent as { phone?: unknown }).phone, { status: 'unavailable' });
  assert.equal((result.content as { text: string }[])[0].text, 'Contact card for Inès Garnier (netflix.com). Email: ines.garnier@netflix.com. Mobile: could not be read.');
});

test('a credential that the Enrow API refuses itself: only the refusal answers, nothing else', async () => {
  const { result, refused, logs } = await call({ email: [EMAIL_FOUND], phone: [REFUSED] }, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID });
  assert.deepEqual(result, REFUSED_RESULT);
  assert.equal(refused.mock.callCount(), 1);
  const [extra, sent] = refused.mock.calls[0].arguments;
  // The client sent its initialize request as id 0, then this call as id 1.
  assert.equal(extra.requestId, 1);
  assert.equal(sent, REFUSED);
  assert.equal(logOf(logs).outcome, 'refused');
});

test('ids that are results for two people: a tool error without structuredContent, and the log says only how they differ', async () => {
  const cases: [Partial<Record<Line, (CardSent | Error)[]>>, Record<string, string>, string][] = [
    [{ email: [EMAIL_FOUND], phone: [MAYA_PHONE] }, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID }, 'names'],
    [{ email: [EMAIL_FOUND], verification: [MAYA_VERIFIED] }, { email_search_id: EMAIL_ID, verification_id: VERIFICATION_ID }, 'addresses'],
    [{ email: [EMAIL_NOT_FOUND], verification: [MAYA_VERIFIED] }, { email_search_id: EMAIL_ID, verification_id: VERIFICATION_ID }, 'domains'],
  ];
  for (const [script, args, mixed] of cases) {
    const { result, logs, refused } = await call(script, { ...args, company_name: 'Netflix' });
    assert.deepEqual(result, { content: [{ type: 'text', text: MIXED[mixed] }], isError: true }, mixed);
    assert.equal(refused.mock.callCount(), 0);
    const log = logOf(logs);
    assert.deepEqual(Object.keys(log), ['event', 'email', 'phone', 'source', 'logo', 'waited_ms', 'duration_ms', 'outcome', 'mixed']);
    assert.equal(log.outcome, 'mixed');
    assert.equal(log.mixed, mixed);
    for (const value of [...PERSONAL, 'Maya', 'Lindgren', 'nvidia']) assert.equal(logs[0].includes(value), false, `${value} in ${logs[0]}`);
  }
});

test('a refused credential answers before results of two people', async () => {
  const { result, logs } = await call(
    { email: [EMAIL_FOUND], phone: [MAYA_PHONE], verification: [REFUSED] },
    { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID, verification_id: VERIFICATION_ID },
  );
  assert.deepEqual(result, REFUSED_RESULT);
  assert.equal(logOf(logs).outcome, 'refused');
});

// ── The wait ──

test('a search still running is read again every 2 seconds, alone, until it ends', async () => {
  const { result, reads, slept, logs } = await call(
    { email: [ONGOING, ONGOING, EMAIL_FOUND], phone: [PHONE_FOUND] },
    { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID },
  );
  assert.equal((result.content as { text: string }[])[0].text, 'Contact card for Inès Garnier (netflix.com). Email: ines.garnier@netflix.com. Mobile: +33639981234 (FR).');
  assert.deepEqual(
    reads.map(({ url, at }) => [url, at]),
    [
      [`/email/find/single?id=${EMAIL_ID}`, 0],
      [`/phone/single?id=${PHONE_ID}`, 0],
      [`/email/find/single?id=${EMAIL_ID}`, 2000],
      [`/email/find/single?id=${EMAIL_ID}`, 4000],
    ],
  );
  assert.deepEqual(slept, [2000, 2000]);
  const log = logOf(logs);
  assert.equal(log.waited_ms, 4000);
  assert.equal(log.duration_ms, 4000);
});

test('two lines still running are both read again, and each stops once it ends', async () => {
  const { result, reads } = await call(
    { email: [ONGOING, EMAIL_FOUND], phone: [ONGOING, ONGOING, PHONE_FOUND] },
    { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID },
  );
  assert.equal((result.structuredContent as { phone?: { status: string } }).phone?.status, 'found');
  assert.deepEqual(
    reads.map(({ url, at }) => [lineOf(url), at]),
    [
      ['email', 0],
      ['phone', 0],
      ['email', 2000],
      ['phone', 2000],
      ['phone', 4000],
    ],
  );
});

test('a search still running after 15 seconds: the line says so and the text says to call the tool again', async () => {
  const { result, reads, slept, clock, logs } = await call({ email: [ONGOING], phone: [PHONE_FOUND] }, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID });
  assert.deepEqual(result, {
    content: [{ type: 'text', text: `Contact card for Inès Garnier (netflix.com). Email: still processing. Mobile: +33639981234 (FR). ${AGAIN}` }],
    structuredContent: {
      version: 1,
      name: 'Inès Garnier',
      company: { domain: 'netflix.com' },
      logoDomain: 'netflix.com',
      email: { status: 'ongoing' },
      emailSource: 'search',
      phone: { status: 'found', number: NUMBER, country: 'FR' },
    },
  });
  // Readings at 0, 2, 4, 6, 8, 10, 12 and 14 seconds: one more at 16 would
  // pass the 15 seconds.
  assert.deepEqual(
    reads.filter(({ url }) => lineOf(url) === 'email').map(({ at }) => at),
    [0, 2000, 4000, 6000, 8000, 10000, 12000, 14000],
  );
  assert.equal(reads.length, 9);
  assert.deepEqual(slept, Array(7).fill(2000));
  assert.equal(clock(), 14000);
  assert.deepEqual(logOf(logs), {
    event: 'contact_card',
    email: 'ongoing',
    phone: 'found',
    source: 'search',
    logo: true,
    waited_ms: 14000,
    duration_ms: 14000,
    outcome: 'card',
  });
});

test('the wait follows the given bounds', async () => {
  const { reads, slept } = await call({ verification: [ONGOING] }, { verification_id: VERIFICATION_ID }, { wait: { totalMs: 1000, everyMs: 300 } });
  // 900 + 300 would pass the 1,000 ms: no reading after 900.
  assert.deepEqual(reads.map(({ at }) => at), [0, 300, 600, 900]);
  assert.deepEqual(slept, [300, 300, 300]);
});

test('a credential refused during the wait ends the call with the refusal', async () => {
  const { result, reads, refused, logs } = await call(
    { email: [ONGOING, REFUSED], phone: [PHONE_FOUND] },
    { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID },
  );
  assert.deepEqual(result, REFUSED_RESULT);
  assert.equal(refused.mock.callCount(), 1);
  assert.equal(refused.mock.calls[0].arguments[1], REFUSED);
  assert.equal(reads.length, 3);
  const log = logOf(logs);
  assert.equal(log.outcome, 'refused');
  assert.equal(log.waited_ms, 2000);
});

test('the id is encoded in the path it is read at', async () => {
  // The schema only lets a UUID through: the handler is called here as the
  // SDK would call it, with an id that needs encoding.
  const server = new McpServer({ name: 'enrow', version: '1.2.0' });
  let handler: ((args: Record<string, unknown>, extra: unknown) => Promise<CallToolResult>) | undefined;
  mock.method(server, 'registerTool', (_name: string, _config: unknown, cb: typeof handler) => {
    handler = cb;
  });
  mock.method(server, 'registerResource', () => {});
  const urls: string[] = [];
  registerContactCard(server, {
    read: async (url) => {
      urls.push(url);
      return answer(202, { qualification: 'ongoing' });
    },
    refused: () => REFUSED_RESULT,
    sleep: async () => {},
    now: () => 0,
    wait: { totalMs: 0, everyMs: 1 },
    log: () => {},
  });
  await handler!({ email_search_id: 'a b/c?d&e#f', phone_search_id: 'é', verification_id: '%' }, { requestId: 1, signal: new AbortController().signal });
  assert.deepEqual(urls, ['/email/find/single?id=a%20b%2Fc%3Fd%26e%23f', '/phone/single?id=%C3%A9', '/email/verify/single?id=%25']);
});

// ── Bounded readings ──

// A `read` whose `silent` lines never answer, whatever their signal, and
// whose other lines answer at once. It keeps the signal each line was given.
function readWith(silent: Line[]) {
  const answers: Record<Line, CardSent> = { email: EMAIL_FOUND, phone: PHONE_FOUND, verification: VERIFIED_INVALID };
  const signals: Partial<Record<Line, AbortSignal>> = {};
  const read = (url: string, signal?: AbortSignal): Promise<CardSent> => {
    const line = lineOf(url);
    signals[line] = signal;
    if (silent.includes(line)) return new Promise<CardSent>(() => {});
    return Promise.resolve(answers[line]);
  };
  return { read, signals };
}

test('a reading that never answers is unavailable after readMs, its signal is aborted, and the card shows the other line', async () => {
  const { read, signals } = readWith(['email']);
  const { result, logs } = await call({}, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID }, { read, wait: { totalMs: 15_000, everyMs: 2_000, readMs: 30 } });
  assert.deepEqual(result, {
    content: [{ type: 'text', text: 'Contact card for Inès Garnier (netflix.com). Email: could not be read. Mobile: +33639981234 (FR).' }],
    structuredContent: {
      version: 1,
      name: 'Inès Garnier',
      company: { domain: 'netflix.com' },
      logoDomain: 'netflix.com',
      email: { status: 'unavailable' },
      emailSource: 'search',
      phone: { status: 'found', number: NUMBER, country: 'FR' },
    },
  });
  assert.equal(signals.email?.aborted, true);
  assert.match(String(signals.email?.reason), /timed out/);
  // The line that answered in time keeps its signal as it was.
  assert.equal(signals.phone?.aborted, false);
  assert.equal(logOf(logs).outcome, 'card');
});

test('a reading that gives up on its aborted signal ends at the deadline too', async () => {
  const read = (_url: string, signal?: AbortSignal) =>
    new Promise<CardSent>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  const { result } = await call({}, { email_search_id: EMAIL_ID }, { read, wait: { totalMs: 15_000, everyMs: 2_000, readMs: 30 } });
  assert.equal(result.isError, true);
  assert.match((result.content as { text: string }[])[0].text, /^Error: the result could not be read\.\n/);
});

test('when no reading answers, the call is the error "could not be read"', async () => {
  const { read, signals } = readWith(['email', 'phone', 'verification']);
  const { result, logs } = await call(
    {},
    { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID, verification_id: VERIFICATION_ID },
    { read, wait: { totalMs: 15_000, everyMs: 2_000, readMs: 30 } },
  );
  assert.deepEqual(result, { content: [{ type: 'text', text: 'Error: the result could not be read.\nNetwork error calling Enrow API: timed out' }], isError: true });
  for (const line of ['email', 'phone', 'verification'] as const) assert.equal(signals[line]?.aborted, true, line);
  assert.equal(logOf(logs).outcome, 'error');
});

test('the signal given to deps.read is aborted when the client cancels the call', async () => {
  let given: AbortSignal | undefined;
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  // A reading that answers only once its signal is aborted. The cancellation
  // reaches it at once; were it lost, the deadline would abort the signal 5
  // seconds later, with the reason the last assertion refuses.
  const read = (_url: string, signal?: AbortSignal) =>
    new Promise<CardSent>((resolve) => {
      given = signal;
      signal?.addEventListener('abort', () => resolve({ failure: 'aborted' }), { once: true });
      started();
    });
  const harness = setup({}, { read, wait: { totalMs: 15_000, everyMs: 2_000, readMs: 5_000 } });
  const client = await connect(harness.server);
  const controller = new AbortController();
  const pending = client.callTool({ name: 'show_contact_card', arguments: { email_search_id: EMAIL_ID } }, undefined, { signal: controller.signal });
  await reading;
  assert.equal(given?.aborted, false);
  controller.abort(new Error('cancelled by the user'));
  await assert.rejects(pending);
  await new Promise<void>((resolve) => (given!.aborted ? resolve() : given!.addEventListener('abort', () => resolve(), { once: true })));
  assert.equal(given!.aborted, true);
  assert.doesNotMatch(String(given!.reason), /timed out/);
});

test('a call the client cancelled during the wait is read no more', async () => {
  const server = new McpServer({ name: 'enrow', version: '1.2.0' });
  let handler: ((args: Record<string, unknown>, extra: unknown) => Promise<CallToolResult>) | undefined;
  mock.method(server, 'registerTool', (_name: string, _config: unknown, cb: typeof handler) => {
    handler = cb;
  });
  mock.method(server, 'registerResource', () => {});
  const controller = new AbortController();
  const urls: string[] = [];
  let clock = 0;
  registerContactCard(server, {
    read: async (url) => {
      urls.push(url);
      return ONGOING;
    },
    refused: () => REFUSED_RESULT,
    // The client cancels while the tool waits for the next reading.
    sleep: async (ms) => {
      clock += ms;
      controller.abort();
    },
    now: () => clock,
    log: () => {},
  });
  await handler!({ email_search_id: EMAIL_ID }, { requestId: 1, signal: controller.signal });
  assert.deepEqual(urls, [`/email/find/single?id=${EMAIL_ID}`]);
});

test('each reading has its own timer, unref-ed and cleared, whether it fired or not', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const created = new Map<number, ReturnType<typeof setTimeout>[]>();
  const cleared = new Set<unknown>();
  const setSpy = mock.method(globalThis, 'setTimeout', ((callback: () => void, ms?: number) => {
    const timer = realSetTimeout(callback, ms);
    if (ms === 4321 || ms === 31) created.set(ms, [...(created.get(ms) ?? []), timer]);
    return timer;
  }) as unknown as typeof setTimeout);
  const clearSpy = mock.method(globalThis, 'clearTimeout', ((timer: ReturnType<typeof setTimeout>) => {
    cleared.add(timer);
    realClearTimeout(timer);
  }) as unknown as typeof clearTimeout);
  try {
    // Every line answers: no timer fires.
    await call({ email: [EMAIL_FOUND], phone: [PHONE_FOUND] }, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID }, { wait: { totalMs: 15_000, everyMs: 2_000, readMs: 4321 } });
    // One line never answers: its timer fires.
    const { read } = readWith(['phone']);
    await call({}, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID }, { read, wait: { totalMs: 15_000, everyMs: 2_000, readMs: 31 } });
  } finally {
    setSpy.mock.restore();
    clearSpy.mock.restore();
  }
  for (const ms of [4321, 31]) {
    const timers = created.get(ms) ?? [];
    assert.equal(timers.length, 2, `${ms} ms`);
    for (const timer of timers) {
      assert.equal(timer.hasRef(), false, `${ms} ms`);
      assert.ok(cleared.has(timer), `${ms} ms`);
    }
  }
});

// ── The log ──

test('one JSON line per call that read something, with statuses and durations, and nothing personal', async () => {
  const all: string[] = [];
  const runs: [Partial<Record<Line, (CardSent | Error)[]>>, Record<string, string>, Record<string, unknown>][] = [
    [
      { email: [EMAIL_FOUND], phone: [PHONE_FOUND], verification: [VERIFIED_INVALID] },
      { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID, verification_id: VERIFICATION_ID, company_name: 'Netflix' },
      { email: 'invalid', phone: 'found', source: 'search', logo: true, outcome: 'card' },
    ],
    [{ verification: [VERIFIED_INVALID] }, { verification_id: VERIFICATION_ID }, { email: 'invalid', phone: 'none', source: 'verification', logo: true, outcome: 'card' }],
    [{ phone: [answer(200, { qualification: 'not_found' })] }, { phone_search_id: PHONE_ID }, { email: 'none', phone: 'not_found', source: 'none', logo: false, outcome: 'card' }],
    [{ email: [UNKNOWN_ID] }, { email_search_id: EMAIL_ID }, { email: 'unavailable', phone: 'none', source: 'search', logo: false, outcome: 'error' }],
    [{ email: [EMAIL_FOUND], phone: [REFUSED] }, { email_search_id: EMAIL_ID, phone_search_id: PHONE_ID }, { email: 'valid', phone: 'unavailable', source: 'search', logo: true, outcome: 'refused' }],
  ];
  for (const [script, args, expected] of runs) {
    const { logs } = await call(script, args);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].includes('\n'), false);
    assert.deepEqual(logOf(logs), { event: 'contact_card', ...expected, waited_ms: 0, duration_ms: 0, outcome: expected.outcome });
    all.push(...logs);
  }
  for (const line of all) {
    for (const value of PERSONAL) assert.equal(line.includes(value), false, `${value} in ${line}`);
  }
});

test('by default the log goes to console.log', async () => {
  const logged = mock.method(console, 'log', () => {});
  try {
    const harness = setup({ email: [EMAIL_FOUND] }, { log: undefined });
    const client = await connect(harness.server);
    await client.callTool({ name: 'show_contact_card', arguments: { email_search_id: EMAIL_ID } });
    assert.equal(logged.mock.callCount(), 1);
    assert.equal(JSON.parse(String(logged.mock.calls[0].arguments[0])).event, 'contact_card');
  } finally {
    logged.mock.restore();
  }
});

// ── The page ──

const workdir = await mkdtemp(join(tmpdir(), 'enrow-card-page-'));
after(async () => {
  resetCardPage();
  await rm(workdir, { recursive: true });
});
const fileIn = (name: string) => pathToFileURL(join(workdir, name));

test('readCardPage reads the first location that has the page, then keeps it', async () => {
  await writeFile(fileIn('second.html'), 'second page');
  resetCardPage([fileIn('first.html'), fileIn('second.html')]);
  assert.equal(await readCardPage(), 'second page');
  // Kept: the file is no longer read.
  await unlink(fileIn('second.html'));
  assert.equal(await readCardPage(), 'second page');
  // The first location goes first.
  await writeFile(fileIn('first.html'), 'first page');
  await writeFile(fileIn('second.html'), 'second page');
  resetCardPage([fileIn('first.html'), fileIn('second.html')]);
  assert.equal(await readCardPage(), 'first page');
});

test('readCardPage rejects with a clear message when the page is not built, and keeps no failure', async () => {
  resetCardPage([fileIn('missing-1.html'), fileIn('missing-2.html')]);
  await assert.rejects(readCardPage(), /^Error: The contact card page is not built/);
  await writeFile(fileIn('missing-2.html'), 'built since');
  assert.equal(await readCardPage(), 'built since');
});
