import { createHash } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestId } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { registerContactCard } from './card/tool.js';
import { CHANNEL_PROOF_HEADER, computeChannelProof, type ChannelSecretProvider } from './channel-proof.js';

const BASE_URL = 'https://api.enrow.io';

// The tokens that the Enrow OAuth server issues carry this prefix; an API key
// never does. The Enrow API routes on it too.
const PLUGIN_TOKEN_PREFIX = 'enrow_mcp_';

// The most array elements and object keys that the arguments of one tool call
// may hold. The SDK counts them before it validates anything, and a call over
// the limit is a tool error: without it, every element of an oversized list
// would be validated, and its errors kept, before the list is refused for its
// length. The longest list a tool takes is 5,000 people of three fields each
// (find_emails_bulk): 20,002 with the keys of the call. The limit leaves room
// for three more keys in each entry, which the schema drops: an entry that
// carries a field this server does not read is not refused for it.
const MAX_TOOL_INPUT_ELEMENTS = 40_000;

// What one request to the Enrow API gave: the message of the error that kept
// it from being sent or answered, or the response with its body read (`data`
// is the body parsed as JSON, or undefined), and the credential as it was sent.
type Sent = { failure: string } | { res: Response; raw: string; data: any; credential: string };

/**
 * Sends one request to the Enrow API with the credential of `getApiKey`,
 * signed when a channel secret is configured, and reads its body.
 */
async function sendSigned(
  getApiKey: () => string,
  getChannelSecret: ChannelSecretProvider | undefined,
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<Sent> {
  let res: Response;
  // The credential as fetch sends it, without surrounding whitespace: what
  // a proof signs and what the Enrow API reads.
  let credential = '';
  try {
    const url = new URL(`${BASE_URL}${path}`);
    const headers: Record<string, string> = {
      'x-api-key': getApiKey(),
      'Content-Type': 'application/json',
    };
    // Signs upstream requests when a channel secret is configured. The path
    // and the query are read from the URL that is sent, not from `path`.
    // Signing never blocks a call: on any failure the request goes unsigned.
    try {
      credential = new Headers(headers).get('x-api-key') ?? headers['x-api-key'];
      const secret = await getChannelSecret?.();
      if (secret) {
        headers[CHANNEL_PROOF_HEADER] = computeChannelProof(
          secret,
          { credential, method, path: url.pathname, query: url.search.slice(1) },
          Math.floor(Date.now() / 1000),
        );
      }
    } catch {
      delete headers[CHANNEL_PROOF_HEADER];
    }
    res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    return { failure: err instanceof Error ? err.message : String(err) };
  }

  // Read the body as text first — an empty or non-JSON body (proxy error page,
  // 204, gateway timeout) would otherwise make res.json() throw and crash the tool.
  const raw = await res.text();
  let data: any;
  try {
    data = raw ? JSON.parse(raw) : undefined;
  } catch {
    data = undefined;
  }
  return { res, raw, data, credential };
}

// The body of an answer as a tool gives it: indented JSON, or the text as it came.
function bodyText({ raw, data }: { raw: string; data: unknown }): string {
  return data !== undefined ? JSON.stringify(data, null, 2) : raw || '(empty response)';
}

// Whether the plan tools exist for a connection, as the Enrow API answered it:
// by SHA-256 of the credential, never the credential itself, for 5 minutes, at
// most 1,000 connections (the oldest answer goes first). The same answer says
// whether the connection gets the contact card (`card`, see `keptCardAccess`).
const PLANS_ACCESS_TTL_MS = 5 * 60 * 1000;
const PLANS_ACCESS_MAX = 1000;
const PLANS_ACCESS_TIMEOUT_MS = 2000;
let plansAccessTimeoutMs = PLANS_ACCESS_TIMEOUT_MS;
const plansAccess = new Map<string, { plans: boolean; card: boolean; at: number }>();

/** Forgets every answer kept by `fetchPlansAccess` (tests). */
export function resetPlansAccessCache(): void {
  plansAccess.clear();
}

/** Sets how long `fetchPlansAccess` waits, or back to 2 seconds (tests). */
export function setPlansAccessTimeout(ms = PLANS_ACCESS_TIMEOUT_MS): void {
  plansAccessTimeoutMs = ms;
}

/**
 * Whether the Enrow API opens the plan tools (`list_plans`,
 * `get_plan_payment_link`) to this connection: `GET /mpp/access` answers 200
 * `{ "plans": true }`. The API knows where the connection comes from and
 * whether the account may buy a plan; this server guesses nothing. An API key
 * is never asked: it has no plan tools. Never throws, and answers within 2
 * seconds whatever hangs (the reading of the channel secret, the request, its
 * body): any other outcome is `false`.
 *
 * An answer of the API is kept 5 minutes: a 200 with a JSON body, or a refusal
 * (a 4xx other than 429). A `false` is kept as well, so an account that the
 * API has just opened the tools to may wait up to 5 minutes, per container,
 * before it sees them. A failure is not kept: network error, timeout, 429,
 * 5xx, a 200 whose body is not JSON.
 */
export async function fetchPlansAccess(credential: string, getChannelSecret?: ChannelSecretProvider): Promise<boolean> {
  // The prefix is read from the credential as fetch sends it, as `request` reads it.
  let sentCredential: string;
  try {
    sentCredential = new Headers({ 'x-api-key': credential }).get('x-api-key') ?? '';
  } catch {
    return false;
  }
  if (!sentCredential.startsWith(PLUGIN_TOKEN_PREFIX)) return false;

  const key = createHash('sha256').update(sentCredential, 'utf8').digest('hex');
  const kept = plansAccess.get(key);
  if (kept && Date.now() - kept.at < PLANS_ACCESS_TTL_MS) return kept.plans;

  // The answer races a deadline. At the deadline the request is aborted and
  // the answer is `false`; whatever comes later is dropped, never kept. The
  // timer goes as soon as either side wins, and never keeps the process alive.
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(new DOMException('The Enrow API did not answer in time', 'TimeoutError'));
      resolve(false);
    }, plansAccessTimeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([askPlansAccess(key, credential, getChannelSecret, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

// Asks the Enrow API and keeps its answer, unless `signal` was aborted by the
// deadline in the meantime. Never rejects.
async function askPlansAccess(
  key: string,
  credential: string,
  getChannelSecret: ChannelSecretProvider | undefined,
  signal: AbortSignal,
): Promise<boolean> {
  let plans: boolean;
  let card = false;
  try {
    const sent = await sendSigned(() => credential, getChannelSecret, 'GET', '/mpp/access', undefined, signal);
    if ('failure' in sent) return false;
    const { status } = sent.res;
    if (status === 200 && sent.data !== undefined) {
      plans = sent.data?.plans === true;
      card = sent.data?.card === true;
    } else if (status >= 400 && status < 500 && status !== 429) {
      plans = false;
    } else {
      return false;
    }
  } catch {
    return false;
  }
  // Too late: the caller has had its `false` already.
  if (signal.aborted) return false;

  plansAccess.delete(key);
  plansAccess.set(key, { plans, card, at: Date.now() });
  while (plansAccess.size > PLANS_ACCESS_MAX) plansAccess.delete(plansAccess.keys().next().value as string);
  return plans;
}

/**
 * Whether the Enrow API opens the contact card (`show_contact_card` and the
 * page that shows it) to this connection: the `card` field of the answer of
 * `GET /mpp/access`, as `fetchPlansAccess` kept it. It asks nothing itself:
 * call it once `fetchPlansAccess` has returned for the same credential, so
 * that one request to the API answers both. `false` for an API key, for an
 * answer that was not kept (a failure, a deadline) and for one older than 5
 * minutes. Never throws.
 */
export function keptCardAccess(credential: string): boolean {
  let sentCredential: string;
  try {
    sentCredential = new Headers({ 'x-api-key': credential }).get('x-api-key') ?? '';
  } catch {
    return false;
  }
  if (!sentCredential.startsWith(PLUGIN_TOKEN_PREFIX)) return false;
  const kept = plansAccess.get(createHash('sha256').update(sentCredential, 'utf8').digest('hex'));
  return kept !== undefined && Date.now() - kept.at < PLANS_ACCESS_TTL_MS && kept.card;
}

/**
 * Build an Enrow MCP server instance. The Enrow API key is resolved lazily
 * per request via `getApiKey`, so the same tool definitions work for both the
 * local stdio transport (key from the ENROW_API_KEY env var) and the remote
 * HTTP transport (key from a per-request header — multi-tenant hosting).
 *
 * `onCredentialRefused` is called, with the text of the tool error and the id
 * of the JSON-RPC request of the tool call, when the Enrow API refuses a
 * plugin token itself: a 401 whose `reason` is `credential_refused` (token
 * invalid, revoked, evicted or expired; account gone or pending deletion).
 * The HTTP transport turns it into an HTTP 401 so the client signs in again;
 * stdio passes none and keeps the tool error. Every other refusal stays a
 * tool error: any answer to an API key (its 401 can also be the phone
 * feature), a refused channel proof (`channel_refused`: the token may be fine,
 * a new sign-in would not help), a 403, a 5xx.
 *
 * With `options.plans` true, and only then, two tools follow the thirteen:
 * `list_plans` and `get_plan_payment_link` (see `fetchPlansAccess`). Without
 * it, the tools and their definitions are those of 1.2.0, to the byte.
 *
 * With `options.card` true, and only then, `show_contact_card` comes last,
 * after every other tool, with the page that shows its card: the server then
 * has the `resources` capability as well (see `registerContactCard`). Without
 * it, nothing of the card exists: no tool, no resource, no capability.
 * `options.cardLog` takes the one log line of each call of the card instead of
 * `console.log`: over stdio, stdout carries the protocol and nothing else.
 */
export function createEnrowServer(
  getApiKey: () => string,
  getChannelSecret?: ChannelSecretProvider,
  onCredentialRefused?: (message: string, requestId: RequestId) => void,
  options?: { plans?: boolean; card?: boolean; cardLog?: (line: string) => void },
): McpServer {
  const plans = options?.plans === true;
  const card = options?.card === true;

  // What a tool answers once its request to the Enrow API went: a refusal or a
  // failure is a tool error. `more` follows the text of a refusal. `extra` is
  // what the SDK passes to a tool callback: it names the JSON-RPC request that
  // the call answers.
  function answer(extra: { requestId: RequestId }, sent: Sent, more = '') {
    if ('failure' in sent) {
      return { content: [{ type: 'text' as const, text: `Network error calling Enrow API: ${sent.failure}` }], isError: true };
    }
    const { res, raw, data, credential } = sent;

    if (!res.ok) {
      const detail =
        (data && typeof data === 'object' && (data.message ?? data.reason)) ||
        raw ||
        res.statusText;
      const text = `Error ${res.status}: ${detail}${more}`;
      if (res.status === 401 && credential.startsWith(PLUGIN_TOKEN_PREFIX) && data?.reason === 'credential_refused') {
        onCredentialRefused?.(text, extra.requestId);
      }
      return { content: [{ type: 'text' as const, text }], isError: true };
    }

    // 202 = the async job is still running. The caller must poll the matching
    // get_* tool again with the same id, so surface that explicitly.
    if (res.status === 202) {
      const text = data !== undefined ? JSON.stringify(data, null, 2) : raw;
      return { content: [{ type: 'text' as const, text: `Still processing (202) — call the matching get_* tool again with the same id in a few seconds.\n${text}` }] };
    }

    return { content: [{ type: 'text' as const, text: bodyText(sent) }] };
  }

  async function request(extra: { requestId: RequestId }, method: string, path: string, body?: unknown) {
    return answer(extra, await sendSigned(getApiKey, getChannelSecret, method, path, body));
  }

  const server = new McpServer({ name: 'enrow', version: '1.2.0' }, { maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS });

  // Annotation presets. `find_*`/`verify_*` create an async job and spend
  // credits, so they are not read-only; `get_*` retrievals are read-only.
  // All three hints are explicit on every tool: the OpenAI submission portal
  // requires destructiveHint on each of them. `get_*` only read results
  // stored in the caller's own Enrow account, hence closed-world.
  const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;
  const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

  // ── Email Finder ──

  server.tool(
    'find_email',
    'Find the work email address of one specific, named person at a specific company. Use only when the user explicitly asks for the work email of a named person and gives the company domain or name. Asynchronous: returns a search id, then call get_email_result with it.',
    {
      fullname: z.string().min(1).describe('Full name of the person to look up (e.g. "Tim Cook")'),
      company_domain: z.string().optional().describe('Website domain of the company the person works at (e.g. "apple.com"). Preferred over company_name.'),
      company_name: z.string().optional().describe('Name of the company the person works at (e.g. "Apple Inc."). Used only when company_domain is not given.'),
      company_country: z.string().length(2).optional().describe('Two-letter ISO 3166-1 country code of the company (e.g. "FR"), only to disambiguate company_name when company_domain is not given. Not the location of the user.'),
    },
    { title: 'Find email', ...WRITE },
    async (params, extra) => {
      if (!params.company_domain && !params.company_name) {
        return { content: [{ type: 'text' as const, text: 'Error: provide at least one of company_domain or company_name.' }], isError: true };
      }
      const body: Record<string, unknown> = { fullname: params.fullname };
      if (params.company_domain) body.company_domain = params.company_domain;
      if (params.company_name) body.company_name = params.company_name;
      if (params.company_country) body.settings = { country_code: params.company_country };
      return request(extra, 'POST', '/email/find/single', body);
    }
  );

  server.tool(
    'get_email_result',
    'Retrieve the status and result of an email search started with find_email, by its search id.',
    {
      id: z.string().uuid().describe('Search ID returned from find_email'),
    },
    { title: 'Get email result', ...READ },
    async (params, extra) => request(extra, 'GET', `/email/find/single?id=${encodeURIComponent(params.id)}`)
  );

  server.tool(
    'find_emails_bulk',
    'Find the work email addresses of a list of specific, named people (up to 5,000) in one batch. Use only when the user explicitly provides such a list with a company for each person. Asynchronous: returns a batch id, then call get_emails_bulk_result with it.',
    {
      searches: z.array(z.object({
        fullname: z.string().min(1).describe('Full name of the person'),
        company_domain: z.string().optional().describe('Website domain of the company of the person (preferred)'),
        company_name: z.string().optional().describe('Name of the company of the person, when the domain is unknown'),
      })).min(1).max(5000).describe('One entry per person to look up; each needs company_domain or company_name'),
      company_country: z.string().length(2).optional().describe('Two-letter ISO 3166-1 country code applied to entries that only have company_name. Not the location of the user.'),
    },
    { title: 'Find emails (bulk)', ...WRITE },
    async (params, extra) => {
      const bad = params.searches.findIndex((s) => !s.company_domain && !s.company_name);
      if (bad !== -1) {
        return { content: [{ type: 'text' as const, text: `Error: searches[${bad}] needs company_domain or company_name.` }], isError: true };
      }
      const body: Record<string, unknown> = { searches: params.searches };
      if (params.company_country) body.settings = { country_code: params.company_country };
      return request(extra, 'POST', '/email/find/bulk', body);
    }
  );

  server.tool(
    'get_emails_bulk_result',
    'Retrieve the status and results of a bulk email search started with find_emails_bulk, by its batch id.',
    {
      id: z.string().uuid().describe('Batch ID returned from find_emails_bulk'),
    },
    { title: 'Get bulk email results', ...READ },
    async (params, extra) => request(extra, 'GET', `/email/find/bulk?id=${encodeURIComponent(params.id)}`)
  );

  // ── Email Verifier ──

  server.tool(
    'verify_email',
    'Check whether one specific email address is deliverable (exists and accepts mail), including on catch-all domains. Use only when the user explicitly asks to verify or validate a given address; not for questions about the mailbox or email setup of the user. Asynchronous: returns a verification id, then call get_verification_result with it.',
    {
      email: z.string().email().describe('The email address to verify'),
    },
    { title: 'Verify email', ...WRITE },
    async (params, extra) => request(extra, 'POST', '/email/verify/single', { email: params.email })
  );

  server.tool(
    'get_verification_result',
    'Retrieve the status and result of an email verification started with verify_email, by its verification id.',
    {
      id: z.string().uuid().describe('Verification ID returned from verify_email'),
    },
    { title: 'Get verification result', ...READ },
    async (params, extra) => request(extra, 'GET', `/email/verify/single?id=${encodeURIComponent(params.id)}`)
  );

  server.tool(
    'verify_emails_bulk',
    'Check the deliverability of a list of email addresses (up to 5,000) in one batch. Use only when the user explicitly provides a list of addresses to verify. Asynchronous: returns a batch id, then call get_verifications_bulk_result with it.',
    {
      emails: z.array(z.string().email()).min(1).max(5000).describe('The email addresses to verify'),
    },
    { title: 'Verify emails (bulk)', ...WRITE },
    // The API reads the array under the `verifications` key (not `emails`).
    async (params, extra) => request(extra, 'POST', '/email/verify/bulk', { verifications: params.emails })
  );

  server.tool(
    'get_verifications_bulk_result',
    'Retrieve the status and results of a bulk email verification started with verify_emails_bulk, by its batch id.',
    {
      id: z.string().uuid().describe('Batch ID returned from verify_emails_bulk'),
    },
    { title: 'Get bulk verification results', ...READ },
    async (params, extra) => request(extra, 'GET', `/email/verify/bulk?id=${encodeURIComponent(params.id)}`)
  );

  // ── Phone Finder ──

  server.tool(
    'find_phone',
    'Find the professional mobile phone number of one specific, named person. Use only when the user explicitly asks for the phone number of a named person and identifies them by a LinkedIn profile URL, or by first name + last name + company. Not for general or customer-service numbers. Asynchronous: returns a search id, then call get_phone_result with it.',
    {
      linkedin_url: z.string().optional().describe('LinkedIn profile URL of the person (preferred; when given, the other fields are not needed)'),
      first_name: z.string().optional().describe('First name of the person (with last_name and a company, when there is no LinkedIn URL)'),
      last_name: z.string().optional().describe('Last name of the person'),
      company_domain: z.string().optional().describe('Website domain of the company of the person (preferred over company_name)'),
      company_name: z.string().optional().describe('Name of the company of the person, when the domain is unknown'),
    },
    { title: 'Find phone', ...WRITE },
    async (params, extra) => {
      if (!params.linkedin_url && !(params.first_name && params.last_name && (params.company_domain || params.company_name))) {
        return { content: [{ type: 'text' as const, text: 'Error: provide linkedin_url, or first_name + last_name + (company_domain or company_name).' }], isError: true };
      }
      const body: Record<string, unknown> = {};
      if (params.linkedin_url) body.linkedin_url = params.linkedin_url;
      // API expects firstname/lastname (no underscore).
      if (params.first_name) body.firstname = params.first_name;
      if (params.last_name) body.lastname = params.last_name;
      if (params.company_domain) body.company_domain = params.company_domain;
      if (params.company_name) body.company_name = params.company_name;
      return request(extra, 'POST', '/phone/single', body);
    }
  );

  server.tool(
    'get_phone_result',
    'Retrieve the status and result of a phone search started with find_phone, by its search id.',
    {
      id: z.string().uuid().describe('Search ID returned from find_phone'),
    },
    { title: 'Get phone result', ...READ },
    async (params, extra) => request(extra, 'GET', `/phone/single?id=${encodeURIComponent(params.id)}`)
  );

  server.tool(
    'find_phones_bulk',
    'Find the professional mobile phone numbers of a list of specific, named people (up to 3,000) in one batch. Use only when the user explicitly provides such a list, each person identified by a LinkedIn URL or by first name + last name + company. Asynchronous: returns a batch id, then call get_phones_bulk_result with it.',
    {
      searches: z.array(z.object({
        linkedin_url: z.string().optional().describe('LinkedIn profile URL of the person (preferred)'),
        first_name: z.string().optional().describe('First name (with last_name and a company, when there is no LinkedIn URL)'),
        last_name: z.string().optional().describe('Last name'),
        company_domain: z.string().optional().describe('Website domain of the company of the person'),
        company_name: z.string().optional().describe('Name of the company of the person, when the domain is unknown'),
      })).min(1).max(3000).describe('One entry per person to look up'),
    },
    { title: 'Find phones (bulk)', ...WRITE },
    async (params, extra) => {
      const bad = params.searches.findIndex((s) => !s.linkedin_url && !(s.first_name && s.last_name && (s.company_domain || s.company_name)));
      if (bad !== -1) {
        return { content: [{ type: 'text' as const, text: `Error: searches[${bad}] needs linkedin_url, or first_name + last_name + (company_domain or company_name).` }], isError: true };
      }
      // Map the ergonomic first_name/last_name to the API's firstname/lastname.
      const searches = params.searches.map((s) => {
        const out: Record<string, unknown> = {};
        if (s.linkedin_url) out.linkedin_url = s.linkedin_url;
        if (s.first_name) out.firstname = s.first_name;
        if (s.last_name) out.lastname = s.last_name;
        if (s.company_domain) out.company_domain = s.company_domain;
        if (s.company_name) out.company_name = s.company_name;
        return out;
      });
      return request(extra, 'POST', '/phone/bulk', { searches });
    }
  );

  server.tool(
    'get_phones_bulk_result',
    'Retrieve the status and results of a bulk phone search started with find_phones_bulk, by its batch id.',
    {
      id: z.string().uuid().describe('Batch ID returned from find_phones_bulk'),
    },
    { title: 'Get bulk phone results', ...READ },
    async (params, extra) => request(extra, 'GET', `/phone/bulk?id=${encodeURIComponent(params.id)}`)
  );

  // ── Account ──

  server.tool(
    'get_account_info',
    plans
      ? 'Get the remaining credit balance and the registered webhook URLs of the connected Enrow account. Use only when the user asks about their Enrow credits or webhooks, or after the user says a payment made through get_plan_payment_link is done, to confirm the new balance.'
      : 'Get the remaining credit balance and the registered webhook URLs of the connected Enrow account. Use only when the user asks about their Enrow credits or webhooks.',
    {},
    { title: 'Get account info', ...READ },
    async (_params, extra) => request(extra, 'GET', '/account/info')
  );

  // ── Contact card ── Only for a connection that the Enrow API opens it to,
  // and always the last tool of the list. It reads results with the credential
  // of the connection, as the get_* tools do, and a refusal is answered as
  // theirs.
  const withCard = (): McpServer => {
    if (card) {
      registerContactCard(server, {
        read: (path, signal) => sendSigned(getApiKey, getChannelSecret, 'GET', path, undefined, signal),
        refused: answer,
        ...(options?.cardLog ? { log: options.cardLog } : {}),
      });
    }
    return server;
  };

  if (!plans) return withCard();

  // ── Plans ── Only for a connection that the Enrow API opens them to.

  server.tool(
    'list_plans',
    'List the monthly credit plans of Enrow with their prices excluding tax, in the smallest unit of each currency. Read-only, no charge. Use only when the user asks what Enrow plans cost or wants to buy one.',
    {},
    { title: 'List plans', ...READ },
    async (_params, extra) => request(extra, 'GET', '/mpp/plans')
  );

  // The tool creates a payment link, so it is not read-only; it charges
  // nothing and changes no plan, so it is not destructive. It asks the Enrow
  // API only, about the caller's own account, hence closed-world.
  const PAYMENT_LINK = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

  server.tool(
    'get_plan_payment_link',
    'Get a payment link for one monthly Enrow plan, for the connected Enrow account. The link opens a Stripe-hosted page where the user pays by card themselves: this tool charges nothing and the assistant never pays. Use only when the user asked to buy a plan, or agreed to after a search could not run for lack of credits. Give payment_url to the user as it is. Once the user says the payment is done, call get_account_info to read the new balance.',
    {
      credits: z.number().int().positive().describe('Monthly credits of the plan, exactly as returned by list_plans'),
    },
    { title: 'Get plan payment link', ...PAYMENT_LINK },
    async (params, extra) => {
      const sent = await sendSigned(getApiKey, getChannelSecret, 'POST', `/mpp/plans/${params.credits}`);
      if ('failure' in sent) return answer(extra, sent);
      // A 402 carries the link. A 409 with a link: the billing details are
      // missing, and the page of the link asks for them first. Either way the
      // user gets a link to follow: a result, not an error.
      const { status } = sent.res;
      if (status === 402 || (status === 409 && typeof sent.data?.payment_url === 'string' && sent.data.payment_url)) {
        return { content: [{ type: 'text' as const, text: bodyText(sent) }] };
      }
      // Another refusal may point at the page of the plans in the Enrow app.
      const purchaseUrl = sent.data?.purchase_url;
      return answer(extra, sent, typeof purchaseUrl === 'string' && purchaseUrl ? `\npurchase_url: ${purchaseUrl}` : '');
    }
  );

  return withCard();
}
