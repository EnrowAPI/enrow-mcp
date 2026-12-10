/**
 * What `show_contact_card` gives its page: the `structuredContent` of its
 * result. It holds nothing that the `get_*` tools do not already return for
 * the same ids, and nothing about the account (no balance, no credential).
 *
 * The server writes it (`contact.ts`), the page reads it (`view/`). A page
 * that changes what it reads takes a new resource URI, and a new `version`.
 */

/** The email line: one address at most, with what is known of it. */
export type CardEmail =
  /** Found by an email search, or verified as deliverable. */
  | { status: 'valid'; address: string }
  /** Verified as not deliverable. */
  | { status: 'invalid'; address: string }
  /** The email search ended without an address. */
  | { status: 'not_found' }
  /** The search or the verification was still running when the tool answered. */
  | { status: 'ongoing' }
  /** Its result could not be read. */
  | { status: 'unavailable' };

/** The mobile line. */
export type CardPhone =
  /** `number` is E.164 (`+33639981234`); `country` an ISO 3166-1 alpha-2 code. */
  | { status: 'found'; number: string; country?: string }
  | { status: 'not_found' }
  | { status: 'ongoing' }
  | { status: 'unavailable' };

export type ContactCard = {
  version: 1;
  /** Full name of the person, when a result gives one. */
  name?: string;
  /** The company of the person: its name, its website domain, or both. */
  company?: { name?: string; domain?: string };
  /**
   * The domain whose logo the page asks logos.enrow.io for: lowercase, never
   * the domain of a mailbox provider. Absent: the page shows an initial.
   */
  logoDomain?: string;
  /** Absent when the call named neither an email search nor a verification. */
  email?: CardEmail;
  /** Which of the two the email line comes from. */
  emailSource?: 'search' | 'verification';
  /** Absent when the call named no phone search. */
  phone?: CardPhone;
};

/** The URI of the page, and its MIME type (MCP Apps). */
export const CARD_RESOURCE_URI = 'ui://enrow/contact-card-v1.html';
export const CARD_MIME_TYPE = 'text/html;profile=mcp-app';

/** The file the build writes the page to, under `dist/`. */
export const CARD_PAGE_FILE = 'card/contact-card-v1.html';
