// Builds the page of `show_contact_card` as one self-contained HTML file,
// dist/card/contact-card-v1.html: the script of src/card/view/view.ts, bundled
// by esbuild, and src/card/view/view.css, both inlined into
// src/card/view/view.html. The page loads no script, style or font of its own.
// Next to it, dist/card/THIRD-PARTY-LICENSES.txt holds the license texts of
// the packages bundled into the page.
//
// Usage: node scripts/build-card.mjs [--compare]
//   --compare  also builds the page with the other entry of the MCP Apps SDK,
//              and prints both weights (the lighter one is the one kept below).
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VIEW = join(ROOT, 'src/card/view');

// The file name comes from the contract (src/card/types.ts), read as text so
// that this script needs no TypeScript loader.
const typesSource = readFileSync(join(ROOT, 'src/card/types.ts'), 'utf8');
const pageFile = typesSource.match(/export const CARD_PAGE_FILE = '([^']+)';/)?.[1];
if (!pageFile) throw new Error('CARD_PAGE_FILE not found in src/card/types.ts');
const OUTPUT = join(ROOT, 'dist', pageFile);
const LICENSES_FILE = 'THIRD-PARTY-LICENSES.txt';
const LICENSES = join(dirname(OUTPUT), LICENSES_FILE);

// The two entries of @modelcontextprotocol/ext-apps that hold the App class:
// the plain one (its dependencies come from our node_modules, shared with the
// server) and the one that carries its own copy of them. Measured on 2026-12-10
// with ext-apps 1.7.5: see the --compare output; the lighter one is kept.
const SDK_ENTRIES = {
  plain: '@modelcontextprotocol/ext-apps',
  withDeps: '@modelcontextprotocol/ext-apps/app-with-deps',
};
const KEPT_ENTRY = 'plain';

const CSS_MARK = '/* @card-css */';
const JS_MARK = '/* @card-js */';

/**
 * The package an input of the bundle belongs to, and its folder: everything
 * up to and including `node_modules/<package>` in the path of the input,
 * wherever that folder is (a package may sit inside another one). `src`, and
 * no folder, for our own code.
 */
function packageOf(input) {
  const parts = input.split('/');
  const at = parts.lastIndexOf('node_modules');
  if (at === -1) return { name: 'src' };
  const end = parts[at + 1].startsWith('@') ? at + 3 : at + 2;
  return { name: parts.slice(at + 1, end).join('/'), folder: resolve(ROOT, parts.slice(0, end).join('/')) };
}

async function bundle(entry) {
  const result = await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: [join(VIEW, 'view.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    sourcemap: false,
    charset: 'utf8',
    legalComments: 'none',
    write: false,
    metafile: true,
    logLevel: 'warning',
    alias: entry === SDK_ENTRIES.plain ? {} : { [SDK_ENTRIES.plain]: entry },
  });
  const [output] = result.outputFiles;
  const meta = Object.values(result.metafile.outputs)[0];
  const byPackage = new Map();
  const folders = new Set();
  for (const [input, { bytesInOutput }] of Object.entries(meta.inputs)) {
    const { name, folder } = packageOf(input);
    byPackage.set(name, (byPackage.get(name) ?? 0) + bytesInOutput);
    if (folder) folders.add(folder);
  }
  return { js: output.text, byPackage, packages: packagesIn(folders) };
}

// The license files of a package: LICENSE, LICENSE.md, LICENCE.txt... in any case.
const LICENSE_FILE = /^licen[cs]e(\..+)?$/i;

/**
 * The bundled packages, read from the package.json of their folders: name,
 * version, license and license files, sorted by name. A package without a
 * license file stops the build.
 */
function packagesIn(folders) {
  const seen = new Map();
  for (const folder of folders) {
    const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    const key = `${manifest.name}@${manifest.version}`;
    if (seen.has(key)) continue;
    const licenseFiles = readdirSync(folder)
      .filter((file) => LICENSE_FILE.test(file) && statSync(join(folder, file)).isFile())
      .sort();
    if (licenseFiles.length === 0) {
      throw new Error(
        `${manifest.name} ${manifest.version} (${relative(ROOT, folder)}) has no license file (LICENSE, LICENSE.md, LICENCE...): ${LICENSES_FILE} needs the license text of every bundled package.`,
      );
    }
    seen.set(key, { name: manifest.name, version: manifest.version, license: manifest.license, folder, licenseFiles });
  }
  return [...seen.values()].sort((a, b) => (a.name === b.name ? a.version.localeCompare(b.version) : a.name < b.name ? -1 : 1));
}

/** The version and license of each bundled package, for the notice at the top of the page. */
function notice(packages) {
  const lines = packages.map(({ name, version, license }) => `  ${name} ${version} (${license})`);
  return `<!--\n  Enrow contact card. Bundled packages:\n${lines.join('\n')}\n  License texts: ${LICENSES_FILE}, shipped next to this file in the package.\n-->\n`;
}

const RULE = '='.repeat(80);

/** The license texts of the bundled packages: one section per package, each license file under its name. */
function licenses(packages) {
  const sections = packages.map(({ name, version, license, folder, licenseFiles }) => {
    const texts = licenseFiles.map((file) => `--- ${file} ---\n${readFileSync(join(folder, file), 'utf8').trim()}\n`);
    return `${RULE}\n${name} ${version} (${license})\n\n${texts.join('\n')}`;
  });
  return `Licenses of the packages bundled into ${basename(OUTPUT)}, one section per package.\n\n${sections.join('\n')}`;
}

function page(js, packages) {
  // A literal `</script` inside the script would end it early.
  const safeJs = js.trim().replace(/<\/script/gi, '<\\/script');
  const css = readFileSync(join(VIEW, 'view.css'), 'utf8').trim();
  const template = readFileSync(join(VIEW, 'view.html'), 'utf8');
  for (const mark of [CSS_MARK, JS_MARK]) {
    if (template.split(mark).length !== 2) throw new Error(`view.html must hold ${mark} exactly once`);
  }
  // Function replacements: the bundle holds `$` sequences that a string replacement would expand.
  const html = template.replace(CSS_MARK, () => css).replace(JS_MARK, () => safeJs);
  return html.replace('<!DOCTYPE html>\n', () => `<!DOCTYPE html>\n${notice(packages)}`);
}

const kib = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;

function report(label, html, byPackage) {
  const bytes = Buffer.byteLength(html);
  console.log(`${label}: ${bytes} bytes (${kib(bytes)})`);
  const rows = [...byPackage.entries()].sort((a, b) => b[1] - a[1]);
  for (const [name, size] of rows) console.log(`  ${name.padEnd(36)} ${String(size).padStart(8)} bytes  ${kib(size)}`);
  const css = Buffer.byteLength(readFileSync(join(VIEW, 'view.css'), 'utf8').trim());
  console.log(`  ${'view.css'.padEnd(36)} ${String(css).padStart(8)} bytes  ${kib(css)}`);
  return bytes;
}

const kept = await bundle(SDK_ENTRIES[KEPT_ENTRY]);
const html = page(kept.js, kept.packages);
mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, html);
writeFileSync(LICENSES, licenses(kept.packages));
report(`${relative(ROOT, OUTPUT)} (App from ${SDK_ENTRIES[KEPT_ENTRY]})`, html, kept.byPackage);
console.log(`${relative(ROOT, LICENSES)}: ${kept.packages.length} packages`);

if (process.argv.includes('--compare')) {
  const otherKey = KEPT_ENTRY === 'plain' ? 'withDeps' : 'plain';
  const other = await bundle(SDK_ENTRIES[otherKey]);
  report(`not written (App from ${SDK_ENTRIES[otherKey]})`, page(other.js, other.packages), other.byPackage);
}
