// @ts-check
/**
 * Tests for the keys in the texts of the cards (`keysOf`, `withKeys` in src/page/ui-kit.js) and
 * for `raise()` of the card host. The page is the fake one of test/helpers/fake-card-dom.js.
 * (This file took the place of ui-kit-paste.test.js: the search for a message box and the batches
 * of the synthetic paste are gone with version 2.)
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakePopoverElement, setupCards } from '../helpers/fake-card-dom.js';

/** @param {Parameters<typeof setupCards>[0]} [options] */
function page(options = { files: ['src/page/ui-kit.js'] }) {
  const t = setupCards({ ...options, files: options.files ?? ['src/page/ui-kit.js'] });
  return { t, ui: /** @type {any} */ (t.ns.ui) };
}

describe('ui.keysOf and ui.withKeys', () => {
  it('uses the keys that the worker wrote for the system: "⌃⇧V" and "⌘V" on a Mac', () => {
    const { ui } = page();
    const config = {
      keys: {
        start: { parts: ['⌃', '⇧', 'S'], text: '⌃⇧S' },
        insert: { parts: ['⌃', '⇧', 'V'], text: '⌃⇧V' },
        paste: { parts: ['⌘', 'V'], text: '⌘V' },
      },
    };
    assert.deepEqual(JSON.parse(JSON.stringify(ui.keysOf(config, 'insert'))), config.keys.insert);
    assert.deepEqual(JSON.parse(JSON.stringify(ui.keysOf(config, 'paste'))), config.keys.paste);
    assert.equal(ui.withKeys(config, 'A newer capture exists. Press Alt+Shift+V again.'),
      'A newer capture exists. Press ⌃⇧V again.');
    assert.equal(ui.withKeys(config, 'This capture has expired here. Press Alt+Shift+V again.'),
      'This capture has expired here. Press ⌃⇧V again.');
    assert.equal(ui.withKeys(config, 'Nothing to paste yet. Press Alt+Shift+S to spool a page.'),
      'Nothing to paste yet. Press ⌃⇧S to spool a page.');
  });

  it('keeps replacing the keys in the text that a version 1 worker still sends', () => {
    const { ui } = page();
    const config = { shortcuts: { start: 'Ctrl+Shift+Y', insert: 'Ctrl+Shift+I' } };
    assert.equal(ui.withKeys(config, 'Nothing to insert yet. Press Alt+Shift+S to spool a page.'),
      'Nothing to insert yet. Press Ctrl+Shift+Y to spool a page.');
  });

  it('a config from an older worker has no `keys`: the shortcuts are split at "+"', () => {
    const { ui } = page();
    const config = { shortcuts: { start: 'Ctrl+Shift+Y', insert: 'Ctrl+Shift+I' } };
    assert.deepEqual(JSON.parse(JSON.stringify(ui.keysOf(config, 'insert'))), {
      parts: ['Ctrl', 'Shift', 'I'],
      text: 'Ctrl+Shift+I',
    });
    assert.deepEqual(JSON.parse(JSON.stringify(ui.keysOf({}, 'start'))), {
      parts: ['Alt', 'Shift', 'S'],
      text: 'Alt+Shift+S',
    });
  });

  it('a command with no key has no parts, and the words name no key and no "insert"', () => {
    const { ui } = page();
    const config = { keys: { start: { parts: [], text: '' }, insert: { parts: [], text: '' } } };
    assert.deepEqual(JSON.parse(JSON.stringify(ui.keysOf(config, 'insert'))), { parts: [], text: '' });
    assert.equal(ui.withKeys(config, 'Press Alt+Shift+V again.'), 'Open the last capture here again.');
    assert.equal(
      ui.withKeys(config, 'Press Alt+Shift+S to spool a page.'),
      'Click the Spool button to spool a page.',
    );
  });

  it('a text without the default keys stays as it is', () => {
    const { ui } = page();
    const config = { shortcuts: { start: 'Ctrl+Shift+Y', insert: 'Ctrl+Shift+I' } };
    assert.equal(ui.withKeys(config, 'A newer capture replaced this one.'), 'A newer capture replaced this one.');
    assert.equal(ui.withKeys(undefined, 'Press Alt+Shift+V again.'), 'Press Alt+Shift+V again.');
  });

  it('the Paste key of a config without keys follows the platform: ⌘V on a Mac, Ctrl+V elsewhere', () => {
    for (const [platform, text] of [
      ['MacIntel', '⌘V'],
      ['iPad', '⌘V'],
      ['Win32', 'Ctrl+V'],
      ['Linux x86_64', 'Ctrl+V'],
    ]) {
      const { ui } = page({ files: ['src/page/ui-kit.js'], platform });
      assert.equal(ui.keysOf({}, 'paste').text, text, String(platform));
    }
  });

  it('cuts a key that is too long, and ignores a value that is not text', () => {
    const { ui } = page();
    const long = { keys: { insert: { parts: ['x'.repeat(50)], text: 'y'.repeat(100) } } };
    const got = ui.keysOf(long, 'insert');
    assert.equal(got.parts[0].length, 20);
    assert.equal(got.text.length, 40);
    const bad = { keys: { insert: { parts: [7, 'V', null], text: 'V' } } };
    assert.deepEqual(JSON.parse(JSON.stringify(ui.keysOf(bad, 'insert').parts)), ['V']);
  });
});

describe('the card host can put itself above the page', () => {
  it('raise() hides the popover and shows it again, which puts it last in the top layer', () => {
    const t = setupCards({ files: ['src/page/ui-kit.js'] });
    const card = t.ns.ui.createCardHost('');
    const host = /** @type {FakePopoverElement} */ (/** @type {unknown} */ (card.host));
    const before = { shown: host.shown, hidden: host.hidden };
    card.raise();
    assert.equal(host.hidden, before.hidden + 1);
    assert.equal(host.shown, before.shown + 1);
  });

  it('raise() after destroy does nothing, and never throws', () => {
    const t = setupCards({ files: ['src/page/ui-kit.js'] });
    const card = t.ns.ui.createCardHost('');
    const host = /** @type {FakePopoverElement} */ (/** @type {unknown} */ (card.host));
    card.destroy();
    const shown = host.shown;
    assert.doesNotThrow(() => card.raise());
    assert.equal(host.shown, shown);
  });

  it('a browser without popovers: raise() does nothing', () => {
    const t = setupCards({ files: ['src/page/ui-kit.js'], popover: false });
    const card = t.ns.ui.createCardHost('');
    assert.doesNotThrow(() => card.raise());
  });
});
