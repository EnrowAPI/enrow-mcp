import { readFile } from 'node:fs/promises';
import { CARD_PAGE_FILE } from './types.js';

// Where the built page may be, in this order. In the bundle, the files of
// `dist/` sit side by side and the page is in `dist/card/`; from the sources
// (run by tsx), this module is in `src/card/` and the page in `dist/card/`.
const DEFAULT_LOCATIONS: readonly URL[] = [new URL(`./${CARD_PAGE_FILE}`, import.meta.url), new URL(`../../dist/${CARD_PAGE_FILE}`, import.meta.url)];

let locations: readonly URL[] = DEFAULT_LOCATIONS;
let kept: Promise<string> | undefined;

async function loadCardPage(): Promise<string> {
  for (const location of locations) {
    try {
      return await readFile(location, 'utf8');
    } catch {
      // Not there: the next location may have it.
    }
  }
  throw new Error(`The contact card page is not built: run "npm run build", which writes dist/${CARD_PAGE_FILE}.`);
}

/**
 * The HTML of the contact card page. It is read on the first call, never when
 * the module loads (the Lambda that serves the connector loads it for every
 * call, and most never ask for the page), then kept in memory. A failure is
 * not kept: the next call reads again.
 */
export function readCardPage(): Promise<string> {
  kept ??= loadCardPage().catch((err: unknown) => {
    kept = undefined;
    throw err;
  });
  return kept;
}

/**
 * Forgets the page kept by `readCardPage` (tests). With `from`, the next
 * readings look there instead of the two default locations; without it,
 * back to the defaults.
 */
export function resetCardPage(from?: readonly URL[]): void {
  kept = undefined;
  locations = from ?? DEFAULT_LOCATIONS;
}
