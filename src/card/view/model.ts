/**
 * What the contact card shows, computed from the result of
 * `show_contact_card` alone: no DOM, so it runs and is tested under Node.
 *
 * The card never says whether a number is verified, and shows no credit, no
 * balance and no photo: it holds nothing the `get_*` tools do not already
 * return.
 */
import parsePhoneNumber from 'libphonenumber-js/min';
import type { ContactCard } from '../types.js';
import { flagSvg } from './flags.js';
import { type Locale, t } from './i18n.js';

export type Theme = 'light' | 'dark';

/** One line of the card: a value, or a muted text that says why there is none. */
export type CardRow = {
  key: 'email' | 'mobile';
  label: string;
  /** The address, or the number as it is shown. */
  value?: string;
  /** Shown, muted, in place of a value. */
  empty?: string;
  badge?: { tone: 'success' | 'danger'; text: string };
  /** ISO 3166-1 alpha-2 code of a country the flag set knows. */
  flag?: string;
  /** Name of the country, in the language of the card. */
  country?: string;
};

export type CardAction = {
  key: 'copyEmail' | 'copyMobile';
  label: string;
  /** What the button copies: the address, or the number in E.164. */
  value: string;
};

export type CardView = {
  locale: Locale;
  title: string;
  /** One or two parts, shown separated by a dot. Absent: no subtitle. */
  subtitle?: string[];
  logo: {
    /** The domain to ask logos.enrow.io for. Absent: the initial only. */
    domain?: string;
    /** Shown when there is no logo, and until the logo has loaded. */
    initial: string;
  };
  rows: CardRow[];
  /** Two at most. */
  actions: CardAction[];
};

/** The rule logos.enrow.io applies to the domains it is asked for. */
const LOGO_DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** The address of the logo of `domain`, for the theme of the host. */
export function logoUrl(domain: string, theme: Theme): string {
  return theme === 'dark' ? `https://logos.enrow.io/dark/${domain}` : `https://logos.enrow.io/${domain}`;
}

/** A non-empty string, trimmed; anything else is treated as absent. */
function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The first letter or digit of `value`, in upper case. */
function firstSign(value: string | undefined): string | undefined {
  const match = value?.match(/[\p{L}\p{N}]/u);
  return match ? match[0].toUpperCase() : undefined;
}

function addressDomain(address: string | undefined): string | undefined {
  if (!address) return undefined;
  const at = address.lastIndexOf('@');
  return at === -1 ? undefined : text(address.slice(at + 1));
}

/** The number in international format, or as it came if it cannot be formatted. */
function formatNumber(raw: string): string {
  try {
    return parsePhoneNumber(raw)?.formatInternational() ?? raw;
  } catch {
    return raw;
  }
}

/** The name of the country of `code`, built when it is needed; absent if unknown. */
function countryName(code: string, locale: Locale): string | undefined {
  if (!/^[A-Z]{2}$/.test(code) || code === 'ZZ') return undefined;
  try {
    return text(new Intl.DisplayNames([locale], { type: 'region', fallback: 'none' }).of(code));
  } catch {
    return undefined;
  }
}

type Heading = Pick<CardView, 'title' | 'subtitle'>;

const head = (title: string, ...parts: (string | undefined)[]): Heading => {
  const subtitle = parts.filter((part): part is string => part !== undefined);
  return subtitle.length > 0 ? { title, subtitle } : { title };
};

function heading(card: ContactCard, locale: Locale): Heading {
  const name = text(card.name);
  const companyName = text(card.company?.name);
  const domain = text(card.company?.domain);

  if (name) {
    if (companyName && domain && !sameText(companyName, domain)) return head(name, companyName, domain);
    return head(name, companyName ?? domain);
  }

  if (card.emailSource === 'verification') {
    const email = card.email;
    const verified = email && (email.status === 'valid' || email.status === 'invalid') ? text(email.address) : undefined;
    return head(companyName ?? domain ?? addressDomain(verified) ?? t(locale, 'contact'), t(locale, 'emailVerification'));
  }

  // A domain that only repeats the name of the company is not shown twice.
  if (companyName) return head(companyName, domain && !sameText(companyName, domain) ? domain : undefined);
  return head(domain ?? t(locale, 'contact'));
}

function emailRow(card: ContactCard, locale: Locale): CardRow | undefined {
  const email = card.email;
  if (!email) return undefined;
  const label = t(locale, 'email');
  switch (email.status) {
    case 'valid':
    case 'invalid': {
      const address = text(email.address);
      if (!address) return { key: 'email', label, empty: t(locale, 'unavailable') };
      if (email.status === 'invalid') {
        return { key: 'email', label, value: address, badge: { tone: 'danger', text: t(locale, 'invalid') } };
      }
      // An address a search returned is valid, so a badge would say nothing
      // more; for a verification, the verdict is the result.
      if (card.emailSource === 'verification') {
        return { key: 'email', label, value: address, badge: { tone: 'success', text: t(locale, 'valid') } };
      }
      return { key: 'email', label, value: address };
    }
    case 'not_found':
      return { key: 'email', label, empty: t(locale, 'noEmail') };
    case 'ongoing':
      return {
        key: 'email',
        label,
        empty: t(locale, card.emailSource === 'verification' ? 'verificationRunning' : 'searchRunning'),
      };
    default:
      return { key: 'email', label, empty: t(locale, 'unavailable') };
  }
}

function mobileRow(card: ContactCard, locale: Locale): CardRow | undefined {
  const phone = card.phone;
  if (!phone) return undefined;
  const label = t(locale, 'mobile');
  switch (phone.status) {
    case 'found': {
      const raw = text(phone.number);
      if (!raw) return { key: 'mobile', label, empty: t(locale, 'unavailable') };
      const code = text(phone.country)?.toUpperCase();
      const row: CardRow = { key: 'mobile', label, value: formatNumber(raw) };
      if (code && flagSvg(code)) row.flag = code;
      const country = code ? countryName(code, locale) : undefined;
      if (country) row.country = country;
      return row;
    }
    case 'not_found':
      return { key: 'mobile', label, empty: t(locale, 'noMobile') };
    case 'ongoing':
      return { key: 'mobile', label, empty: t(locale, 'searchRunning') };
    default:
      return { key: 'mobile', label, empty: t(locale, 'unavailable') };
  }
}

/**
 * What the page shows for a result of the tool: its card, or the error text.
 * A card only for a result that is not an error and whose
 * `structuredContent` is an object of version 1.
 */
export function shownFor(result: { isError?: unknown; structuredContent?: unknown }): { kind: 'card'; card: ContactCard } | { kind: 'error' } {
  const content = result.structuredContent;
  const isCard =
    !result.isError &&
    content !== null &&
    typeof content === 'object' &&
    !Array.isArray(content) &&
    (content as { version?: unknown }).version === 1;
  return isCard ? { kind: 'card', card: content as ContactCard } : { kind: 'error' };
}

/** What the card shows for `card`, in `locale`. */
export function cardView(card: ContactCard, locale: Locale): CardView {
  const logoDomain = text(card.logoDomain);
  const rows = [emailRow(card, locale), mobileRow(card, locale)].filter((row): row is CardRow => row !== undefined);

  const actions: CardAction[] = [];
  if (card.email?.status === 'valid') {
    const address = text(card.email.address);
    if (address) actions.push({ key: 'copyEmail', label: t(locale, 'copyEmail'), value: address });
  }
  if (card.phone?.status === 'found') {
    const number = text(card.phone.number);
    if (number) actions.push({ key: 'copyMobile', label: t(locale, 'copyMobile'), value: number });
  }

  const initial =
    firstSign(text(card.company?.name)) ?? firstSign(text(card.company?.domain)) ?? firstSign(text(card.name)) ?? '?';
  return {
    locale,
    ...heading(card, locale),
    logo: logoDomain && LOGO_DOMAIN.test(logoDomain) ? { domain: logoDomain, initial } : { initial },
    rows,
    actions,
  };
}
