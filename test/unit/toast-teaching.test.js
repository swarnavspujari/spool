// @ts-check
/**
 * Tests for what the toast of a long capture teaches (src/page/toast.js): the route into a chat
 * in a tinted block, with the keys of the system (a Mac: ⌘V and ⌃⇧V), and the words that
 * version 2 must not use any more ("insert", "tile", the drag hint, the folder of the files).
 * Same fake page as toast.test.js.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import { findAll, findOne, flush, setupCards, textOf } from '../helpers/fake-card-dom.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const PNG_BASE64 = 'iVBORw0KGgo=';

const MAC_KEYS = Object.freeze({
  start: { parts: ['⌃', '⇧', 'S'], text: '⌃⇧S' },
  insert: { parts: ['⌃', '⇧', 'V'], text: '⌃⇧V' },
  paste: { parts: ['⌘', 'V'], text: '⌘V' },
});

/** @param {Record<string, unknown>} [more] */
function config(more = {}) {
  return { protocolVersion: PROTOCOL_VERSION, sessionId: SESSION, msg: MSG, err: ERR, target: TARGET, ...more };
}

/** A long capture: five AI screenshots. @param {Record<string, unknown>} [more] */
function longSummary(more = {}) {
  return {
    sessionId: SESSION,
    title: 'Draft 3 review',
    createdAt: Date.now(),
    widthPx: 1500,
    heightPx: 9000,
    tileCount: 5,
    tileTier: 'standard',
    fitsOneImage: false,
    fullBytes: 1000,
    thumbnailPngBase64: PNG_BASE64,
    thumbnailWidthPx: 320,
    thumbnailHeightPx: 480,
    save: { location: 'none', label: 'Not saved', files: 0, needsPermission: false },
    warnings: [],
    ...more,
  };
}

/**
 * @param {{ cfg?: Record<string, unknown>, info?: Record<string, unknown>,
 *   copy?: 'pending' | 'copied' | 'failed' | 'skipped' | 'toolarge',
 *   replies?: Record<string, (msg: any) => unknown>, platform?: string }} [options]
 */
function show({ cfg = {}, info = longSummary(), copy = 'copied', replies = {}, platform } = {}) {
  const t = setupCards({
    files: ['src/page/ui-kit.js', 'src/page/toast.js'],
    replies: { [MSG.PAGE_GET_TILE]: () => ({ ok: true, pngBase64: PNG_BASE64 }), ...replies },
    platform,
  });
  const handle = t.ns.toast.show({ config: config(cfg), summary: info, copy });
  const host = /** @type {import('../helpers/fake-card-dom.js').FakeElement} */ (t.hosts().at(-1));
  const root = t.rootOf(host);
  const byClass = (/** @type {string} */ name) => findAll(root, (e) => e.className === name);
  return {
    t,
    handle,
    host,
    root,
    byClass,
    title: () => textOf(findOne(root, (e) => e.className === 'title', 'title')),
    text: () => textOf(root),
    hint: () => textOf(byClass('hint')[0]),
    chip: (/** @type {number} */ n) =>
      /** @type {import('../helpers/fake-card-dom.js').FakeElement} */ (byClass('chip')[n - 1]),
    caps: () => findAll(findOne(root, (e) => e.className === 'hint', 'hint'), (e) => e.tagName === 'KBD').map(textOf),
  };
}

describe('the long toast teaches the route into a chat', () => {
  it('the title says which screenshot is on the clipboard, of how many', () => {
    assert.equal(show().title(), 'Screenshot 1 of 5 is on your clipboard');
  });

  it('the block: paste, click the next number; in another tab the key, then one paste per screenshot', () => {
    const toast = show();
    assert.equal(
      toast.hint(),
      'Paste it, then click 2 for the next one. In another tab: press Alt+Shift+V, then paste once per screenshot.',
    );
    const hint = findOne(toast.root, (e) => e.className === 'hint', 'hint');
    assert.equal(hint.tagName, 'P');
    assert.equal(findAll(hint, (e) => e.tagName === 'SVG').length, 1, 'an icon leads the block');
  });

  it('on a PC the keycaps have a "+" between them', () => {
    const toast = show();
    assert.deepEqual(toast.caps(), ['Alt', 'Shift', 'V']);
    const keys = findOne(toast.root, (e) => e.className === 'keys', 'keys');
    assert.deepEqual(keys.children.map((c) => textOf(c)), ['Alt', '+', 'Shift', '+', 'V']);
  });

  it('on a Mac the key is the key of the Mac, one keycap for each glyph and no "+"', () => {
    const toast = show({ cfg: { keys: MAC_KEYS } });
    assert.deepEqual(toast.caps(), ['⌃', '⇧', 'V']);
    assert.equal(
      toast.hint(),
      'Paste it, then click 2 for the next one. In another tab: press ⌃⇧V, then paste once per screenshot.',
    );
  });

  it('the keycaps follow the real key of the user', () => {
    const toast = show({ cfg: { shortcuts: { start: 'Alt+Shift+S', insert: 'Ctrl+Shift+9' } } });
    assert.deepEqual(toast.caps(), ['Ctrl', 'Shift', '9']);
  });

  it('names no key when the command has none, and says what to do', () => {
    const toast = show({ cfg: { shortcuts: { start: 'Alt+Shift+S', insert: '' } } });
    assert.equal(
      toast.hint(),
      'Paste it, then click 2 for the next one. In another tab: set a shortcut for Spool in your ' +
        'browser, then use it to paste the rest.',
    );
    assert.deepEqual(toast.caps(), []);
  });

  it('the block follows the tray: the next number, the last one, and nothing on the clipboard', async () => {
    const toast = show();
    toast.chip(3).dispatch('click');
    await flush();
    assert.ok(toast.hint().startsWith('Paste it, then click 4 for the next one.'));
    toast.chip(5).dispatch('click');
    await flush();
    assert.ok(toast.hint().startsWith('Paste it. In another tab:'), toast.hint());
    const nothing = show({ copy: 'skipped' });
    assert.ok(nothing.hint().startsWith('Click 1, paste it, then click the next number.'));
    const failed = show({ copy: 'failed' });
    assert.ok(failed.hint().startsWith('Click 1, paste it, then click the next number.'));
  });

  it('a short toast has no block: its hint is "Paste" with the keycaps of the system', () => {
    const short = longSummary({ tileCount: 1, heightPx: 2000, fitsOneImage: true });
    const pc = show({ info: short });
    assert.equal(pc.byClass('hint').length, 0);
    assert.equal(textOf(pc.byClass('paste small')[0]), 'PasteCtrlV');
    const mac = show({ info: short, cfg: { keys: MAC_KEYS } });
    assert.equal(textOf(mac.byClass('paste small')[0]), 'Paste⌘V');
    const found = show({ info: short, platform: 'MacIntel' });
    assert.equal(textOf(found.byClass('paste small')[0]), 'Paste⌘V', 'by the platform, without keys in the config');
  });

  it('a key from the config is text only', () => {
    const evil = '<b>V</b>';
    const toast = show({ cfg: { keys: { ...MAC_KEYS, insert: { parts: [evil], text: evil } } } });
    assert.deepEqual(toast.caps(), [evil]);
    assert.ok(!toast.t.createdTags.includes('b'));
  });
});

describe('the words of version 1 are gone from the toast', () => {
  const saves = [
    { location: 'none', label: 'Not saved', files: 0, needsPermission: false },
    { location: 'folder', label: 'Pictures/Screenshots', files: 6, needsPermission: false },
    { location: 'downloads', label: 'Downloads/Spool', files: 6, needsPermission: false },
  ];

  it('no "insert", no "tile", no drag hint and no folder of the files, in any state', () => {
    for (const save of saves) {
      for (const copy of /** @type {const} */ (['pending', 'copied', 'failed', 'skipped', 'toolarge'])) {
        for (const tileCount of [1, 5, 26]) {
          const toast = show({
            info: longSummary({ save, tileCount }),
            copy,
            cfg: { settings: { autoSave: true, saveTiles: true } },
          });
          const text = toast.text();
          assert.equal(/insert|tile|shelf|tray|drag|Spool for AI|Long capture\?/i.test(text), false, text);
        }
      }
    }
  });

  it('the names and the tooltips of the buttons do not use them either', () => {
    const toast = show({ info: longSummary({ tileCount: 26, save: saves[2] }) });
    for (const button of findAll(toast.root, (e) => e.tagName === 'BUTTON')) {
      const said = `${button.attributes.get('aria-label') ?? ''} ${button.title}`;
      assert.equal(/insert|tile|shelf|tray|drag/i.test(said), false, said);
    }
  });

  it('the toast keeps no copy of the folder name of the files', () => {
    for (const file of ['src/page/toast.js', 'src/page/shelf.js']) {
      const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
      assert.equal(/TILES_FOLDER|Spool for AI/.test(source), false, file);
    }
  });

  it('a capture that version 1 called too tall to copy: the screenshots are ready, and nothing claims a copy', () => {
    const toast = show({ copy: 'toolarge' });
    assert.equal(toast.title(), '5 screenshots ready');
    assert.equal(toast.byClass('chip').length, 5);
    assert.ok(toast.hint().startsWith('Click 1, paste it, then click the next number.'));
    assert.ok(!toast.text().includes('on your clipboard'));
  });
});
