/**
 * `show_contact_card` and the page that shows its card (MCP Apps). The tool
 * starts no search and spends no credit: it reads, by their ids, results of
 * the account that the other tools already started, and gathers them in one
 * card for one person.
 */
import { setTimeout as delay } from 'node:timers/promises';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, RequestId } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { buildContactCard, cardLogFields, cardText, mixedResults, type CardInput, type Read } from './contact.js';
import { readCardPage } from './page.js';
import { CARD_MIME_TYPE, CARD_RESOURCE_URI } from './types.js';

// Structurally the `Sent` type of server.ts (which stays private there).
export type CardSent = { failure: string } | { res: Response; raw: string; data: any; credential: string };

export type CardDeps = {
  /** One signed GET to the Enrow API (`sendSigned` of server.ts). */
  read: (path: string, signal?: AbortSignal) => Promise<CardSent>;
  /** The tool error of a refusal, as the other tools answer it (`answer` of server.ts): it also reports a refused plugin token. */
  refused: (extra: { requestId: RequestId }, sent: CardSent) => CallToolResult;
  /**
   * Defaults: `readCardPage`; 15 s of wait in all, a reading every 2 s, each
   * reading bounded to 6 s (also when `wait` is given without `readMs`);
   * real timers; `console.log`.
   */
  readPage?: () => Promise<string>;
  wait?: { totalMs: number; everyMs: number; readMs?: number };
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
};

// The three results a card can show, and where the Enrow API gives each.
type Line = 'email' | 'phone' | 'verification';
const LINES: readonly Line[] = ['email', 'phone', 'verification'];
const PATHS: Record<Line, string> = {
  email: '/email/find/single',
  phone: '/phone/single',
  verification: '/email/verify/single',
};

// The page loads nothing but the logos of logos.enrow.io: no connection, no
// frame, and no domain of its own (each host gives it its default origin).
// It may write to the clipboard, for its copy buttons.
const UI = {
  csp: { resourceDomains: ['https://logos.enrow.io'] },
  permissions: { clipboardWrite: {} },
  prefersBorder: true,
};

// At most 15 seconds of wait between the readings, a reading every 2, and
// each reading bounded to 6 seconds: about 21 seconds at worst, under the 29
// seconds of the Lambda.
const DEFAULT_WAIT: { totalMs: number; everyMs: number; readMs: number } = { totalMs: 15_000, everyMs: 2_000, readMs: 6_000 };

// What the tool answers when the ids of a call do not make one card
// (`mixedResults`): what is wrong, and the calls that would work. Two names
// that do not match are two people. A verification of another address than
// the one of the search may still be about the same person: it is not said to
// be someone else, only that it takes its own card.
const MIXED: Record<'names' | 'addresses' | 'domains', string> = {
  names: "Error: these ids are not results for the same person. Call show_contact_card once per person, with only the ids of that person's searches.",
  addresses:
    'Error: this verification is about another address than the one this email search found. Call show_contact_card once with the search ids of the person, and once with the verification id alone.',
  domains:
    'Error: this verification is about an address of another domain than this email search. Call show_contact_card once with the search ids of the person, and once with the verification id alone.',
};

// One reading of a line: how it is classed, and the answer it came from. A
// plugin token refused by the Enrow API ends the call, whatever the others.
type Reading = { read: Read; sent: CardSent; refused: boolean };

function classify(sent: CardSent): Reading {
  if ('failure' in sent) return { read: { kind: 'unavailable' }, sent, refused: false };
  const { status } = sent.res;
  const data: unknown = sent.data;
  if (status === 401 && (data as { reason?: unknown } | null | undefined)?.reason === 'credential_refused') {
    return { read: { kind: 'unavailable' }, sent, refused: true };
  }
  if (status === 202) return { read: { kind: 'ongoing' }, sent, refused: false };
  if (status === 200 && data !== null && typeof data === 'object' && !Array.isArray(data)) {
    return { read: { kind: 'done', data }, sent, refused: false };
  }
  // An unknown id (500), any other refusal, a 200 without a JSON object.
  return { read: { kind: 'unavailable' }, sent, refused: false };
}

// What kept a line from being read, as the other tools say it.
function failureDetail(sent: CardSent): string {
  if ('failure' in sent) return `Network error calling Enrow API: ${sent.failure}`;
  const { res, raw, data } = sent;
  const message = (data && typeof data === 'object' && (data.message ?? data.reason)) || raw || res.statusText;
  return `Error ${res.status}: ${message}`;
}

const toolError = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true });

/**
 * Registers `show_contact_card` and the resource of its page on `server`.
 * Call it before the server connects: the resource adds the `resources`
 * capability, which the SDK refuses to add once connected.
 */
export function registerContactCard(server: McpServer, deps: CardDeps): void {
  const readPage = deps.readPage ?? readCardPage;
  const { totalMs, everyMs, readMs = DEFAULT_WAIT.readMs } = deps.wait ?? DEFAULT_WAIT;
  const sleep = deps.sleep ?? ((ms: number) => delay(ms));
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? ((line: string) => console.log(line));

  // One reading, bounded by a real timer of `readMs` whatever `deps.read`
  // does with its signal: at the deadline its signal is aborted and the
  // reading counts as failed. The signal is also aborted when the client
  // cancels the call.
  async function readLine(line: Line, id: string, signal: AbortSignal): Promise<Reading> {
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<CardSent>((resolve) => {
      timer = setTimeout(() => {
        controller.abort(new Error('timed out'));
        resolve({ failure: 'timed out' });
      }, readMs);
      timer.unref?.();
    });
    const reading = (async (): Promise<CardSent> => {
      try {
        return await deps.read(`${PATHS[line]}?id=${encodeURIComponent(id)}`, controller.signal);
      } catch (err) {
        return { failure: err instanceof Error ? err.message : String(err) };
      }
    })();
    try {
      return classify(await Promise.race([reading, deadline]));
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  server.registerTool(
    'show_contact_card',
    {
      description:
        'Show the user a contact card for one person: the result of an email search, of a phone search or of an email verification already run with find_email, find_phone or verify_email, or several of them for the same person. Call it once per person, after the matching get_* tool has returned a final result, with the ids of that person\'s searches. Read-only: it starts no search and uses no credits. A client that cannot display the card gets the same details as text.',
      inputSchema: {
        email_search_id: z.string().uuid().optional().describe('Search ID returned from find_email, once get_email_result has returned its final result'),
        phone_search_id: z.string().uuid().optional().describe('Search ID returned from find_phone, once get_phone_result has returned its final result'),
        verification_id: z.string().uuid().optional().describe('Verification ID returned from verify_email, once get_verification_result has returned its final result'),
        company_name: z.string().min(1).max(100).optional().describe('Name of the company of the person, shown on the card only (e.g. "Netflix"), when the user or a result gave it'),
      },
      annotations: { title: 'Show contact card', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      // The current key, and the one that hosts read before it.
      _meta: { ui: { resourceUri: CARD_RESOURCE_URI }, 'ui/resourceUri': CARD_RESOURCE_URI },
    },
    async (params, extra) => {
      const ids: Record<Line, string | undefined> = {
        email: params.email_search_id,
        phone: params.phone_search_id,
        verification: params.verification_id,
      };
      const lines = LINES.filter((line) => ids[line] !== undefined);
      if (lines.length === 0) {
        return toolError('Error: provide at least one of email_search_id, phone_search_id or verification_id.');
      }

      const started = now();
      let waited = 0;
      const readings = {} as Record<Line, Reading>;
      // Reads `which` in parallel; the refusal of the credential, if any.
      const readLines = async (which: Line[]): Promise<Reading | undefined> => {
        const results = await Promise.all(which.map((line) => readLine(line, ids[line]!, extra.signal)));
        which.forEach((line, i) => {
          readings[line] = results[i];
        });
        return results.find((reading) => reading.refused);
      };

      // A search still running gets a few more readings, as long as the next
      // one comes within the total wait; only the lines still running are
      // read. A call the client cancelled is read no more.
      let refusal = await readLines(lines);
      while (!refusal && !extra.signal.aborted) {
        const ongoing = lines.filter((line) => readings[line].read.kind === 'ongoing');
        if (ongoing.length === 0 || now() - started + everyMs > totalMs) break;
        const before = now();
        await sleep(everyMs);
        waited += now() - before;
        if (extra.signal.aborted) break;
        refusal = await readLines(ongoing);
      }

      const input: CardInput = { companyName: params.company_name };
      for (const line of lines) input[line] = readings[line].read;
      const card = buildContactCard(input);
      // Statuses and durations only: never a name, an address, a domain, a
      // number, an id or a credential.
      const logLine = (outcome: 'card' | 'error' | 'refused' | 'mixed', more: { mixed?: string } = {}) =>
        log(
          JSON.stringify({ event: 'contact_card', ...cardLogFields(card, input), waited_ms: waited, duration_ms: now() - started, outcome, ...more }),
        );

      if (refusal) {
        logLine('refused');
        return deps.refused(extra, refusal.sent);
      }
      if (lines.every((line) => readings[line].read.kind === 'unavailable')) {
        logLine('error');
        return toolError(`Error: the result could not be read.\n${failureDetail(readings[lines[0]].sent)}`);
      }
      const mixed = mixedResults(input);
      if (mixed) {
        logLine('mixed', { mixed });
        return toolError(MIXED[mixed]);
      }
      logLine('card');
      return { content: [{ type: 'text', text: cardText(card) }], structuredContent: card };
    },
  );

  server.registerResource(
    'Enrow contact card',
    CARD_RESOURCE_URI,
    {
      mimeType: CARD_MIME_TYPE,
      description: 'The page that shows the contact card of show_contact_card.',
      _meta: { ui: UI },
    },
    async () => ({
      contents: [{ uri: CARD_RESOURCE_URI, mimeType: CARD_MIME_TYPE, text: await readPage(), _meta: { ui: UI } }],
    }),
  );
}
