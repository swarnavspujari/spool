// @ts-check
/**
 * The words and the choices of the welcome page and the addresses of the options page (src/options/
 * setup-model.js), and the checks of the markup and the styles that no browser run covers here:
 * every element that a script needs exists, the folder link of the welcome page is 44 px high, and
 * the colors that carry text pass the contrast rule in both color schemes.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { targetPlace } from '../../src/lib/labels.js';
import {
  PICTURES_PLACE,
  describeRoute,
  describeWelcome,
  platformKind,
  richParts,
  systemWords,
} from '../../src/options/setup-model.js';

describe('platformKind and systemWords', () => {
  it('knows Windows, Mac and Linux from the platform string of the browser', () => {
    assert.equal(platformKind('Win32'), 'windows');
    assert.equal(platformKind('Windows'), 'windows');
    assert.equal(platformKind('MacIntel'), 'mac');
    assert.equal(platformKind('macOS'), 'mac');
    assert.equal(platformKind('Linux x86_64'), 'linux');
    assert.equal(platformKind('CrOS'), 'linux');
    assert.equal(platformKind(''), 'linux');
    assert.equal(platformKind(undefined), 'linux');
  });

  it('names the paste key and the key for text only', () => {
    assert.deepEqual(systemWords('windows'), { paste: 'Ctrl+V', plainPaste: 'Ctrl+Shift+V' });
    assert.deepEqual(systemWords('mac'), { paste: '⌘V', plainPaste: '⌘⇧V' });
    assert.deepEqual(systemWords('linux'), { paste: 'Ctrl+V', plainPaste: 'Ctrl+Shift+V' });
  });
});

describe('describeWelcome', () => {
  const view = describeWelcome({ platform: 'windows', startKey: 'Alt+Shift+S', insertKey: 'Alt+Shift+V' });

  it('the welcome page teaches the two keys and does not ask for a folder', () => {
    assert.equal(view.heading, 'Welcome to Spool');
    assert.deepEqual(view.steps, [
      'Press **Alt+Shift+S** and choose the area. Spool scrolls it for you.',
      'Press **Copy**. Screenshot 1 is on your clipboard.',
      'Paste it in your chat.',
    ]);
    // The button that the step names is the one the control bar shows with the default settings.
    const overlay = readFileSync(new URL('../../src/page/overlay.js', import.meta.url), 'utf8');
    const copy = /copy: \{ text: '([^']+)'/.exec(overlay)?.[1];
    assert.equal(copy, 'Copy');
    assert.match(overlay, /copyOnDone = true, autoSave = false/, 'copy only is the default');
    assert.ok(view.steps[1]?.startsWith(`Press **${copy}**.`));
    assert.equal(
      view.rest,
      'For the rest, press **Alt+Shift+V** there, click 1, then paste once per screenshot.',
    );
    // One quiet line about files, and it leads to Settings: the page has no folder button.
    assert.deepEqual(view.files, {
      text: 'Want files as well?',
      link: 'Choose a folder in Settings.',
      hash: 'save',
    });
    const all = [view.heading, ...view.steps, view.rest, view.note].join(' ');
    assert.doesNotMatch(all, /folder|Downloads|Pictures|saved|Reconnect|You're set/i);
    assert.doesNotMatch(all, /\b(tile|tray|shelf|insert)s?\b/i);
  });

  it('the paste key note names the key of the system and the one that drops the image', () => {
    assert.equal(
      view.note,
      'Paste with Ctrl+V. Ctrl+Shift+V pastes text only, so the image would vanish.',
    );
    assert.equal(
      describeWelcome({ platform: 'mac' }).note,
      'Paste with ⌘V. ⌘⇧V pastes text only, so the image would vanish.',
    );
  });

  it('every sentence is short and no text holds markup', () => {
    for (const platform of /** @type {const} */ (['windows', 'mac', 'linux'])) {
      for (const keys of [{}, { startKey: '', insertKey: '' }]) {
        const v = describeWelcome({ platform, ...keys });
        const texts = [v.heading, ...v.steps, v.rest, v.note, v.files.text, v.files.link];
        for (const text of texts) {
          assert.doesNotMatch(text, /[<>&]/, text);
          for (const sentence of text.replace(/\*\*/g, '').split(/(?<=[.?!])\s+/)) {
            assert.ok(sentence.split(/\s+/).length <= 25, `Sentence is too long: ${sentence}`);
          }
        }
      }
    }
  });
});

describe('describeRoute: what each address of the options page shows', () => {
  it('#welcome is the welcome page', () => {
    assert.deepEqual(describeRoute('#welcome'), { view: 'welcome', target: null });
  });

  it('#reconnect, #setup and #save land on the folder block of the settings', () => {
    for (const hash of ['#reconnect', '#setup', '#save']) {
      assert.deepEqual(describeRoute(hash), { view: 'settings', target: 'folder' }, hash);
    }
  });

  it('no address, and an address that nobody knows, show the settings', () => {
    for (const hash of ['', '#', '#nothing', '#welcome2']) {
      assert.deepEqual(describeRoute(hash), { view: 'settings', target: null }, hash);
    }
  });
});

describe('richParts and the places', () => {
  it('splits text at ** into plain and bold parts', () => {
    assert.deepEqual(richParts('Press **Open**, then **Edit files** now.'), [
      { text: 'Press ', strong: false },
      { text: 'Open', strong: true },
      { text: ', then ', strong: false },
      { text: 'Edit files', strong: true },
      { text: ' now.', strong: false },
    ]);
    assert.deepEqual(richParts('plain'), [{ text: 'plain', strong: false }]);
    assert.deepEqual(richParts(''), []);
  });

  it('the places use one separator everywhere', () => {
    assert.equal(PICTURES_PLACE, 'Pictures › Screenshots');
    assert.equal(targetPlace('Pictures', ['Screenshots']), PICTURES_PLACE);
    assert.equal(targetPlace('Screenshots', []), 'Screenshots');
    assert.equal(targetPlace('', ['Screenshots']), 'Screenshots', 'the root of a drive has no name');
    assert.equal(targetPlace('Work', ['A', 'B']), 'Work › A › B');
  });
});

// ---------------------------------------------------------------------------------------------
// Markup and styles
// ---------------------------------------------------------------------------------------------

const read = (/** @type {string} */ path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const HTML = read('src/options/options.html');
const CSS = read('src/options/options.css');
const BASE_CSS = read('src/ui/base.css');
const TOKENS = read('src/ui/tokens.css');

describe('options.html has every element that the scripts need', () => {
  for (const file of ['src/options/setup-ui.js', 'src/options/options.js']) {
    it(`${file}`, () => {
      const source = read(file);
      const ids = [...source.matchAll(/byId\('([^']+)'/g)].map((m) => m[1]);
      assert.ok(ids.length > 0);
      for (const id of ids) {
        assert.match(HTML, new RegExp(`\\bid="${id}"`), `#${id}`);
      }
    });
  }

  it('the welcome page starts hidden, and its heading can take focus', () => {
    assert.match(HTML, /<div id="welcome" class="welcome" hidden>/);
    assert.match(HTML, /id="welcome-heading"[^>]*tabindex="-1"/);
  });

  it('the welcome page has no folder button, and the reconnect card is gone', () => {
    const welcome = /<div id="welcome"[\s\S]*?<\/div>\s*<div id="settings-view"/.exec(HTML)?.[0] ?? '';
    assert.ok(welcome.length > 0);
    // The one button is the link to Settings.
    assert.deepEqual([...welcome.matchAll(/<button\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]), [
      'welcome-files-link',
    ]);
    assert.doesNotMatch(HTML, /id="reconnect|welcome-actions|welcome-callout|keeping-/);
    const source = read('src/options/setup-ui.js');
    assert.doesNotMatch(source, /showDirectoryPicker|requestPermission|first-save/);
  });

  it('the settings have the groups of the owner, and the shortcut rows are named for pasting', () => {
    const model = read('src/options/form-model.js');
    for (const title of ['Capture', 'Screenshots', 'Saving']) {
      assert.match(model, new RegExp(`title: '${title}'`), title);
    }
    assert.ok(!/Save location|Output/.test(model.replace(/@property[^\n]*/g, '')), 'old group titles');
  });
});

describe('styles: 44 px targets, focus, motion', () => {
  it('the link of the welcome page is 44 px high', () => {
    assert.match(CSS, /\.welcome \.sp-btn-link\s*\{[^}]*min-height:\s*44px/);
  });

  it('keeps the focus ring and removes motion for people who ask', () => {
    assert.match(BASE_CSS, /:focus-visible\s*\{[^}]*box-shadow/);
    assert.match(TOKENS, /prefers-reduced-motion: reduce[\s\S]*--dur-base:\s*0\.01ms/);
  });

  it('the system font comes first, with the Segoe UI family behind it', () => {
    const text = /--font-text:\s*([^;]+);/.exec(TOKENS)?.[1] ?? '';
    assert.ok(text.trim().startsWith('system-ui, -apple-system,'), text);
    assert.match(text, /'Segoe UI Variable Text'.*'Segoe UI'/s);
    const display = /--font-display:\s*([^;]+);/.exec(TOKENS)?.[1] ?? '';
    assert.ok(display.trim().startsWith('system-ui, -apple-system,'), display);
  });
});

describe('styles: text colors pass the contrast rule (4.5 to 1) in both color schemes', () => {
  /** @param {string} css @returns {Record<string, string>} */
  function tokensOf(css) {
    /** @type {Record<string, string>} */
    const out = {};
    for (const m of css.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1] ?? ''] = m[2] ?? '';
    return out;
  }
  const light = tokensOf(TOKENS.slice(0, TOKENS.indexOf('@media (prefers-color-scheme: dark)')));
  const darkOnly = tokensOf(
    TOKENS.slice(
      TOKENS.indexOf('@media (prefers-color-scheme: dark)'),
      TOKENS.indexOf('/* Reduced motion'),
    ),
  );
  const dark = { ...light, ...darkOnly };

  /** @param {string} hex */
  function luminance(hex) {
    const channel = (/** @type {number} */ i) => {
      const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  }
  /** @param {string} a @param {string} b */
  function ratio(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
  }

  // Text color on the ground that the welcome page and the folder block put it on.
  const pairs = [
    ['text', 'bg'],
    ['text', 'surface'],
    ['muted', 'bg'],
    ['muted', 'surface'],
    ['on-accent', 'accent'],
    ['on-accent', 'accent-hover'],
    ['text', 'accent-tint'],
    ['accent-text', 'surface'],
    ['accent-text', 'bg'],
    ['danger', 'danger-bg'],
    ['muted', 'hover'],
    ['text', 'hover'],
  ];
  for (const [scheme, tokens] of /** @type {const} */ ([
    ['light', light],
    ['dark', dark],
  ])) {
    for (const [fg, bg] of pairs) {
      it(`${scheme}: ${fg} on ${bg}`, () => {
        const a = tokens[fg ?? ''];
        const b = tokens[bg ?? ''];
        assert.ok(a && b, `${fg} and ${bg} are tokens`);
        assert.ok(ratio(a, b) >= 4.5, `${fg} on ${bg} is ${ratio(a, b).toFixed(2)} to 1`);
      });
    }
  }
});
