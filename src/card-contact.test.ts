import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildContactCard, cardLogFields, cardText, mixedResults, type CardInput, type Read } from './card/contact.js';
import type { ContactCard } from './card/types.js';
import { cardView } from './card/view/model.js';

// Fictional people only.
const INES = 'ines.garnier@netflix.com';
const NUMBER = '+33639981234';

const done = (data: unknown): Read => ({ kind: 'done', data });
const ONGOING: Read = { kind: 'ongoing' };
const UNAVAILABLE: Read = { kind: 'unavailable' };

// What the Enrow API answers, as the tool hands it over.
const emailFound = (email = INES, info: unknown = { fullname: 'Inès Garnier', firstname: 'Inès', lastname: 'Garnier', company_domain: 'netflix.com' }) =>
  done({ email, qualification: 'valid', info, credits_used: 1 });
const emailNotFound = (info: unknown = { fullname: 'Inès Garnier', firstname: 'Inès', lastname: 'Garnier', company_domain: 'netflix.com' }) =>
  done({ qualification: 'invalid', info, credits_used: 1 });
// A contact who objected to the processing of their data.
const EMAIL_OBJECTED = done({ credits_used: 1, qualification: 'invalid' });
const verification = (email: string, qualification: string) => done({ email, qualification });
const phoneFound = (more: Record<string, unknown> = {}) =>
  done({ qualification: 'found', number: NUMBER, country: 'FR', params: { firstname: 'Inès', lastname: 'Garnier', company_domain: 'netflix.com' }, ...more });
const PHONE_OBJECTED = done({ qualification: 'not_found' });

const LONG = 'x'.repeat(10_000);

// ── The email line ──

test('an address found by the search is valid, with the search as its source', () => {
  assert.deepEqual(buildContactCard({ email: emailFound() }), {
    version: 1,
    name: 'Inès Garnier',
    company: { domain: 'netflix.com' },
    logoDomain: 'netflix.com',
    email: { status: 'valid', address: INES },
    emailSource: 'search',
  });
});

test('an address found by the search takes the verdict of a verification of the same address, whatever its case and spaces', () => {
  for (const verdict of ['invalid', 'valid'] as const) {
    const card = buildContactCard({ email: emailFound(), verification: verification(' Ines.Garnier@NETFLIX.com ', verdict) });
    assert.deepEqual(card.email, { status: verdict, address: INES }, verdict);
    assert.equal(card.emailSource, 'search');
  }
});

test('a verification of another address does not speak for the address found', () => {
  const card = buildContactCard({ email: emailFound(), verification: verification('i.garnier@netflix.com', 'invalid') });
  assert.deepEqual(card.email, { status: 'valid', address: INES });
  assert.equal(card.emailSource, 'search');
});

test('an address found by the search stays valid while its verification runs or cannot be read', () => {
  for (const pending of [ONGOING, UNAVAILABLE, verification(INES, 'unknown'), done(null)]) {
    const card = buildContactCard({ email: emailFound(), verification: pending });
    assert.deepEqual(card.email, { status: 'valid', address: INES }, JSON.stringify(pending));
    assert.equal(card.emailSource, 'search');
  }
});

test('a search without an address gives way to a finished verification', () => {
  for (const verdict of ['valid', 'invalid'] as const) {
    const card = buildContactCard({ email: emailNotFound(), verification: verification(INES, verdict) });
    assert.deepEqual(card.email, { status: verdict, address: INES }, verdict);
    assert.equal(card.emailSource, 'verification');
  }
  // A verification alone, too.
  const alone = buildContactCard({ verification: verification(INES, 'invalid') });
  assert.deepEqual(alone, {
    version: 1,
    company: { domain: 'netflix.com' },
    logoDomain: 'netflix.com',
    email: { status: 'invalid', address: INES },
    emailSource: 'verification',
  });
});

test('a search still running speaks before a finished verification: it may yet find an address', () => {
  for (const verdict of ['valid', 'invalid'] as const) {
    const card = buildContactCard({ email: ONGOING, verification: verification(INES, verdict) });
    assert.deepEqual(card.email, { status: 'ongoing' }, verdict);
    assert.equal(card.emailSource, 'search', verdict);
  }
});

test('a verification still running is named as the source once the search has ended without an address', () => {
  for (const search of [emailNotFound(), EMAIL_OBJECTED, UNAVAILABLE, done({ email: INES, qualification: 'catch_all' })]) {
    const card = buildContactCard({ email: search, verification: ONGOING });
    assert.deepEqual(card.email, { status: 'ongoing' }, JSON.stringify(search));
    assert.equal(card.emailSource, 'verification', JSON.stringify(search));
  }
});

test('the page says which of the two is still running', () => {
  const label = (input: CardInput, locale: 'en' | 'fr') => cardView(buildContactCard(input), locale).rows.find((row) => row.key === 'email')?.empty;
  // A search still running, a verification finished.
  const searching: CardInput = { email: ONGOING, verification: verification(INES, 'valid') };
  assert.equal(label(searching, 'en'), 'Search still running');
  assert.equal(label(searching, 'fr'), 'Recherche toujours en cours');
  // A search ended without an address, a verification still running.
  const verifying: CardInput = { email: emailNotFound(), verification: ONGOING };
  assert.equal(label(verifying, 'en'), 'Verification still running');
  assert.equal(label(verifying, 'fr'), 'Vérification toujours en cours');
});

test('without an address: ongoing first, then not found, then unavailable, the search named as source when it was given', () => {
  const cases: [CardInput, ContactCard['email'], ContactCard['emailSource']][] = [
    [{ email: ONGOING }, { status: 'ongoing' }, 'search'],
    [{ verification: ONGOING }, { status: 'ongoing' }, 'verification'],
    [{ email: ONGOING, verification: UNAVAILABLE }, { status: 'ongoing' }, 'search'],
    [{ email: ONGOING, verification: ONGOING }, { status: 'ongoing' }, 'search'],
    [{ email: emailNotFound(), verification: ONGOING }, { status: 'ongoing' }, 'verification'],
    [{ email: UNAVAILABLE, verification: ONGOING }, { status: 'ongoing' }, 'verification'],
    [{ email: emailNotFound() }, { status: 'not_found' }, 'search'],
    [{ email: emailNotFound(), verification: UNAVAILABLE }, { status: 'not_found' }, 'search'],
    [{ email: EMAIL_OBJECTED }, { status: 'not_found' }, 'search'],
    [{ email: UNAVAILABLE }, { status: 'unavailable' }, 'search'],
    [{ verification: UNAVAILABLE }, { status: 'unavailable' }, 'verification'],
    [{ email: UNAVAILABLE, verification: UNAVAILABLE }, { status: 'unavailable' }, 'search'],
  ];
  for (const [input, email, source] of cases) {
    const card = buildContactCard(input);
    assert.deepEqual(card.email, email, JSON.stringify(input));
    assert.equal(card.emailSource, source, JSON.stringify(input));
  }
});

test('a finished qualification this server does not know is unavailable, as is a valid result without a readable address', () => {
  const cases: CardInput[] = [
    { email: done({ email: INES, qualification: 'catch_all' }) },
    { email: done({ qualification: 'valid' }) },
    { email: done({ email: '', qualification: 'valid' }) },
    { email: done({ email: 42, qualification: 'valid' }) },
    { email: done({ email: LONG, qualification: 'valid' }) },
    { email: done({}) },
    { email: done('not an object') },
    { verification: verification(INES, 'risky') },
    { verification: done({ qualification: 'valid' }) },
    { verification: done({ email: LONG, qualification: 'valid' }) },
  ];
  for (const input of cases) {
    assert.deepEqual(buildContactCard(input).email, { status: 'unavailable' }, JSON.stringify(input).slice(0, 120));
  }
});

test('no email line when the call names neither an email search nor a verification', () => {
  const card = buildContactCard({ phone: phoneFound() });
  assert.equal('email' in card, false);
  assert.equal('emailSource' in card, false);
});

// ── Defensive reading ──

test('a result without info, or with fields of another type, gives what it can and never throws', () => {
  assert.deepEqual(buildContactCard({ email: done({ email: INES, qualification: 'valid' }) }), {
    version: 1,
    company: { domain: 'netflix.com' },
    logoDomain: 'netflix.com',
    email: { status: 'valid', address: INES },
    emailSource: 'search',
  });
  for (const info of ['Inès Garnier', ['Inès Garnier'], null, 42, { fullname: 42, firstname: ['Inès'], lastname: { last: 'Garnier' }, company_domain: 7, company_name: true }]) {
    const card = buildContactCard({ email: emailFound(INES, info) });
    assert.deepEqual(
      card,
      { version: 1, company: { domain: 'netflix.com' }, logoDomain: 'netflix.com', email: { status: 'valid', address: INES }, emailSource: 'search' },
      JSON.stringify(info),
    );
  }
  const phone = buildContactCard({ phone: done({ qualification: 'found', number: 33639981234, country: 33, params: 'Inès Garnier' }) });
  assert.deepEqual(phone, { version: 1, phone: { status: 'unavailable' } });
});

test('a string longer than 500 characters is dropped', () => {
  const card = buildContactCard({
    email: emailFound(INES, { fullname: LONG, firstname: 'Inès', lastname: 'Garnier', company_domain: LONG, company_name: LONG }),
    companyName: LONG,
  });
  assert.equal(card.name, 'Inès Garnier');
  assert.deepEqual(card.company, { domain: 'netflix.com' });
  assert.equal(JSON.stringify(card).includes('xxxxx'), false);
  assert.deepEqual(buildContactCard({ phone: phoneFound({ number: LONG }) }).phone, { status: 'unavailable' });
  // 500 is still shown.
  const name = 'y'.repeat(500);
  assert.equal(buildContactCard({ email: emailFound(INES, { fullname: name }) }).name, name);
});

// ── The name ──

test('the name comes from fullname, then the first and last names of the email search, then those of the phone search', () => {
  const cases: [CardInput, string | undefined][] = [
    [{ email: emailFound(INES, { fullname: '  Inès Garnier ', firstname: 'Maya', lastname: 'Lindgren' }), phone: phoneFound() }, 'Inès Garnier'],
    [{ email: emailFound(INES, { fullname: '   ', firstname: ' Inès ', lastname: 'Garnier ' }) }, 'Inès Garnier'],
    [{ email: emailFound(INES, { firstname: 'Inès' }) }, 'Inès'],
    [{ email: emailFound(INES, { lastname: 'Garnier' }) }, 'Garnier'],
    [{ email: emailFound(INES, {}), phone: done({ qualification: 'found', number: NUMBER, params: { firstname: 'Inès', lastname: 'Garnier' } }) }, 'Inès Garnier'],
    [{ email: EMAIL_OBJECTED, phone: phoneFound() }, 'Inès Garnier'],
    [{ phone: phoneFound() }, 'Inès Garnier'],
    [{ phone: done({ qualification: 'found', number: NUMBER, params: { linkedin_url: 'https://www.linkedin.com/in/test-profile-0001' } }) }, undefined],
    [{ email: emailFound(INES, { fullname: '', firstname: '', lastname: ' ' }) }, undefined],
    [{ email: EMAIL_OBJECTED }, undefined],
    // A search still running gives no name, even with a body.
    [{ email: ONGOING, phone: UNAVAILABLE }, undefined],
  ];
  for (const [input, name] of cases) {
    assert.equal(buildContactCard(input).name, name, JSON.stringify(input));
  }
});

// ── The company ──

test('the company name comes from the email search, then the argument of the tool, then the phone search', () => {
  const withName = (company_name: unknown) => ({ fullname: 'Inès Garnier', company_domain: 'netflix.com', company_name });
  const phoneWith = (company_name: string) => done({ qualification: 'found', number: NUMBER, params: { company_name } });
  const cases: [CardInput, string | undefined][] = [
    [{ email: emailFound(INES, withName('Netflix, Inc.')), companyName: 'Netflix', phone: phoneWith('Netflix France') }, 'Netflix, Inc.'],
    [{ email: emailFound(INES, withName(undefined)), companyName: ' Netflix ', phone: phoneWith('Netflix France') }, 'Netflix'],
    [{ email: emailFound(INES, withName('')), companyName: '', phone: phoneWith('Netflix France') }, 'Netflix France'],
    [{ email: emailFound(INES, withName(undefined)) }, undefined],
  ];
  for (const [input, name] of cases) {
    assert.equal(buildContactCard(input).company?.name, name, JSON.stringify(input));
  }
});

test('the company domain comes from the email search, then the phone search, then the address unless it is a mailbox, in lowercase', () => {
  const cases: [CardInput, ContactCard['company']][] = [
    [{ email: emailFound(INES, { company_domain: 'Netflix.COM' }), phone: done({ qualification: 'found', number: NUMBER, params: { company_domain: 'nvidia.com' } }) }, { domain: 'netflix.com' }],
    [{ email: emailFound(INES, {}), phone: done({ qualification: 'found', number: NUMBER, params: { company_domain: 'NVIDIA.com' } }) }, { domain: 'nvidia.com' }],
    [{ email: emailFound('Lotte.Kuipers@Shell.com', {}) }, { domain: 'shell.com' }],
    [{ verification: verification('maya.lindgren@nvidia.com', 'invalid') }, { domain: 'nvidia.com' }],
    [{ email: emailFound('ines-garnier-test-0001@gmail.com', {}) }, undefined],
    [{ email: emailFound('ines-garnier-test-0001@gmail.com', {}), companyName: 'Netflix' }, { name: 'Netflix' }],
    [{ email: emailNotFound({}) }, undefined],
    [{ phone: PHONE_OBJECTED }, undefined],
  ];
  for (const [input, company] of cases) {
    const card = buildContactCard(input);
    if (company === undefined) assert.equal('company' in card, false, JSON.stringify(input));
    else assert.deepEqual(card.company, company, JSON.stringify(input));
  }
});

// ── The logo ──

test('the logo domain is the one of the address, else the company domain of the email search, else of the phone search', () => {
  const phoneDomain = (company_domain: string) => done({ qualification: 'found', number: NUMBER, params: { company_domain } });
  const cases: [CardInput, string | undefined][] = [
    [{ email: emailFound('lotte.kuipers@shell.com', { company_domain: 'netflix.com' }) }, 'shell.com'],
    [{ email: emailFound('Lotte.Kuipers@SHELL.COM', {}) }, 'shell.com'],
    [{ verification: verification('maya.lindgren@nvidia.com', 'invalid') }, 'nvidia.com'],
    // A mailbox gives way to the company domain, never its own logo.
    [{ email: emailFound('ines-garnier-test-0001@gmail.com', { company_domain: 'netflix.com' }) }, 'netflix.com'],
    [{ email: emailFound('ines-garnier-test-0001@proton.me', {}), phone: phoneDomain('netflix.com') }, 'netflix.com'],
    [{ email: emailFound('ines-garnier-test-0001@gmail.com', {}) }, undefined],
    [{ email: emailNotFound({ company_domain: 'NETFLIX.com' }) }, 'netflix.com'],
    [{ email: emailNotFound({}), phone: phoneDomain('Nvidia.com') }, 'nvidia.com'],
    // A domain that logos.enrow.io would refuse is skipped.
    [{ email: emailNotFound({ company_domain: 'netflix' }), phone: phoneDomain('nvidia.com') }, 'nvidia.com'],
    [{ email: emailNotFound({ company_domain: 'netflix.com/jobs' }) }, undefined],
    [{ email: emailNotFound({ company_domain: 'net flix.com' }) }, undefined],
    [{ email: emailNotFound({ company_domain: 'https://netflix.com' }) }, undefined],
    [{ email: emailNotFound({ company_domain: 'gmail.com' }) }, undefined],
    [{ email: emailFound('ines.garnier@netflix..com', {}) }, undefined],
    [{ phone: phoneFound({ params: {} }) }, undefined],
  ];
  for (const [input, logoDomain] of cases) {
    assert.equal(buildContactCard(input).logoDomain, logoDomain, JSON.stringify(input));
  }
});

// ── The mobile line ──

test('the mobile line: found only with a number, the country only as two letters, in uppercase', () => {
  const cases: [Read, ContactCard['phone']][] = [
    [phoneFound(), { status: 'found', number: NUMBER, country: 'FR' }],
    [phoneFound({ country: 'fr' }), { status: 'found', number: NUMBER, country: 'FR' }],
    [phoneFound({ country: ' fR ' }), { status: 'found', number: NUMBER, country: 'FR' }],
    [phoneFound({ country: 'FRA' }), { status: 'found', number: NUMBER }],
    [phoneFound({ country: 'F' }), { status: 'found', number: NUMBER }],
    [phoneFound({ country: '33' }), { status: 'found', number: NUMBER }],
    [phoneFound({ country: undefined }), { status: 'found', number: NUMBER }],
    [phoneFound({ number: ` ${NUMBER} ` }), { status: 'found', number: NUMBER, country: 'FR' }],
    [phoneFound({ number: undefined }), { status: 'unavailable' }],
    [phoneFound({ number: '' }), { status: 'unavailable' }],
    [done({ qualification: 'not_found', params: { firstname: 'Inès', lastname: 'Garnier' } }), { status: 'not_found' }],
    [PHONE_OBJECTED, { status: 'not_found' }],
    [ONGOING, { status: 'ongoing' }],
    [UNAVAILABLE, { status: 'unavailable' }],
    [done({ qualification: 'landline', number: NUMBER }), { status: 'unavailable' }],
    [done([]), { status: 'unavailable' }],
  ];
  for (const [read, phone] of cases) {
    assert.deepEqual(buildContactCard({ phone: read }).phone, phone, JSON.stringify(read));
  }
});

test('whether the number was checked is never copied', () => {
  for (const mobile_verified of [true, false]) {
    const card = buildContactCard({ email: emailFound(), phone: phoneFound({ mobile_verified }) });
    assert.deepEqual(card.phone, { status: 'found', number: NUMBER, country: 'FR' });
    assert.equal(JSON.stringify(card).includes('verified'), false);
    assert.equal(cardText(card).includes('verified'), false);
  }
});

// ── cardText ──

test('cardText says exactly what the card shows', () => {
  const cases: [CardInput, string][] = [
    [
      { email: emailFound(), phone: phoneFound(), companyName: 'Netflix' },
      'Contact card for Inès Garnier (Netflix, netflix.com). Email: ines.garnier@netflix.com. Mobile: +33639981234 (FR).',
    ],
    [
      {
        email: emailFound('maya.lindgren@nvidia.com', { fullname: 'Maya Lindgren', company_domain: 'nvidia.com' }),
        phone: done({ qualification: 'not_found', params: { firstname: 'Maya', lastname: 'Lindgren', company_domain: 'nvidia.com' } }),
      },
      'Contact card for Maya Lindgren (nvidia.com). Email: maya.lindgren@nvidia.com. Mobile: none found.',
    ],
    [{ verification: verification(INES, 'invalid') }, 'Email verification for netflix.com. Email: ines.garnier@netflix.com (invalid).'],
    [{ verification: verification(INES, 'valid'), companyName: 'Netflix' }, 'Email verification for Netflix. Email: ines.garnier@netflix.com (valid).'],
    [
      { email: emailFound(), verification: verification(INES, 'invalid') },
      'Contact card for Inès Garnier (netflix.com). Email: ines.garnier@netflix.com (invalid).',
    ],
    [
      { email: emailNotFound({ fullname: 'Lotte Kuipers', company_domain: 'shell.com', company_name: 'Shell' }) },
      'Contact card for Lotte Kuipers (Shell, shell.com). Email: none found.',
    ],
    [{ email: EMAIL_OBJECTED }, 'Contact card. Email: none found.'],
    [{ email: EMAIL_OBJECTED, companyName: 'Netflix' }, 'Contact card for Netflix. Email: none found.'],
    [
      { email: ONGOING, phone: phoneFound() },
      'Contact card for Inès Garnier (netflix.com). Email: still processing. Mobile: +33639981234 (FR). Call show_contact_card again with the same ids in a few seconds.',
    ],
    [
      { email: emailFound(), phone: ONGOING },
      'Contact card for Inès Garnier (netflix.com). Email: ines.garnier@netflix.com. Mobile: still processing. Call show_contact_card again with the same ids in a few seconds.',
    ],
    [{ verification: ONGOING }, 'Email verification. Email: still processing. Call show_contact_card again with the same ids in a few seconds.'],
    [
      { email: UNAVAILABLE, phone: phoneFound({ country: 'FRA' }) },
      'Contact card for Inès Garnier (netflix.com). Email: could not be read. Mobile: +33639981234.',
    ],
    [{ email: emailFound(), phone: UNAVAILABLE }, 'Contact card for Inès Garnier (netflix.com). Email: ines.garnier@netflix.com. Mobile: could not be read.'],
    [{ phone: done({ qualification: 'found', number: NUMBER, country: 'FR', params: { linkedin_url: 'https://www.linkedin.com/in/test-profile-0001' } }) }, 'Contact card. Mobile: +33639981234 (FR).'],
    [{ phone: PHONE_OBJECTED }, 'Contact card. Mobile: none found.'],
  ];
  for (const [input, text] of cases) {
    assert.equal(cardText(buildContactCard(input)), text, JSON.stringify(input));
  }
});

test('cardText says "(valid)" only for a verification, as the card shows its badge only then; "(invalid)" always', () => {
  const cases: [CardInput, string][] = [
    // Found by the search: valid, nothing more to say.
    [{ email: emailFound() }, 'Email: ines.garnier@netflix.com.'],
    // Found by the search, and verified valid: the search is still the source.
    [{ email: emailFound(), verification: verification(INES, 'valid') }, 'Email: ines.garnier@netflix.com.'],
    // Verified valid: the verdict is the result.
    [{ email: emailNotFound(), verification: verification(INES, 'valid') }, 'Email: ines.garnier@netflix.com (valid).'],
    [{ verification: verification(INES, 'valid') }, 'Email: ines.garnier@netflix.com (valid).'],
    // Invalid, whatever the source.
    [{ email: emailFound(), verification: verification(INES, 'invalid') }, 'Email: ines.garnier@netflix.com (invalid).'],
    [{ verification: verification(INES, 'invalid') }, 'Email: ines.garnier@netflix.com (invalid).'],
  ];
  for (const [input, sentence] of cases) {
    const text = cardText(buildContactCard(input));
    assert.ok(text.includes(` ${sentence}`), `${text} / ${sentence}`);
  }
});

test('the heading of cardText follows the title of the card', () => {
  const card = (more: Partial<ContactCard>): ContactCard => ({ version: 1, ...more });
  const verified: Partial<ContactCard> = { emailSource: 'verification', email: { status: 'valid', address: INES } };
  const cases: [ContactCard, string][] = [
    // A name: always a contact card, then the company once.
    [card({ name: 'Inès Garnier', company: { name: 'Netflix', domain: 'netflix.com' } }), 'Contact card for Inès Garnier (Netflix, netflix.com).'],
    [card({ name: 'Inès Garnier', company: { name: 'netflix.com', domain: 'netflix.com' } }), 'Contact card for Inès Garnier (netflix.com).'],
    [card({ name: 'Inès Garnier', company: { name: 'Netflix.COM', domain: 'netflix.com' } }), 'Contact card for Inès Garnier (Netflix.COM).'],
    [card({ name: 'Inès Garnier', company: { name: 'Netflix' } }), 'Contact card for Inès Garnier (Netflix).'],
    [card({ name: 'Inès Garnier', company: { domain: 'netflix.com' } }), 'Contact card for Inès Garnier (netflix.com).'],
    [card({ name: 'Inès Garnier' }), 'Contact card for Inès Garnier.'],
    [card({ name: 'Inès Garnier', company: { domain: 'netflix.com' }, ...verified }), 'Contact card for Inès Garnier (netflix.com).'],
    // No name, a verification: the company name, its domain, the domain of the address, or nothing; a mobile changes nothing.
    [card({ company: { name: 'Netflix', domain: 'netflix.com' }, ...verified }), 'Email verification for Netflix.'],
    [card({ company: { domain: 'netflix.com' }, ...verified }), 'Email verification for netflix.com.'],
    [card({ company: { domain: 'netflix.com' }, ...verified, phone: { status: 'found', number: NUMBER, country: 'FR' } }), 'Email verification for netflix.com.'],
    [card({ emailSource: 'verification', email: { status: 'invalid', address: 'ines-garnier-test-0001@gmail.com' } }), 'Email verification for gmail.com.'],
    [card({ emailSource: 'verification', email: { status: 'ongoing' } }), 'Email verification.'],
    [card({ emailSource: 'verification', email: { status: 'ongoing' }, phone: { status: 'not_found' } }), 'Email verification.'],
    // No name otherwise: the company name and its domain, once each.
    [card({ company: { name: 'Netflix', domain: 'netflix.com' }, emailSource: 'search', email: { status: 'not_found' } }), 'Contact card for Netflix (netflix.com).'],
    [card({ company: { name: 'Netflix.com', domain: 'netflix.com' } }), 'Contact card for Netflix.com.'],
    [card({ company: { name: 'Netflix' } }), 'Contact card for Netflix.'],
    [card({ company: { domain: 'netflix.com' } }), 'Contact card for netflix.com.'],
    [card({ phone: { status: 'not_found' } }), 'Contact card.'],
  ];
  // The heading is the whole text, or what comes before the first line.
  for (const [input, expected] of cases) {
    const text = cardText(input);
    assert.ok(text === expected || text.startsWith(`${expected} `), `${text} / ${expected}`);
  }
});

test('cardText no longer says "Email verification for" a name, nor the same domain twice', () => {
  const input: CardInput = { email: emailNotFound(), verification: verification(INES, 'valid') };
  assert.equal(buildContactCard(input).emailSource, 'verification');
  assert.equal(cardText(buildContactCard(input)), 'Contact card for Inès Garnier (netflix.com). Email: ines.garnier@netflix.com (valid).');
  assert.equal(
    cardText(buildContactCard({ email: emailFound(), companyName: 'netflix.com' })),
    'Contact card for Inès Garnier (netflix.com). Email: ines.garnier@netflix.com.',
  );
});

// ── mixedResults ──

const MAYA_PHONE = done({ qualification: 'found', number: NUMBER, country: 'FR', params: { firstname: 'Maya', lastname: 'Lindgren', company_domain: 'nvidia.com' } });
const phoneOf = (params: Record<string, unknown>) => done({ qualification: 'found', number: NUMBER, country: 'FR', params });

test('mixedResults: two names that are not the same person', () => {
  assert.equal(mixedResults({ email: emailFound(), phone: MAYA_PHONE }), 'names');
  assert.equal(mixedResults({ email: emailNotFound(), phone: MAYA_PHONE }), 'names');
  // The first and last names of the search when it gives no full name.
  assert.equal(mixedResults({ email: emailFound(INES, { firstname: 'Lotte', lastname: 'Kuipers' }), phone: MAYA_PHONE }), 'names');
});

test('mixedResults: the same person despite case, accents, a double last name or swapped names', () => {
  const pairs: [Record<string, unknown>, Record<string, unknown>][] = [
    [{ fullname: 'Inès Garnier', firstname: 'Inès', lastname: 'Garnier' }, { firstname: 'INES', lastname: 'GARNIER' }],
    [{ fullname: 'INES GARNIER' }, { firstname: 'Inès', lastname: 'Garnier' }],
    [{ fullname: 'Inès Garnier-Dupont', firstname: 'Inès', lastname: 'Garnier-Dupont' }, { firstname: 'Inès', lastname: 'Garnier' }],
    [{ fullname: 'Inès Garnier' }, { firstname: 'Inès', lastname: 'Garnier-Dupont' }],
    [{ fullname: 'Inès Garnier', firstname: 'Inès', lastname: 'Garnier' }, { firstname: 'Garnier', lastname: 'Inès' }],
    [{ firstname: 'Inès' }, { firstname: 'Inès', lastname: 'Garnier' }],
  ];
  for (const [info, params] of pairs) {
    assert.equal(mixedResults({ email: emailFound(INES, info), phone: phoneOf(params) }), undefined, `${JSON.stringify(info)} / ${JSON.stringify(params)}`);
  }
});

test('mixedResults: a side without a name is never an error', () => {
  const cases: CardInput[] = [
    { email: emailFound(), phone: phoneOf({ linkedin_url: 'https://www.linkedin.com/in/test-profile-0001' }) },
    { email: emailFound(), phone: PHONE_OBJECTED },
    { email: EMAIL_OBJECTED, phone: MAYA_PHONE },
    { email: emailFound(INES, { fullname: '---' }), phone: MAYA_PHONE },
    { email: emailFound(INES, {}), phone: MAYA_PHONE },
    { phone: MAYA_PHONE },
  ];
  for (const input of cases) assert.equal(mixedResults(input), undefined, JSON.stringify(input));
});

test('mixedResults: an address found and a verification of another address', () => {
  assert.equal(mixedResults({ email: emailFound(), verification: verification('maya.lindgren@nvidia.com', 'valid') }), 'addresses');
  assert.equal(mixedResults({ email: emailFound(), verification: verification('i.garnier@netflix.com', 'invalid') }), 'addresses');
  // The same address, but for case and spaces.
  assert.equal(mixedResults({ email: emailFound(), verification: verification(' Ines.Garnier@NETFLIX.com ', 'invalid') }), undefined);
  // A verification without a verdict the card shows speaks for nothing.
  assert.equal(mixedResults({ email: emailFound(), verification: verification('maya.lindgren@nvidia.com', 'unknown') }), undefined);
});

test('mixedResults: a search without an address at one company and a verification at another', () => {
  assert.equal(mixedResults({ email: emailNotFound(), verification: verification('maya.lindgren@nvidia.com', 'valid') }), 'domains');
  assert.equal(mixedResults({ email: emailNotFound(), verification: verification('maya.lindgren@nvidia.com', 'invalid') }), 'domains');
  const same: CardInput[] = [
    { email: emailNotFound(), verification: verification(INES, 'valid') },
    { email: emailNotFound(), verification: verification('Ines.Garnier@NETFLIX.COM', 'invalid') },
    { email: emailNotFound(), verification: verification('ines.garnier@mail.netflix.com', 'valid') },
    { email: emailNotFound({ fullname: 'Inès Garnier', company_domain: 'jobs.netflix.com' }), verification: verification(INES, 'valid') },
    // No domain on the side of the search: nothing to compare.
    { email: emailNotFound({ fullname: 'Inès Garnier' }), verification: verification('maya.lindgren@nvidia.com', 'valid') },
    { email: EMAIL_OBJECTED, verification: verification('maya.lindgren@nvidia.com', 'valid') },
  ];
  for (const input of same) assert.equal(mixedResults(input), undefined, JSON.stringify(input));
});

test('mixedResults: a reading still running, or unreadable, is never an error', () => {
  const cases: CardInput[] = [
    { email: ONGOING, phone: MAYA_PHONE },
    { email: emailFound(), phone: ONGOING },
    { email: emailFound(), verification: ONGOING },
    { email: emailNotFound(), verification: ONGOING },
    { email: ONGOING, verification: verification('maya.lindgren@nvidia.com', 'valid') },
    { email: UNAVAILABLE, phone: MAYA_PHONE, verification: verification('maya.lindgren@nvidia.com', 'valid') },
    { email: emailFound(), phone: UNAVAILABLE, verification: UNAVAILABLE },
  ];
  for (const input of cases) assert.equal(mixedResults(input), undefined, JSON.stringify(input));
});

// ── cardLogFields ──

test('cardLogFields gives the statuses only, and none for a line whose id was not given', () => {
  const cases: [CardInput, ReturnType<typeof cardLogFields>][] = [
    [{ email: emailFound(), phone: phoneFound(), companyName: 'Netflix' }, { email: 'valid', phone: 'found', source: 'search', logo: true }],
    [{ email: emailFound(), verification: verification(INES, 'invalid') }, { email: 'invalid', phone: 'none', source: 'search', logo: true }],
    [{ verification: verification(INES, 'valid') }, { email: 'valid', phone: 'none', source: 'verification', logo: true }],
    [{ email: EMAIL_OBJECTED, phone: PHONE_OBJECTED }, { email: 'not_found', phone: 'not_found', source: 'search', logo: false }],
    [{ email: ONGOING, phone: ONGOING }, { email: 'ongoing', phone: 'ongoing', source: 'search', logo: false }],
    [{ phone: UNAVAILABLE }, { email: 'none', phone: 'unavailable', source: 'none', logo: false }],
    [{ verification: UNAVAILABLE }, { email: 'unavailable', phone: 'none', source: 'verification', logo: false }],
  ];
  for (const [input, fields] of cases) {
    assert.deepEqual(cardLogFields(buildContactCard(input), input), fields, JSON.stringify(input));
  }
});

test('cardLogFields never holds a name, an address, a domain or a number', () => {
  const inputs: CardInput[] = [
    { email: emailFound(), phone: phoneFound(), verification: verification(INES, 'valid'), companyName: 'Netflix' },
    { email: emailFound('maya.lindgren@nvidia.com', { fullname: 'Maya Lindgren', company_domain: 'nvidia.com', company_name: 'Nvidia' }) },
    { verification: verification('lotte.kuipers@shell.com', 'invalid'), phone: phoneFound({ params: { firstname: 'Lotte', lastname: 'Kuipers', company_name: 'Shell' } }) },
  ];
  const personal = ['Inès', 'Garnier', 'Netflix', 'netflix', 'Maya', 'Lindgren', 'Nvidia', 'nvidia', 'Lotte', 'Kuipers', 'Shell', 'shell', '@', '+33', '639981234', 'FR'];
  for (const input of inputs) {
    const text = JSON.stringify(cardLogFields(buildContactCard(input), input));
    for (const value of personal) assert.equal(text.includes(value), false, `${value} in ${text}`);
  }
});
