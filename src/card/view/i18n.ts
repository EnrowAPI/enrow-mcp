/**
 * The words of the contact card, in the two languages it speaks. English is
 * the default; French when the host says its language is French.
 */

export type Locale = 'en' | 'fr';

export type TextKey =
  | 'email'
  | 'mobile'
  | 'valid'
  | 'invalid'
  | 'noEmail'
  | 'noMobile'
  | 'searchRunning'
  | 'verificationRunning'
  | 'unavailable'
  | 'emailVerification'
  | 'copyEmail'
  | 'copyMobile'
  | 'copied'
  | 'contact'
  | 'error';

const TEXTS: Record<Locale, Record<TextKey, string>> = {
  en: {
    email: 'Email',
    mobile: 'Mobile',
    valid: 'Valid',
    invalid: 'Invalid',
    noEmail: 'No email found',
    noMobile: 'No mobile found',
    searchRunning: 'Search still running',
    verificationRunning: 'Verification still running',
    unavailable: 'Result unavailable',
    emailVerification: 'Email verification',
    copyEmail: 'Copy email',
    copyMobile: 'Copy mobile',
    copied: 'Copied',
    contact: 'Contact',
    error: 'This result could not be displayed.',
  },
  fr: {
    email: 'Email',
    mobile: 'Mobile',
    valid: 'Valide',
    invalid: 'Invalide',
    noEmail: 'Aucun email trouvé',
    noMobile: 'Aucun mobile trouvé',
    searchRunning: 'Recherche toujours en cours',
    verificationRunning: 'Vérification toujours en cours',
    unavailable: 'Résultat indisponible',
    emailVerification: "Vérification d'un email",
    copyEmail: "Copier l'email",
    copyMobile: 'Copier le mobile',
    copied: 'Copié',
    contact: 'Contact',
    error: "Ce résultat n'a pas pu être affiché.",
  },
};

/** The text of `key` in `locale`. */
export function t(locale: Locale, key: TextKey): string {
  return TEXTS[locale][key];
}

/** French when the language of the host starts with `fr` (any case), English otherwise. */
export function localeOf(hostLocale: string | undefined): Locale {
  return typeof hostLocale === 'string' && hostLocale.trim().toLowerCase().startsWith('fr') ? 'fr' : 'en';
}
