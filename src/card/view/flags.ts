/**
 * Country flags, drawn from the 3x2 set of country-flag-icons (MIT license).
 * They are SVG strings bundled into the page, so they need no request and no
 * image source in the content security policy. No emoji flags: Windows does
 * not draw them.
 */
import * as flags from 'country-flag-icons/string/3x2';

const FLAGS: Readonly<Record<string, string>> = flags;

/** The SVG of the flag of `code` (ISO 3166-1 alpha-2, upper case), if the set has one. */
export function flagSvg(code: string): string | undefined {
  if (!/^[A-Z]{2}$/.test(code)) return undefined;
  return Object.prototype.hasOwnProperty.call(FLAGS, code) ? FLAGS[code] : undefined;
}
