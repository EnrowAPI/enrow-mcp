/**
 * Builds the DOM of the contact card. Every text goes through `textContent`
 * and every attribute through `setAttribute`: nothing from a result is ever
 * parsed as markup. The one exception is the SVG of a flag, a constant of the
 * bundle, parsed by DOMParser as an image document.
 */
import { flagSvg } from './flags.js';
import { type Locale, t } from './i18n.js';
import { type CardAction, type CardRow, type CardView, type Theme, logoUrl } from './model.js';

export type MountState =
  /** Before any result, and while the tool runs. */
  | { kind: 'skeleton'; locale: Locale }
  | { kind: 'card'; view: CardView }
  | { kind: 'error'; locale: Locale };

export type MountOptions = {
  theme: Theme;
  /** False once copying has failed both ways: the buttons are no longer shown. */
  canCopy: boolean;
  /** Called when copying failed both ways, after the buttons were removed. */
  onCopyUnavailable: () => void;
};

/** How long a button says "Copied" after a copy. */
const COPIED_MS = 1500;
const SVG_NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, classes: string[] = [], content?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (classes.length > 0) node.classList.add(...classes);
  if (content !== undefined) node.textContent = content;
  return node;
}

function svg(tag: string, attributes: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

/** The "copy" icon of the buttons: two rounded squares, drawn with the color of the text. */
function copyIcon(): SVGElement {
  const icon = svg('svg', {
    class: 'ico',
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
    focusable: 'false',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.4',
  });
  icon.append(
    svg('rect', { x: '5.5', y: '5.5', width: '8', height: '8', rx: '1.6' }),
    svg('path', { d: 'M10.5 3.5v-.4A1.6 1.6 0 0 0 8.9 1.5H3.1A1.6 1.6 0 0 0 1.5 3.1v5.8a1.6 1.6 0 0 0 1.6 1.6h.4' }),
  );
  return icon;
}

/** The flag of `code`, from the bundled set: never from the result. */
function flagElement(code: string): Element | undefined {
  const source = flagSvg(code);
  if (!source) return undefined;
  const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root.nodeName !== 'svg' || parsed.getElementsByTagName('parsererror').length > 0) return undefined;
  const flag = document.importNode(root, true);
  flag.setAttribute('class', 'flag');
  flag.setAttribute('aria-hidden', 'true');
  flag.setAttribute('focusable', 'false');
  return flag;
}

/** The logo tile: the initial, under the logo once it has loaded. */
function logoTile(view: CardView, theme: Theme): HTMLElement {
  const tile = el('div', ['logo']);
  tile.setAttribute('aria-hidden', 'true');
  tile.append(el('span', ['initial'], view.logo.initial));
  const domain = view.logo.domain;
  if (domain) {
    const img = el('img');
    img.setAttribute('alt', '');
    img.setAttribute('width', '40');
    img.setAttribute('height', '40');
    img.setAttribute('decoding', 'async');
    // Before the source: the request must leave without a Referer.
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('load', () => tile.classList.add('has-logo'), { once: true });
    img.addEventListener(
      'error',
      () => {
        tile.classList.remove('has-logo');
        img.remove();
      },
      { once: true },
    );
    img.setAttribute('src', logoUrl(domain, theme));
    tile.append(img);
  }
  return tile;
}

function row(line: CardRow): HTMLElement {
  const node = el('div', ['row']);
  node.append(el('span', ['lab'], line.label));
  const value = el('span', ['val']);
  if (line.value !== undefined) {
    const flag = line.flag ? flagElement(line.flag) : undefined;
    if (flag) value.append(flag);
    value.append(el('span', ['sel'], line.value));
  } else {
    value.classList.add('empty');
    value.textContent = line.empty ?? '';
  }
  node.append(value);
  const aside = el('span', ['aside']);
  if (line.badge) aside.append(el('span', ['badge', line.badge.tone === 'success' ? 'ok' : 'ko'], line.badge.text));
  else if (line.country) aside.append(el('span', ['country'], line.country));
  node.append(aside);
  return node;
}

/** Copies through a hidden text field and `execCommand`, for hosts without the clipboard API. */
function copyBySelection(value: string): boolean {
  const field = el('textarea', ['copy-buffer'], value);
  field.setAttribute('readonly', '');
  field.setAttribute('aria-hidden', 'true');
  field.setAttribute('tabindex', '-1');
  const previous = document.activeElement;
  document.body.append(field);
  let copied = false;
  try {
    field.select();
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  field.remove();
  window.getSelection()?.removeAllRanges();
  if (previous instanceof HTMLElement) previous.focus();
  return copied;
}

async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Refused by the host or the browser: try the older way.
  }
  return copyBySelection(value);
}

function actionsBar(actions: CardAction[], locale: Locale, options: MountOptions): HTMLElement[] {
  const bar = el('div', ['actions']);
  const status = el('span', ['sr-only']);
  status.setAttribute('aria-live', 'polite');
  for (const action of actions) {
    const button = el('button', ['btn']);
    button.setAttribute('type', 'button');
    const label = el('span', [], action.label);
    button.append(copyIcon(), label);
    let timer: ReturnType<typeof setTimeout> | undefined;
    button.addEventListener('click', async () => {
      if (await copyText(action.value)) {
        label.textContent = t(locale, 'copied');
        status.textContent = t(locale, 'copied');
        clearTimeout(timer);
        timer = setTimeout(() => {
          label.textContent = action.label;
          status.textContent = '';
        }, COPIED_MS);
      } else {
        bar.remove();
        options.onCopyUnavailable();
      }
    });
    bar.append(button);
  }
  return [bar, status];
}

function skeleton(locale: Locale): HTMLElement {
  const card = el('div', ['card']);
  card.setAttribute('aria-busy', 'true');
  const head = el('div', ['head']);
  const id = el('div', ['id']);
  id.append(el('div', ['skl', 'w60']), el('div', ['skl', 'w40', 'mt6']));
  head.append(el('div', ['logo', 'sk']), id);
  const rows = el('div', ['rows']);
  for (const [key, width] of [['email', 'w80'], ['mobile', 'w50']] as const) {
    const line = el('div', ['row']);
    const value = el('span', ['val']);
    value.append(el('span', ['skl', width]));
    line.append(el('span', ['lab'], t(locale, key)), value, el('span', ['aside']));
    rows.append(line);
  }
  card.append(head, rows);
  return card;
}

function filled(view: CardView, options: MountOptions): HTMLElement {
  const card = el('div', ['card']);
  const head = el('div', ['head']);
  const id = el('div', ['id']);
  id.append(el('div', ['name'], view.title));
  if (view.subtitle) {
    const company = el('div', ['company']);
    view.subtitle.forEach((part, index) => {
      // Spaces around the dot, so that a long subtitle wraps there first.
      if (index > 0) company.append(el('span', ['dot'], ' · '));
      company.append(el('span', [], part));
    });
    id.append(company);
  }
  head.append(logoTile(view, options.theme), id);
  card.append(head);
  if (view.rows.length > 0) {
    const rows = el('div', ['rows']);
    rows.append(...view.rows.map(row));
    card.append(rows);
  }
  if (options.canCopy && view.actions.length > 0) card.append(...actionsBar(view.actions.slice(0, 2), view.locale, options));
  return card;
}

function failed(locale: Locale): HTMLElement {
  const card = el('div', ['card']);
  card.append(el('p', ['err'], t(locale, 'error')));
  return card;
}

/** Replaces what `root` shows with `state`. */
export function mount(root: HTMLElement, state: MountState, options: MountOptions): void {
  const content =
    state.kind === 'card' ? filled(state.view, options) : state.kind === 'error' ? failed(state.locale) : skeleton(state.locale);
  root.setAttribute('data-state', state.kind);
  root.replaceChildren(content);
}
