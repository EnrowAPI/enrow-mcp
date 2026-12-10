// Checks the page that `npm run build:card` writes (the `pretest` script runs
// it), and the sources it is built from.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { CARD_PAGE_FILE } from './card/types.js';

const PAGE = new URL(`../dist/${CARD_PAGE_FILE}`, import.meta.url);
const LICENSES = new URL('THIRD-PARTY-LICENSES.txt', PAGE);
const VIEW_DIR = new URL('./card/view/', import.meta.url);
// The page weighed 594,946 bytes (581 KiB) on 2026-12-10: 650 KiB leaves room
// for a dependency update, and still stops a package added by mistake.
const BUDGET_BYTES = 650 * 1024;

// The hosts that an http:// or https:// of the page may name. None of them is
// ever requested by the page except logos.enrow.io (the image of the logo).
const ALLOWED_HOSTS = new Map([
  ['logos.enrow.io', 'the image of the logo, the one resource the page loads'],
  ['www.w3.org', 'the SVG namespace of the flags and of the copy icon'],
  // zod (zod/v4/core/to-json-schema.js, bundled through the MCP Apps SDK):
  // the `$schema` identifiers it writes into a JSON Schema. Strings, never requested.
  ['json-schema.org', 'JSON Schema dialect identifiers written by zod'],
  // @modelcontextprotocol/ext-apps (dist/src/app.js): the description of the
  // `csp` field of its resource schema, as an example of a wildcard domain.
  ['*.example.com', 'an example in a schema description of the MCP Apps SDK'],
  // zod (zod/v4/core/schemas.js): its IPv6 and CIDR checks parse
  // `http://[<address>]` with the URL constructor. Never requested.
  ['[${n.value}]', 'a template literal of the IPv6 check of zod'],
  ['[${o}]', 'a template literal of the CIDR check of zod'],
]);

function viewSources(): { name: string; text: string }[] {
  return readdirSync(VIEW_DIR)
    .filter((name) => statSync(new URL(name, VIEW_DIR)).isFile())
    .map((name) => ({ name, text: readFileSync(new URL(name, VIEW_DIR), 'utf8') }));
}

test('the page exists and stays under its budget', () => {
  assert.ok(existsSync(PAGE), `${PAGE.pathname} is missing: run npm run build:card`);
  const size = statSync(PAGE).size;
  assert.ok(size > 0);
  assert.ok(size < BUDGET_BYTES, `${size} bytes, over the budget of ${BUDGET_BYTES}`);
});

test('the page loads no script, style or font of its own', () => {
  const html = readFileSync(PAGE, 'utf8');
  assert.doesNotMatch(html, /<script[^>]*\ssrc\s*=/i);
  assert.doesNotMatch(html, /<link/i);
  assert.doesNotMatch(html, /@import/i);
  assert.doesNotMatch(html, /url\(\s*['"]?\s*https?:/i);
});

test('every address in the page names an allowed host', () => {
  const html = readFileSync(PAGE, 'utf8');
  const hosts = [...html.matchAll(/https?:\/\/([^/"'`\s)<>\\]+)/g)].map((match) => match[1]);
  assert.ok(hosts.includes('logos.enrow.io'), 'the address of the logos is missing');
  const unexpected = [...new Set(hosts.filter((host) => !ALLOWED_HOSTS.has(host)))];
  assert.deepEqual(unexpected, []);
});

test('the page holds no network call', () => {
  const html = readFileSync(PAGE, 'utf8');
  for (const call of ['fetch(', 'XMLHttpRequest', 'WebSocket(', 'EventSource(', 'sendBeacon(']) {
    assert.ok(!html.includes(call), `the page holds ${call}`);
  }
});

test('the script ends only at its closing tag', () => {
  const html = readFileSync(PAGE, 'utf8');
  const closings = [...html.matchAll(/<\/script/gi)].map((match) => match.index);
  assert.equal(closings.length, 1);
  assert.match(html.slice(closings[0]), /^<\/script>\s*<\/body>\s*<\/html>\s*$/);
});

test('the one HTML comment of the page is the notice at its top', () => {
  const html = readFileSync(PAGE, 'utf8');
  assert.equal(html.split('<!--').length, 2);
  assert.ok(html.startsWith('<!DOCTYPE html>\n<!--\n'));
});

// The packages the notice at the top of the page names, one per line.
function noticeLines(): string[] {
  const html = readFileSync(PAGE, 'utf8');
  const notice = html.match(
    /^<!DOCTYPE html>\n<!--\n {2}Enrow contact card\. Bundled packages:\n([\s\S]*?)\n {2}License texts: THIRD-PARTY-LICENSES\.txt, shipped next to this file in the package\.\n-->\n/,
  );
  assert.ok(notice, 'the notice is missing or has changed');
  const lines = notice[1].split('\n').map((line) => line.trim());
  for (const line of lines) assert.match(line, /^\S+ \S+ \(.+\)$/);
  return lines;
}

test('the license texts sit next to the page: one section per package of the notice, each with a license text', () => {
  assert.ok(existsSync(LICENSES), `${LICENSES.pathname} is missing: run npm run build:card`);
  const lines = noticeLines();
  assert.ok(lines.length > 0);
  const [, ...sections] = readFileSync(LICENSES, 'utf8').split(`${'='.repeat(80)}\n`);
  assert.deepEqual(
    sections.map((section) => section.slice(0, section.indexOf('\n'))),
    lines,
  );
  for (const section of sections) {
    const header = section.slice(0, section.indexOf('\n'));
    const files = [...section.matchAll(/^--- (\S+) ---$/gm)].map((match) => match[1]);
    assert.ok(files.length > 0, `no license file for ${header}`);
    for (const file of files) assert.match(file, /^licen[cs]e/i, header);
    const text = section.replace(/^--- \S+ ---$/gm, '').slice(header.length).trim();
    assert.ok(text.length > 200, `the license text of ${header} is too short`);
    assert.match(text, /permission|licen[cs]e/i, header);
  }
});

test('the sources of the page never parse markup nor evaluate code', () => {
  const sources = viewSources();
  assert.ok(sources.some((source) => source.name === 'mount.ts'));
  for (const { name, text } of sources) {
    for (const call of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function']) {
      assert.ok(!text.includes(call), `${name} holds ${call}`);
    }
  }
});

test('the sources of the page make no request', () => {
  for (const { name, text } of viewSources()) {
    for (const call of ['fetch(', 'XMLHttpRequest', 'WebSocket(', 'EventSource(', 'sendBeacon(']) {
      assert.ok(!text.includes(call), `${name} holds ${call}`);
    }
  }
});

test('the one SVG parsed from a string is a bundled flag', () => {
  const mount = readFileSync(new URL('mount.ts', VIEW_DIR), 'utf8');
  const parses = [...mount.matchAll(/parseFromString\(([^)]*)\)/g)].map((match) => match[1]);
  assert.deepEqual(parses, ["source, 'image/svg+xml'"]);
  assert.match(mount, /const source = flagSvg\(code\);/);
});
