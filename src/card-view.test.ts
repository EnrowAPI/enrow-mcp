import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ContactCard } from './card/types.js';
import { localeOf } from './card/view/i18n.js';
import { type CardView, cardView, logoUrl, shownFor } from './card/view/model.js';

// Fictitious people only.
const INES: ContactCard = {
  version: 1,
  name: 'Inès Garnier',
  company: { name: 'Netflix', domain: 'netflix.com' },
  logoDomain: 'netflix.com',
  email: { status: 'valid', address: 'ines.garnier@netflix.com' },
  emailSource: 'search',
  phone: { status: 'found', number: '+33639981234', country: 'FR' },
};
const MAYA: ContactCard = {
  version: 1,
  name: 'Maya Lindgren',
  company: { name: 'Nvidia', domain: 'nvidia.com' },
  logoDomain: 'nvidia.com',
  email: { status: 'valid', address: 'maya.lindgren@nvidia.com' },
  emailSource: 'search',
  phone: { status: 'not_found' },
};
const LOTTE: ContactCard = {
  version: 1,
  name: 'Lotte Kuipers',
  company: { name: 'Shell', domain: 'shell.com' },
  logoDomain: 'shell.com',
  email: { status: 'not_found' },
  emailSource: 'search',
  phone: { status: 'not_found' },
};
const VERIFIED: ContactCard = {
  version: 1,
  logoDomain: 'netflix.com',
  email: { status: 'valid', address: 'ines.garnier@netflix.com' },
  emailSource: 'verification',
};

const titleOf = (view: CardView) => ({ title: view.title, subtitle: view.subtitle });
const row = (view: CardView, key: 'email' | 'mobile') => view.rows.find((line) => line.key === key);

describe('the cases of the mock-up', () => {
  test('an email and a mobile found, in English', () => {
    assert.deepEqual(cardView(INES, 'en'), {
      locale: 'en',
      title: 'Inès Garnier',
      subtitle: ['Netflix', 'netflix.com'],
      logo: { domain: 'netflix.com', initial: 'N' },
      rows: [
        { key: 'email', label: 'Email', value: 'ines.garnier@netflix.com' },
        { key: 'mobile', label: 'Mobile', value: '+33 6 39 98 12 34', flag: 'FR', country: 'France' },
      ],
      actions: [
        { key: 'copyEmail', label: 'Copy email', value: 'ines.garnier@netflix.com' },
        { key: 'copyMobile', label: 'Copy mobile', value: '+33639981234' },
      ],
    });
  });

  test('an email and a mobile found, in French', () => {
    assert.deepEqual(cardView(INES, 'fr'), {
      locale: 'fr',
      title: 'Inès Garnier',
      subtitle: ['Netflix', 'netflix.com'],
      logo: { domain: 'netflix.com', initial: 'N' },
      rows: [
        { key: 'email', label: 'Email', value: 'ines.garnier@netflix.com' },
        { key: 'mobile', label: 'Mobile', value: '+33 6 39 98 12 34', flag: 'FR', country: 'France' },
      ],
      actions: [
        { key: 'copyEmail', label: "Copier l'email", value: 'ines.garnier@netflix.com' },
        { key: 'copyMobile', label: 'Copier le mobile', value: '+33639981234' },
      ],
    });
  });

  test('an email found, the mobile searched without result', () => {
    const en = cardView(MAYA, 'en');
    assert.deepEqual(en.rows, [
      { key: 'email', label: 'Email', value: 'maya.lindgren@nvidia.com' },
      { key: 'mobile', label: 'Mobile', empty: 'No mobile found' },
    ]);
    assert.deepEqual(en.actions, [{ key: 'copyEmail', label: 'Copy email', value: 'maya.lindgren@nvidia.com' }]);
    assert.deepEqual(en.logo, { domain: 'nvidia.com', initial: 'N' });
    const fr = cardView(MAYA, 'fr');
    assert.deepEqual(row(fr, 'mobile'), { key: 'mobile', label: 'Mobile', empty: 'Aucun mobile trouvé' });
    assert.deepEqual(fr.actions, [{ key: 'copyEmail', label: "Copier l'email", value: 'maya.lindgren@nvidia.com' }]);
  });

  test('an email found, no mobile asked: no mobile line at all', () => {
    const { phone: _phone, ...withoutPhone } = MAYA;
    const view = cardView(withoutPhone, 'en');
    assert.deepEqual(
      view.rows.map((line) => line.key),
      ['email'],
    );
  });

  test('nothing found', () => {
    const en = cardView(LOTTE, 'en');
    assert.deepEqual(en, {
      locale: 'en',
      title: 'Lotte Kuipers',
      subtitle: ['Shell', 'shell.com'],
      logo: { domain: 'shell.com', initial: 'S' },
      rows: [
        { key: 'email', label: 'Email', empty: 'No email found' },
        { key: 'mobile', label: 'Mobile', empty: 'No mobile found' },
      ],
      actions: [],
    });
    const fr = cardView(LOTTE, 'fr');
    assert.deepEqual(fr.rows, [
      { key: 'email', label: 'Email', empty: 'Aucun email trouvé' },
      { key: 'mobile', label: 'Mobile', empty: 'Aucun mobile trouvé' },
    ]);
    assert.deepEqual(fr.actions, []);
  });

  test('a verification alone, valid', () => {
    assert.deepEqual(cardView(VERIFIED, 'en'), {
      locale: 'en',
      title: 'netflix.com',
      subtitle: ['Email verification'],
      logo: { domain: 'netflix.com', initial: '?' },
      rows: [
        { key: 'email', label: 'Email', value: 'ines.garnier@netflix.com', badge: { tone: 'success', text: 'Valid' } },
      ],
      actions: [{ key: 'copyEmail', label: 'Copy email', value: 'ines.garnier@netflix.com' }],
    });
    const fr = cardView(VERIFIED, 'fr');
    assert.deepEqual(titleOf(fr), { title: 'netflix.com', subtitle: ["Vérification d'un email"] });
    assert.deepEqual(row(fr, 'email')?.badge, { tone: 'success', text: 'Valide' });
  });

  test('a verification alone, invalid: a red badge and no button', () => {
    const invalid: ContactCard = { ...VERIFIED, email: { status: 'invalid', address: 'ines.garnier@netflix.com' } };
    const en = cardView(invalid, 'en');
    assert.deepEqual(row(en, 'email'), {
      key: 'email',
      label: 'Email',
      value: 'ines.garnier@netflix.com',
      badge: { tone: 'danger', text: 'Invalid' },
    });
    assert.deepEqual(en.actions, []);
    const fr = cardView(invalid, 'fr');
    assert.deepEqual(row(fr, 'email')?.badge, { tone: 'danger', text: 'Invalide' });
    assert.deepEqual(fr.actions, []);
  });

  test('searches still running', () => {
    const running: ContactCard = { ...INES, email: { status: 'ongoing' }, phone: { status: 'ongoing' } };
    assert.deepEqual(cardView(running, 'en').rows, [
      { key: 'email', label: 'Email', empty: 'Search still running' },
      { key: 'mobile', label: 'Mobile', empty: 'Search still running' },
    ]);
    assert.deepEqual(cardView(running, 'fr').rows, [
      { key: 'email', label: 'Email', empty: 'Recherche toujours en cours' },
      { key: 'mobile', label: 'Mobile', empty: 'Recherche toujours en cours' },
    ]);
    assert.deepEqual(cardView(running, 'en').actions, []);
  });

  test('a verification still running', () => {
    const running: ContactCard = { ...VERIFIED, email: { status: 'ongoing' } };
    assert.deepEqual(row(cardView(running, 'en'), 'email'), {
      key: 'email',
      label: 'Email',
      empty: 'Verification still running',
    });
    assert.deepEqual(row(cardView(running, 'fr'), 'email'), {
      key: 'email',
      label: 'Email',
      empty: 'Vérification toujours en cours',
    });
  });

  test('results unavailable', () => {
    const unavailable: ContactCard = { ...INES, email: { status: 'unavailable' }, phone: { status: 'unavailable' } };
    assert.deepEqual(cardView(unavailable, 'en').rows, [
      { key: 'email', label: 'Email', empty: 'Result unavailable' },
      { key: 'mobile', label: 'Mobile', empty: 'Result unavailable' },
    ]);
    assert.deepEqual(cardView(unavailable, 'fr').rows, [
      { key: 'email', label: 'Email', empty: 'Résultat indisponible' },
      { key: 'mobile', label: 'Mobile', empty: 'Résultat indisponible' },
    ]);
    assert.deepEqual(cardView(unavailable, 'en').actions, []);
  });

  test('no name (a contact under opposition)', () => {
    const opposed: ContactCard = {
      version: 1,
      email: { status: 'not_found' },
      emailSource: 'search',
      phone: { status: 'not_found' },
    };
    assert.deepEqual(cardView(opposed, 'en'), {
      locale: 'en',
      title: 'Contact',
      logo: { initial: '?' },
      rows: [
        { key: 'email', label: 'Email', empty: 'No email found' },
        { key: 'mobile', label: 'Mobile', empty: 'No mobile found' },
      ],
      actions: [],
    });
    assert.equal(cardView(opposed, 'fr').title, 'Contact');
  });
});

describe('the badge of the email', () => {
  const address = 'ines.garnier@netflix.com';
  const cases: [string, Partial<ContactCard>, Record<'en' | 'fr', CardView['rows'][number]['badge']>][] = [
    // An address a search returned is valid: no badge.
    ['valid, from a search', { emailSource: 'search', email: { status: 'valid', address } }, { en: undefined, fr: undefined }],
    // A verification: its verdict is the result.
    [
      'valid, from a verification',
      { emailSource: 'verification', email: { status: 'valid', address } },
      { en: { tone: 'success', text: 'Valid' }, fr: { tone: 'success', text: 'Valide' } },
    ],
    [
      'invalid, from a verification',
      { emailSource: 'verification', email: { status: 'invalid', address } },
      { en: { tone: 'danger', text: 'Invalid' }, fr: { tone: 'danger', text: 'Invalide' } },
    ],
    // An address found, then verified invalid: the search stays the source.
    [
      'invalid, from a search',
      { emailSource: 'search', email: { status: 'invalid', address } },
      { en: { tone: 'danger', text: 'Invalid' }, fr: { tone: 'danger', text: 'Invalide' } },
    ],
  ];
  for (const [label, card, badges] of cases) {
    test(label, () => {
      for (const locale of ['en', 'fr'] as const) {
        const line = row(cardView({ version: 1, ...card }, locale), 'email');
        assert.equal(line?.value, address, locale);
        assert.equal('badge' in (line ?? {}), badges[locale] !== undefined, locale);
        assert.deepEqual(line?.badge, badges[locale], locale);
      }
    });
  }
});

describe('shownFor', () => {
  test('a result that is not an error, with a card of version 1: the card', () => {
    assert.deepEqual(shownFor({ structuredContent: INES }), { kind: 'card', card: INES });
    assert.deepEqual(shownFor({ isError: false, structuredContent: VERIFIED }), { kind: 'card', card: VERIFIED });
  });

  test('a result in error is an error, even with a card', () => {
    assert.deepEqual(shownFor({ isError: true, structuredContent: INES }), { kind: 'error' });
  });

  test('a content of another version, or that is not an object, is an error', () => {
    for (const structuredContent of [{ ...INES, version: 2 }, { name: 'Inès Garnier' }, null, undefined, [INES], 'card', 1]) {
      assert.deepEqual(shownFor({ structuredContent }), { kind: 'error' }, JSON.stringify(structuredContent));
    }
    assert.deepEqual(shownFor({}), { kind: 'error' });
  });
});

describe('the logo', () => {
  test('a logo domain that does not pass the rule of logos.enrow.io gives the initial only', () => {
    for (const logoDomain of ['Netflix.com', 'netflix', 'net flix.com', 'netflix.com/x', '.netflix.com', 'netflix.com.', 'xn--é.com', '']) {
      assert.deepEqual(cardView({ ...INES, logoDomain }, 'en').logo, { initial: 'N' }, logoDomain);
    }
    const { logoDomain: _logoDomain, ...withoutLogo } = INES;
    assert.deepEqual(cardView(withoutLogo, 'en').logo, { initial: 'N' });
  });

  test('a valid logo domain is kept', () => {
    for (const logoDomain of ['netflix.com', 'a-b.co.uk', '3m.com']) {
      assert.equal(cardView({ ...INES, logoDomain }, 'en').logo.domain, logoDomain);
    }
  });

  test('the initial: first letter or digit of the company name, then of the domain, then of the name', () => {
    const initial = (card: Partial<ContactCard>) => cardView({ version: 1, ...card }, 'en').logo.initial;
    assert.equal(initial({ company: { name: 'Netflix', domain: 'shell.com' }, name: 'Lotte Kuipers' }), 'N');
    assert.equal(initial({ company: { name: '3M' } }), '3');
    assert.equal(initial({ company: { name: '@home' } }), 'H');
    assert.equal(initial({ company: { name: 'élan' } }), 'É');
    assert.equal(initial({ company: { name: '---', domain: 'nvidia.com' } }), 'N');
    assert.equal(initial({ company: { domain: 'shell.com' }, name: 'Inès Garnier' }), 'S');
    assert.equal(initial({ name: 'inès Garnier' }), 'I');
    assert.equal(initial({}), '?');
    assert.equal(initial({ name: '  ' }), '?');
  });

  test('logoUrl, light and dark', () => {
    assert.equal(logoUrl('netflix.com', 'light'), 'https://logos.enrow.io/netflix.com');
    assert.equal(logoUrl('netflix.com', 'dark'), 'https://logos.enrow.io/dark/netflix.com');
  });
});

describe('the mobile line', () => {
  test('a country the flag set does not know: no flag, its name if known', () => {
    // DG (Diego Garcia): no flag in the set, and a name that every version of ICU gives.
    const diegoGarcia = cardView({ ...INES, phone: { status: 'found', number: '+33639981234', country: 'DG' } }, 'en');
    assert.deepEqual(row(diegoGarcia, 'mobile'), { key: 'mobile', label: 'Mobile', value: '+33 6 39 98 12 34', country: 'Diego Garcia' });
    const fr = cardView({ ...INES, phone: { status: 'found', number: '+33639981234', country: 'DG' } }, 'fr');
    assert.equal(row(fr, 'mobile')?.country, 'Diego Garcia');
    const unknown = cardView({ ...INES, phone: { status: 'found', number: '+33639981234', country: 'QQ' } }, 'en');
    assert.deepEqual(row(unknown, 'mobile'), { key: 'mobile', label: 'Mobile', value: '+33 6 39 98 12 34' });
    for (const country of ['ZZ', 'FRA', 'F1', '']) {
      const view = cardView({ ...INES, phone: { status: 'found', number: '+33639981234', country } }, 'en');
      assert.deepEqual(row(view, 'mobile'), { key: 'mobile', label: 'Mobile', value: '+33 6 39 98 12 34' }, country);
    }
  });

  test('no country: the number alone', () => {
    const view = cardView({ ...INES, phone: { status: 'found', number: '+33639981234' } }, 'en');
    assert.deepEqual(row(view, 'mobile'), { key: 'mobile', label: 'Mobile', value: '+33 6 39 98 12 34' });
  });

  test('a country code in lower case still finds its flag', () => {
    const view = cardView({ ...INES, phone: { status: 'found', number: '+46701740605', country: 'se' } }, 'fr');
    assert.equal(row(view, 'mobile')?.value, '+46 70 174 06 05');
    assert.equal(row(view, 'mobile')?.flag, 'SE');
    assert.equal(row(view, 'mobile')?.country, 'Suède');
  });

  test('a number libphonenumber cannot format is shown, and copied, as it came', () => {
    for (const number of ['+999123456', 'not a number', '+1']) {
      const view = cardView({ ...INES, phone: { status: 'found', number, country: 'FR' } }, 'en');
      assert.equal(row(view, 'mobile')?.value, number);
      assert.deepEqual(view.actions[1], { key: 'copyMobile', label: 'Copy mobile', value: number });
    }
  });

  test('the card never says whether a number is verified', () => {
    for (const locale of ['en', 'fr'] as const) {
      const words = JSON.stringify(cardView({ ...INES, emailSource: 'search' }, locale));
      assert.doesNotMatch(words, /verif|vérif/i);
    }
  });
});

describe('localeOf', () => {
  test('French when the language of the host starts with fr, English otherwise', () => {
    for (const locale of ['fr', 'fr-FR', 'FR-ca', 'Fr_BE']) assert.equal(localeOf(locale), 'fr', locale);
    for (const locale of ['en', 'en-US', 'de-DE', 'es', '', undefined, 'afr']) assert.equal(localeOf(locale), 'en', String(locale));
  });
});

describe('title and subtitle', () => {
  const heading = (card: Partial<ContactCard>, locale: 'en' | 'fr' = 'en') => titleOf(cardView({ version: 1, ...card }, locale));

  test('a name, a company name and a domain that differ', () => {
    assert.deepEqual(heading({ name: 'Inès Garnier', company: { name: 'Netflix', domain: 'netflix.com' } }), {
      title: 'Inès Garnier',
      subtitle: ['Netflix', 'netflix.com'],
    });
  });

  test('a name, and a company name equal to the domain but for case: shown once', () => {
    assert.deepEqual(heading({ name: 'Inès Garnier', company: { name: 'Netflix.com', domain: 'netflix.com' } }), {
      title: 'Inès Garnier',
      subtitle: ['Netflix.com'],
    });
  });

  test('a name and a company name only', () => {
    assert.deepEqual(heading({ name: 'Maya Lindgren', company: { name: 'Nvidia' } }), {
      title: 'Maya Lindgren',
      subtitle: ['Nvidia'],
    });
  });

  test('a name and a domain only', () => {
    assert.deepEqual(heading({ name: 'Maya Lindgren', company: { domain: 'nvidia.com' } }), {
      title: 'Maya Lindgren',
      subtitle: ['nvidia.com'],
    });
  });

  test('a name alone: no subtitle', () => {
    assert.deepEqual(heading({ name: 'Lotte Kuipers' }), { title: 'Lotte Kuipers', subtitle: undefined });
    assert.deepEqual(heading({ name: 'Lotte Kuipers', company: { name: ' ', domain: '' } }), {
      title: 'Lotte Kuipers',
      subtitle: undefined,
    });
  });

  test('no name, a verification: the company name, then its domain, then the domain of the address, then Contact', () => {
    const verification = { emailSource: 'verification' as const, email: VERIFIED.email };
    assert.deepEqual(heading({ ...verification, company: { name: 'Netflix', domain: 'netflix.com' } }), {
      title: 'Netflix',
      subtitle: ['Email verification'],
    });
    assert.deepEqual(heading({ ...verification, company: { domain: 'netflix.com' } }), {
      title: 'netflix.com',
      subtitle: ['Email verification'],
    });
    assert.deepEqual(heading(verification), { title: 'netflix.com', subtitle: ['Email verification'] });
    assert.deepEqual(heading({ emailSource: 'verification', email: { status: 'invalid', address: 'lotte.kuipers@shell.com' } }, 'fr'), {
      title: 'shell.com',
      subtitle: ["Vérification d'un email"],
    });
    assert.deepEqual(heading({ emailSource: 'verification', email: { status: 'ongoing' } }), {
      title: 'Contact',
      subtitle: ['Email verification'],
    });
  });

  test('no name otherwise: the company name over its domain, then the domain alone, then Contact', () => {
    assert.deepEqual(heading({ company: { name: 'Netflix', domain: 'netflix.com' } }), {
      title: 'Netflix',
      subtitle: ['netflix.com'],
    });
    assert.deepEqual(heading({ company: { name: 'Netflix' } }), { title: 'Netflix', subtitle: undefined });
    assert.deepEqual(heading({ company: { domain: 'netflix.com' } }), { title: 'netflix.com', subtitle: undefined });
    assert.deepEqual(heading({ emailSource: 'search', email: { status: 'not_found' } }), {
      title: 'Contact',
      subtitle: undefined,
    });
  });

  test('no name, a search whose email was found: the address does not become the title', () => {
    assert.deepEqual(heading({ emailSource: 'search', email: { status: 'valid', address: 'ines.garnier@netflix.com' } }), {
      title: 'Contact',
      subtitle: undefined,
    });
  });
});

describe('actions', () => {
  test('none for an invalid email, nor for a line without a value', () => {
    for (const email of [
      { status: 'invalid', address: 'ines.garnier@netflix.com' },
      { status: 'not_found' },
      { status: 'ongoing' },
      { status: 'unavailable' },
    ] as const) {
      for (const phone of [{ status: 'not_found' }, { status: 'ongoing' }, { status: 'unavailable' }] as const) {
        assert.deepEqual(cardView({ ...INES, email, phone }, 'en').actions, [], `${email.status} / ${phone.status}`);
      }
    }
  });

  test('copy the email only, copy the mobile only, or both', () => {
    assert.deepEqual(
      cardView({ ...INES, phone: { status: 'not_found' } }, 'en').actions.map((action) => action.key),
      ['copyEmail'],
    );
    assert.deepEqual(
      cardView({ ...INES, email: { status: 'not_found' } }, 'en').actions.map((action) => action.key),
      ['copyMobile'],
    );
    const both = cardView(INES, 'en').actions;
    assert.equal(both.length, 2);
  });
});
