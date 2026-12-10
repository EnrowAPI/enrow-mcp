/**
 * The stdio entry point (src/index.ts), run as a real process. Over stdio,
 * stdout is the JSON-RPC channel: nothing else may be written there, and the
 * log line of the contact card goes to stderr.
 *
 * The process gets a `fetch` that answers every call to the Enrow API with
 * one finished email search: no network, no key, no credit.
 */
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENTRY = fileURLToPath(new URL('./index.ts', import.meta.url));
const SEARCH_ID = '0b0f6a52-6f0c-4c53-9f0e-3f1f4c1f2a10';

// Loaded in the process before the entry point.
const FAKE_API = `
const RESULT = {
  qualification: 'valid',
  email: 'ines.garnier@netflix.com',
  info: { fullname: 'Ines Garnier', company_name: 'Netflix', company_domain: 'netflix.com' },
};
globalThis.fetch = async () => new Response(JSON.stringify(RESULT), { status: 200, headers: { 'content-type': 'application/json' } });
`;

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stdio-test', version: '1' } },
};
const INITIALIZED = { jsonrpc: '2.0', method: 'notifications/initialized' };
const TOOLS_LIST = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
const SHOW_CARD = {
  jsonrpc: '2.0',
  id: 3,
  method: 'tools/call',
  params: { name: 'show_contact_card', arguments: { email_search_id: SEARCH_ID } },
};

type Run = { stdout: string; stderr: string; answers: Map<number, any> };

/** Runs the entry point, sends `messages`, and stops it once `lastId` is answered. */
function run(env: Record<string, string>, messages: object[], lastId: number): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--import', `data:text/javascript,${encodeURIComponent(FAKE_API)}`, ENTRY],
      { cwd: ROOT, env: { ...process.env, ENROW_API_KEY: 'stdio-test-key', ...env }, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    const answers = new Map<number, any>();
    const deadline = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`no answer to request ${lastId} in time\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 30_000);

    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      for (const line of stdout.split('\n')) {
        try {
          const message = JSON.parse(line);
          if (typeof message.id === 'number') answers.set(message.id, message);
        } catch {
          // An incomplete line, or one that is not JSON: judged by the test.
        }
      }
      if (answers.has(lastId)) child.stdin.end();
    });
    child.on('error', (err) => {
      clearTimeout(deadline);
      reject(err);
    });
    child.on('close', () => {
      clearTimeout(deadline);
      resolve({ stdout, stderr, answers });
    });
    for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
  });
}

/** Every line of stdout is one JSON-RPC message. */
function assertOnlyJsonRpc(stdout: string): void {
  const lines = stdout.split('\n').filter((line) => line !== '');
  assert.ok(lines.length > 0);
  for (const line of lines) {
    assert.equal(JSON.parse(line).jsonrpc, '2.0', line);
  }
}

test('over stdio with ENROW_MCP_CARD=1, a card is answered on stdout and its log line goes to stderr', async () => {
  const { stdout, stderr, answers } = await run({ ENROW_MCP_CARD: '1' }, [INITIALIZE, INITIALIZED, TOOLS_LIST, SHOW_CARD], 3);

  assertOnlyJsonRpc(stdout);
  assert.ok('resources' in answers.get(1).result.capabilities);
  const names = answers.get(2).result.tools.map((tool: { name: string }) => tool.name);
  assert.equal(names.at(-1), 'show_contact_card');
  const result = answers.get(3).result;
  assert.notEqual(result.isError, true);
  assert.equal(result.structuredContent.version, 1);
  assert.equal(result.structuredContent.email.address, 'ines.garnier@netflix.com');

  const logged = stderr.split('\n').filter((line) => line.includes('"event":"contact_card"'));
  assert.equal(logged.length, 1, stderr);
  assert.equal(JSON.parse(logged[0]).outcome, 'card');
  assert.ok(!stdout.includes('"event":"contact_card"'));
  // The log line names no one.
  assert.ok(!logged[0].includes('netflix') && !logged[0].includes('Garnier') && !logged[0].includes(SEARCH_ID));
});

test('over stdio without ENROW_MCP_CARD, nothing of the card exists', async () => {
  const { stdout, answers } = await run({ ENROW_MCP_CARD: '' }, [INITIALIZE, INITIALIZED, TOOLS_LIST, SHOW_CARD], 3);

  assertOnlyJsonRpc(stdout);
  assert.ok(!('resources' in answers.get(1).result.capabilities));
  const names = answers.get(2).result.tools.map((tool: { name: string }) => tool.name);
  assert.equal(names.length, 13);
  assert.ok(!names.includes('show_contact_card'));
  assert.equal(answers.get(3).result.isError, true);
});
