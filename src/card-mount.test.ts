// The DOM that mount.ts builds, checked against a fake document written here:
// no browser and no DOM package. Each fake element records, in order, what is
// done to it, and throws when markup is assigned to it.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import type { ContactCard } from './card/types.js';
import { flagSvg } from './card/view/flags.js';
import { type Theme, cardView } from './card/view/model.js';
import type { MountOptions, MountState } from './card/view/mount.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// What was done to an element: a method call or a property assignment.
type Step = [string, ...unknown[]];

type Internal = {
  tag: string;
  namespace?: string;
  steps: Step[];
  attributes: Map<string, string>;
  classes: Set<string>;
  children: object[];
  text: string;
  parent?: object;
  props: Map<PropertyKey, unknown>;
};

// The state of each fake element, kept out of the element itself so that
// reading it records nothing.
const internals = new WeakMap<object, Internal>();
const inside = (node: object): Internal => internals.get(node) ?? assert.fail('not a fake element');

function textOf(node: object): string {
  const self = inside(node);
  return self.text + self.children.map(textOf).join('');
}

function adopt(parent: object, child: object): void {
  const node = inside(child);
  if (node.parent) inside(node.parent).children = inside(node.parent).children.filter((other) => other !== child);
  node.parent = parent;
  inside(parent).children.push(child);
}

function fakeElement(tag: string, namespace?: string): any {
  const self: Internal = { tag, namespace, steps: [], attributes: new Map(), classes: new Set(), children: [], text: '', props: new Map() };
  const element: any = new Proxy(
    {
      classList: {
        add: (...names: string[]) => {
          self.steps.push(['classList.add', ...names]);
          for (const name of names) self.classes.add(name);
        },
        remove: (...names: string[]) => {
          self.steps.push(['classList.remove', ...names]);
          for (const name of names) self.classes.delete(name);
        },
        contains: (name: string) => self.classes.has(name),
      },
      setAttribute: (name: string, value: unknown) => {
        self.steps.push(['setAttribute', name, String(value)]);
        self.attributes.set(name, String(value));
      },
      getAttribute: (name: string) => self.attributes.get(name) ?? null,
      append: (...nodes: object[]) => {
        self.steps.push(['append', ...nodes.map((node) => inside(node).tag)]);
        for (const node of nodes) adopt(element, node);
      },
      replaceChildren: (...nodes: object[]) => {
        self.steps.push(['replaceChildren', ...nodes.map((node) => inside(node).tag)]);
        for (const child of self.children) inside(child).parent = undefined;
        self.children = [];
        self.text = '';
        for (const node of nodes) adopt(element, node);
      },
      addEventListener: (type: string) => {
        self.steps.push(['addEventListener', type]);
      },
      remove: () => {
        self.steps.push(['remove']);
        if (self.parent) inside(self.parent).children = inside(self.parent).children.filter((other) => other !== element);
        self.parent = undefined;
      },
      insertAdjacentHTML: () => {
        throw new Error(`insertAdjacentHTML was called on <${tag}>`);
      },
    },
    {
      get(target, key) {
        if (key === 'textContent') return textOf(element);
        if (self.props.has(key)) return self.props.get(key);
        return Reflect.get(target, key);
      },
      set(_target, key, value) {
        if (key === 'innerHTML' || key === 'outerHTML') throw new Error(`${String(key)} was set on <${tag}>`);
        self.steps.push(['set', key, value]);
        if (key === 'textContent') {
          for (const child of self.children) inside(child).parent = undefined;
          self.children = [];
          self.text = String(value);
        } else {
          self.props.set(key, value);
        }
        return true;
      },
    },
  );
  internals.set(element, self);
  return element;
}

// The parsed flags: a document whose root is an <svg>, without error.
const parsed: [string, string][] = [];
class FakeDOMParser {
  parseFromString(source: string, type: string) {
    parsed.push([source, type]);
    return { documentElement: { nodeName: 'svg' }, getElementsByTagName: () => [] };
  }
}

const fakeDocument = {
  createElement: (tag: string) => fakeElement(tag),
  createElementNS: (namespace: string, tag: string) => fakeElement(tag, namespace),
  // The copy of the root of a parsed flag.
  importNode: () => fakeElement('svg', SVG_NS),
  body: fakeElement('body'),
  activeElement: null,
};

// Set before mount.ts is loaded, removed once the tests are done.
const globals = globalThis as Record<string, unknown>;
const previous = { document: globals.document, DOMParser: globals.DOMParser };
globals.document = fakeDocument;
globals.DOMParser = FakeDOMParser;
const { mount } = await import('./card/view/mount.js');
after(() => {
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete globals[name];
    else globals[name] = value;
  }
});

// Fictional people only.
const INES: ContactCard = {
  version: 1,
  name: 'Inès Garnier',
  company: { name: 'Netflix', domain: 'netflix.com' },
  logoDomain: 'netflix.com',
  email: { status: 'valid', address: 'ines.garnier@netflix.com' },
  emailSource: 'search',
  phone: { status: 'found', number: '+33639981234', country: 'FR' },
};

const options = (more: Partial<MountOptions> = {}): MountOptions => ({ theme: 'light', canCopy: true, onCopyUnavailable: () => {}, ...more });

function shown(state: MountState, more: Partial<MountOptions> = {}): any {
  const root = fakeElement('div');
  mount(root as HTMLElement, state, options(more));
  return root;
}

const card = (value: ContactCard, more: Partial<MountOptions> = {}) => shown({ kind: 'card', view: cardView(value, 'en') }, more);

// The element and all its descendants, depth first.
function tree(node: object): object[] {
  return [node, ...inside(node).children.flatMap(tree)];
}
const byTag = (root: object, tag: string) => tree(root).filter((node) => inside(node).tag === tag);
const byClass = (root: object, name: string) => tree(root).filter((node) => inside(node).classes.has(name));
const assigned = (root: object) => tree(root).flatMap((node) => inside(node).steps.filter((step) => step[0] === 'set'));

describe('the logo', () => {
  for (const [theme, src] of [
    ['light', 'https://logos.enrow.io/netflix.com'],
    ['dark', 'https://logos.enrow.io/dark/netflix.com'],
  ] as [Theme, string][]) {
    test(`its image leaves without a Referer, from logos.enrow.io (${theme} theme)`, () => {
      const images = byTag(card(INES, { theme }), 'img');
      assert.equal(images.length, 1);
      const steps = inside(images[0]).steps;
      const policy = steps.findIndex((step) => step[0] === 'set' && step[1] === 'referrerPolicy' && step[2] === 'no-referrer');
      const source = steps.findIndex((step) => step[0] === 'setAttribute' && step[1] === 'src');
      assert.ok(policy !== -1, 'referrerPolicy is not set');
      assert.ok(source !== -1, 'src is not set');
      assert.ok(policy < source, 'referrerPolicy is set after src');
      assert.equal(inside(images[0]).attributes.get('src'), src);
      // The source is only set once, as an attribute.
      assert.equal(steps.filter((step) => step[1] === 'src').length, 1);
    });
  }

  test('a card without a logo domain loads no image, and shows the initial', () => {
    const { logoDomain: _logoDomain, ...withoutLogo } = INES;
    const root = card(withoutLogo);
    assert.deepEqual(byTag(root, 'img'), []);
    assert.equal(textOf(byClass(root, 'initial')[0]), 'N');
  });
});

describe('no markup', () => {
  test('every text of a result goes through textContent, and only textContent and referrerPolicy are assigned', () => {
    const root = card(INES);
    const texts = assigned(root)
      .filter((step) => step[1] === 'textContent')
      .map((step) => step[2]);
    for (const value of ['Inès Garnier', 'Netflix', 'netflix.com', 'ines.garnier@netflix.com', '+33 6 39 98 12 34', 'France', 'Copy email', 'Copy mobile']) {
      assert.ok(texts.includes(value), `${value} is not set as textContent`);
    }
    assert.deepEqual([...new Set(assigned(root).map((step) => step[1]))].sort(), ['referrerPolicy', 'textContent']);
  });

  test('a result that looks like markup stays text', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const root = card({ ...INES, name: hostile, company: { name: hostile } });
    assert.equal(textOf(byClass(root, 'name')[0]), hostile);
    // The image of the logo, and no other.
    assert.equal(byTag(root, 'img').length, 1);
  });

  test('the one SVG parsed from a string is the bundled flag', () => {
    parsed.length = 0;
    const root = card(INES);
    assert.deepEqual(parsed, [[flagSvg('FR'), 'image/svg+xml']]);
    // Its class is an attribute: the element comes from importNode.
    const flags = tree(root).filter((node) => inside(node).attributes.get('class') === 'flag');
    assert.equal(flags.length, 1);
    assert.equal(inside(flags[0]).attributes.get('aria-hidden'), 'true');
  });

  test('the skeleton and the error are built the same way', () => {
    for (const state of [
      { kind: 'skeleton', locale: 'fr' },
      { kind: 'error', locale: 'en' },
    ] as MountState[]) {
      assert.deepEqual([...new Set(assigned(shown(state)).map((step) => step[1]))], ['textContent'], state.kind);
    }
  });
});

describe('the copy buttons', () => {
  test('two buttons when copying is possible', () => {
    assert.equal(byTag(card(INES), 'button').length, 2);
  });

  test('without canCopy, no button at all', () => {
    const root = card(INES, { canCopy: false });
    assert.deepEqual(byTag(root, 'button'), []);
    assert.deepEqual(byClass(root, 'actions'), []);
  });
});

describe('the error', () => {
  test('shows its text and nothing else', () => {
    for (const [locale, text] of [
      ['en', 'This result could not be displayed.'],
      ['fr', "Ce résultat n'a pas pu être affiché."],
    ] as const) {
      const root = shown({ kind: 'error', locale });
      assert.equal(inside(root).attributes.get('data-state'), 'error');
      assert.equal(textOf(root), text);
      assert.deepEqual(
        tree(root).map((node) => inside(node).tag),
        ['div', 'div', 'p'],
      );
      assert.equal(textOf(byClass(root, 'err')[0]), text);
    }
  });

  test('replaces a card shown before', () => {
    const root = fakeElement('div');
    mount(root as HTMLElement, { kind: 'card', view: cardView(INES, 'en') }, options());
    assert.equal(byTag(root, 'img').length, 1);
    mount(root as HTMLElement, { kind: 'error', locale: 'en' }, options());
    assert.equal(textOf(root), 'This result could not be displayed.');
    assert.deepEqual(byTag(root, 'img'), []);
    assert.deepEqual(byTag(root, 'button'), []);
    assert.equal(inside(root).steps.filter((step) => step[0] === 'replaceChildren').length, 2);
  });
});
