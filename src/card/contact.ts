/**
 * The contact card of `show_contact_card`, built from what the Enrow API gave
 * for the ids of one call. Pure: no I/O, no timer.
 *
 * Every field of a result is optional and checked as it is read. A contact
 * who objected to the processing of their data comes back without a name, a
 * search started elsewhere (from a LinkedIn URL, for instance) may carry none
 * of the fields of `info`, and nothing here should break on a field of an
 * unexpected type.
 */
import type { CardEmail, CardPhone, ContactCard } from './types.js';

/** What one reading of a result gave, as `tool.ts` classes the answer. */
export type Read = { kind: 'done'; data: unknown } | { kind: 'ongoing' } | { kind: 'unavailable' };

/**
 * The readings of one call. A key is absent when its id was not given.
 * `companyName` is the argument the model passed, for display only.
 */
export type CardInput = { email?: Read; phone?: Read; verification?: Read; companyName?: string };

/** What the log line of a call says of its card: statuses only. */
export type CardLogFields = {
  email: CardEmail['status'] | 'none';
  phone: CardPhone['status'] | 'none';
  source: 'search' | 'verification' | 'none';
  logo: boolean;
};

// The domains of mailbox providers: an address there says nothing about the
// company of the person, and its logo would be the one of the provider.
const MAILBOX_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'hotmail.com',
  'hotmail.fr',
  'outlook.com',
  'outlook.fr',
  'yahoo.com',
  'yahoo.fr',
  'live.com',
  'live.fr',
  'aol.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'protonmail.com',
  'proton.me',
  'mail.com',
  'zoho.com',
  'yandex.com',
  'gmx.com',
  'gmx.fr',
  'free.fr',
  'orange.fr',
  'sfr.fr',
  'laposte.net',
  'wanadoo.fr',
]);

// The rule of logos.enrow.io for a domain: the page asks it for nothing else.
const LOGO_DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

// The longest string the card takes from a result: a longer one is dropped,
// so the card never shows an oversized field.
const MAX_LENGTH = 500;

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

// A string of a result without its surrounding whitespace; absent when it is
// not a string, when it is empty, or when it is longer than MAX_LENGTH.
function readText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text && text.length <= MAX_LENGTH ? text : undefined;
}

function readDomain(value: unknown): string | undefined {
  return readText(value)?.toLowerCase();
}

// The body of a finished reading. A finished reading whose body is not an
// object holds nothing readable: its qualification is unknown.
function finished(read: Read | undefined): Record<string, unknown> | undefined {
  return read?.kind === 'done' ? (asObject(read.data) ?? {}) : undefined;
}

function domainOfAddress(address: string): string | undefined {
  const at = address.lastIndexOf('@');
  return at === -1 ? undefined : address.slice(at + 1).toLowerCase() || undefined;
}

// Two addresses are the same when they differ only by case or whitespace.
function sameAddress(a: string, b: string): boolean {
  const normalize = (address: string) => address.replace(/\s+/g, '').toLowerCase();
  return normalize(a) === normalize(b);
}

// The address a finished email search returned, if it returned one.
function foundAddress(search: Read | undefined): string | undefined {
  const searched = finished(search);
  return searched?.qualification === 'valid' ? readText(searched.email) : undefined;
}

// The address of a finished verification and its verdict, when it has both.
function verifiedAddress(verification: Read | undefined): { status: 'valid' | 'invalid'; address: string } | undefined {
  const checked = finished(verification);
  const address = readText(checked?.email);
  const verdict = checked?.qualification;
  return address && (verdict === 'valid' || verdict === 'invalid') ? { status: verdict, address } : undefined;
}

function emailLine(search: Read | undefined, verification: Read | undefined): { email: CardEmail; source: 'search' | 'verification' } | undefined {
  if (!search && !verification) return undefined;

  const found = foundAddress(search);
  const verified = verifiedAddress(verification);

  // An address found by the search keeps the verdict of a verification of
  // that same address; any other verification does not speak for it.
  if (found) {
    const status = verified && sameAddress(verified.address, found) ? verified.status : 'valid';
    return { email: { status, address: found }, source: 'search' };
  }
  // A search still running may yet find an address: it speaks before a
  // finished verification.
  if (search?.kind === 'ongoing') return { email: { status: 'ongoing' }, source: 'search' };
  if (verified) return { email: { status: verified.status, address: verified.address }, source: 'verification' };
  if (verification?.kind === 'ongoing') return { email: { status: 'ongoing' }, source: 'verification' };

  const source = search ? 'search' : 'verification';
  // `invalid` is the answer of a search that found no address (binary
  // system). A `valid` whose address cannot be read is not shown as "none
  // found": the search did find one, the card just cannot show it.
  if (finished(search)?.qualification === 'invalid') return { email: { status: 'not_found' }, source };
  return { email: { status: 'unavailable' }, source };
}

// The mobile line. Whether the number was checked (`mobile_verified`) is
// never copied: the card says nothing about it, either way.
function phoneLine(read: Read | undefined): CardPhone | undefined {
  if (!read) return undefined;
  if (read.kind !== 'done') return { status: read.kind };
  const data = asObject(read.data) ?? {};
  if (data.qualification === 'not_found') return { status: 'not_found' };
  const number = readText(data.number);
  if (data.qualification === 'found' && number) {
    const country = readText(data.country);
    return /^[a-z]{2}$/i.test(country ?? '') ? { status: 'found', number, country: country!.toUpperCase() } : { status: 'found', number };
  }
  // A `found` without a number, or a qualification this server does not know.
  return { status: 'unavailable' };
}

// The first name and the last name of a result, those of them it gives.
function joinedName(source: Record<string, unknown> | undefined): string | undefined {
  if (!source) return undefined;
  const parts = [readText(source.firstname), readText(source.lastname)].filter((part) => part !== undefined);
  return parts.length ? readText(parts.join(' ')) : undefined;
}

/** Builds the card of one call from the readings of its ids. */
export function buildContactCard(input: CardInput): ContactCard {
  const info = asObject(finished(input.email)?.info);
  const params = asObject(finished(input.phone)?.params);
  const line = emailLine(input.email, input.verification);
  const phone = phoneLine(input.phone);

  const address = line && 'address' in line.email ? line.email.address : undefined;
  const addressDomain = address ? domainOfAddress(address) : undefined;
  const companyAddressDomain = addressDomain && !MAILBOX_DOMAINS.has(addressDomain) ? addressDomain : undefined;

  const name = readText(info?.fullname) ?? joinedName(info) ?? joinedName(params);
  const companyName = readText(info?.company_name) ?? readText(input.companyName) ?? readText(params?.company_name);
  const companyDomain = readDomain(info?.company_domain) ?? readDomain(params?.company_domain) ?? companyAddressDomain;
  const logoDomain = [addressDomain, readDomain(info?.company_domain), readDomain(params?.company_domain)].find(
    (domain) => domain !== undefined && LOGO_DOMAIN.test(domain) && !MAILBOX_DOMAINS.has(domain),
  );

  const card: ContactCard = { version: 1 };
  if (name) card.name = name;
  if (companyName || companyDomain) {
    card.company = {};
    if (companyName) card.company.name = companyName;
    if (companyDomain) card.company.domain = companyDomain;
  }
  if (logoDomain) card.logoDomain = logoDomain;
  if (line) {
    card.email = line.email;
    card.emailSource = line.source;
  }
  if (phone) card.phone = phone;
  return card;
}

// The words of a name, to compare two names: lowercase, without accents,
// split on anything that is neither a letter nor a digit.
function nameWords(name: string | undefined): string[] {
  if (!name) return [];
  return name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
}

// One side of a comparison of names: all the words of the name, and those of
// the last name (all the words of the name when the last name is unknown).
type NameSide = { all: string[]; family: string[] };

function nameSide(name: string | undefined, lastname: string | undefined): NameSide | undefined {
  const all = nameWords(name);
  if (all.length === 0) return undefined;
  const family = nameWords(lastname);
  return { all, family: family.length > 0 ? family : all };
}

// The same person when a word of the last name of one side is among the
// words of the other, either way: tolerant of case, accents, double last
// names, and first and last names swapped.
function samePerson(a: NameSide, b: NameSide): boolean {
  return a.family.some((word) => b.all.includes(word)) || b.family.some((word) => a.all.includes(word));
}

// Two domains are the same when they are equal, or when one is a subdomain of the other.
function sameDomain(a: string, b: string): boolean {
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/**
 * Whether the finished readings of one call cannot make one card, and why:
 * two names that do not match, an address found and a verification of
 * another address, or a search that found no address at one company and a
 * verification of an address at another. A card shows one person and one
 * address, so the tool refuses these rather than show a line under the wrong
 * name. A side that says nothing (no name, no domain, a reading not
 * finished) is never an error.
 */
export function mixedResults(input: CardInput): 'names' | 'addresses' | 'domains' | undefined {
  const searched = finished(input.email);
  const info = asObject(searched?.info);
  const params = asObject(finished(input.phone)?.params);
  const searchName = nameSide(readText(info?.fullname) ?? joinedName(info), readText(info?.lastname));
  const phoneName = nameSide(joinedName(params), readText(params?.lastname));
  if (searchName && phoneName && !samePerson(searchName, phoneName)) return 'names';

  const found = foundAddress(input.email);
  const verified = verifiedAddress(input.verification);
  if (found && verified && !sameAddress(found, verified.address)) return 'addresses';

  const companyDomain = readDomain(info?.company_domain);
  const verifiedDomain = verified ? domainOfAddress(verified.address) : undefined;
  if (searched?.qualification === 'invalid' && companyDomain && verifiedDomain && !sameDomain(companyDomain, verifiedDomain)) {
    return 'domains';
  }
  return undefined;
}

const STILL_PROCESSING = 'still processing';
const UNREADABLE = 'could not be read';

function emailSentence(email: CardEmail, source: ContactCard['emailSource']): string {
  switch (email.status) {
    case 'valid':
      // As on the card: an address a search returned is valid, and only a
      // verification says it, its verdict being its result.
      return source === 'verification' ? `Email: ${email.address} (valid).` : `Email: ${email.address}.`;
    case 'invalid':
      return `Email: ${email.address} (invalid).`;
    case 'not_found':
      return 'Email: none found.';
    case 'ongoing':
      return `Email: ${STILL_PROCESSING}.`;
    case 'unavailable':
      return `Email: ${UNREADABLE}.`;
  }
}

function phoneSentence(phone: CardPhone): string {
  switch (phone.status) {
    case 'found':
      return phone.country ? `Mobile: ${phone.number} (${phone.country}).` : `Mobile: ${phone.number}.`;
    case 'not_found':
      return 'Mobile: none found.';
    case 'ongoing':
      return `Mobile: ${STILL_PROCESSING}.`;
    case 'unavailable':
      return `Mobile: ${UNREADABLE}.`;
  }
}

const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// The first sentence of the text, by the rule of the title of the card
// (`heading` of view/model.ts): a domain that repeats the company name is not
// said twice, and a card with a name is a contact card, whatever its lines.
function headingSentence(card: ContactCard): string {
  const companyName = card.company?.name;
  const domain = card.company?.domain;
  const otherDomain = companyName && domain && !sameText(companyName, domain) ? domain : undefined;

  if (card.name) {
    const company = otherDomain ? `${companyName}, ${otherDomain}` : (companyName ?? domain);
    return `Contact card for ${card.name}${company ? ` (${company})` : ''}.`;
  }

  if (card.emailSource === 'verification') {
    const email = card.email;
    const address = email && (email.status === 'valid' || email.status === 'invalid') ? email.address : undefined;
    const at = address ? address.lastIndexOf('@') : -1;
    const addressDomain = address && at !== -1 ? address.slice(at + 1).trim() || undefined : undefined;
    const subject = companyName ?? domain ?? addressDomain;
    return subject ? `Email verification for ${subject}.` : 'Email verification.';
  }

  if (companyName) return `Contact card for ${companyName}${otherDomain ? ` (${otherDomain})` : ''}.`;
  return domain ? `Contact card for ${domain}.` : 'Contact card.';
}

/**
 * The text of the result, for the model and for a client that cannot show
 * the card: exactly what the card shows, nothing more.
 */
export function cardText(card: ContactCard): string {
  const sentences = [headingSentence(card)];
  if (card.email) sentences.push(emailSentence(card.email, card.emailSource));
  if (card.phone) sentences.push(phoneSentence(card.phone));
  if (card.email?.status === 'ongoing' || card.phone?.status === 'ongoing') {
    sentences.push('Call show_contact_card again with the same ids in a few seconds.');
  }
  return sentences.join(' ');
}

/**
 * What the log line of a call says of its card: the status of each line, its
 * source and whether it has a logo. Never a name, an address, a domain, a
 * number or an id. `given` names the ids of the call (its keys, as in
 * `CardInput`): a line whose id was not given is `none`.
 */
export function cardLogFields(card: ContactCard, given: { email?: unknown; phone?: unknown; verification?: unknown }): CardLogFields {
  return {
    email: given.email !== undefined || given.verification !== undefined ? (card.email?.status ?? 'unavailable') : 'none',
    phone: given.phone !== undefined ? (card.phone?.status ?? 'unavailable') : 'none',
    source: card.emailSource ?? 'none',
    logo: card.logoDomain !== undefined,
  };
}
