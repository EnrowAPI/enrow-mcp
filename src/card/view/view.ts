/**
 * Entry of the page of `show_contact_card` (MCP Apps). The host loads the page
 * in a sandboxed frame and passes it the result of the tool; the `App` class
 * of the SDK speaks the protocol. The page makes no request of its own: the
 * only resource it loads is the image of the logo.
 */
import {
  App,
  type McpUiHostContext,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { ContactCard } from '../types.js';
import { type Locale, localeOf } from './i18n.js';
import { type Theme, cardView, shownFor } from './model.js';
import { type MountState, mount } from './mount.js';

type Shown = { kind: 'skeleton' } | { kind: 'card'; card: ContactCard } | { kind: 'error' };

const root = document.getElementById('root') ?? document.body;
let shown: Shown = { kind: 'skeleton' };
let locale: Locale = 'en';
let theme: Theme = 'light';
let canCopy = true;
let fontsApplied = false;

function stateOf(value: Shown): MountState {
  return value.kind === 'card' ? { kind: 'card', view: cardView(value.card, locale) } : { kind: value.kind, locale };
}

function render(): void {
  const options = {
    theme,
    canCopy,
    onCopyUnavailable: () => {
      canCopy = false;
    },
  };
  try {
    mount(root, stateOf(shown), options);
  } catch {
    // A result the card cannot read is shown as an error, never as a blank frame.
    shown = { kind: 'error' };
    mount(root, { kind: 'error', locale }, options);
  }
}

/** Theme, styles, fonts, language and safe area of the host; redraws when the theme or the language changes. */
function applyContext(context: McpUiHostContext | undefined): void {
  if (!context) return;
  const before = `${theme}/${locale}`;
  if (context.theme === 'light' || context.theme === 'dark') {
    applyDocumentTheme(context.theme);
    theme = context.theme;
  }
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (!fontsApplied && context.styles?.css?.fonts) {
    applyHostFonts(context.styles.css.fonts);
    fontsApplied = true;
  }
  locale = localeOf(context.locale);
  document.documentElement.setAttribute('lang', locale);
  const insets = context.safeAreaInsets;
  if (insets) {
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      const value = Number.isFinite(insets[side]) ? Math.max(0, insets[side]) : 0;
      document.documentElement.style.setProperty(`--safe-area-${side}`, `${value}px`);
    }
  }
  if (`${theme}/${locale}` !== before) render();
}

const app = new App({ name: 'Enrow contact card', version: '1' }, {});

app.ontoolinput = () => {
  shown = { kind: 'skeleton' };
  render();
};
app.ontoolresult = (result) => {
  shown = shownFor(result);
  render();
};
app.ontoolcancelled = () => {
  shown = { kind: 'error' };
  render();
};
// The SDK merges the change into its host context before this runs.
app.onhostcontextchanged = () => applyContext(app.getHostContext());
app.onteardown = () => ({});

// Until the host gives its theme (a host may give none), the theme of the
// system; the theme of the host wins as soon as it comes.
theme = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
applyDocumentTheme(theme);
render();
app.connect().then(
  () => applyContext(app.getHostContext()),
  () => {
    // No host answered the handshake: the skeleton stays.
  },
);
