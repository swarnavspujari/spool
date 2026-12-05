// @ts-check
/**
 * Tests for the place of a save in the texts of the toast (src/page/toast.js). A page script
 * cannot import src/lib/labels.js, so the toast has its own `placeLabel`. The toast and the helper
 * must give the same text, so these tests run both on the same input: in the caption of a saved
 * capture, after a press on Save, and in the warning about a folder.
 * Split out of labels.test.js.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { downloadsPlace, formatSaveLabel } from '../../src/lib/labels.js';
import { shortcutParts } from '../../src/options/form-model.js';
import { PICTURES_PLACE } from '../../src/options/setup-model.js';
import { ERR, MSG, PROTOCOL_VERSION, TARGET } from '../../src/shared/protocol.js';
import { findAll, findOne, flush, setupCards, textOf } from '../helpers/fake-card-dom.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const BASE_CONFIG = Object.freeze({
  protocolVersion: PROTOCOL_VERSION,
  sessionId: SESSION,
  msg: MSG,
  err: ERR,
  target: TARGET,
});

/** @param {Record<string, unknown>} [more] */
function summary(more = {}) {
  return {
    sessionId: SESSION,
    title: 'Draft 3 review',
    createdAt: Date.now(),
    widthPx: 1500,
    heightPx: 2210,
    tileCount: 1,
    tileTier: 'standard',
    fitsOneImage: true,
    fullBytes: 1000,
    thumbnailPngBase64: 'iVBORw0KGgo=',
    thumbnailWidthPx: 320,
    thumbnailHeightPx: 480,
    save: { location: 'none', label: 'Not saved', files: 0, needsPermission: false },
    warnings: [],
    ...more,
  };
}

/** A long capture: five AI screenshots. @param {Record<string, unknown>} [more] */
function longSummary(more = {}) {
  return summary({ heightPx: 9000, tileCount: 5, fitsOneImage: false, ...more });
}

/**
 * Shows a toast and gives its card.
 * @param {Record<string, unknown>} info
 * @param {Record<string, unknown>} [config]
 * @param {Record<string, (msg: any) => unknown>} [replies]
 */
function showToast(info, config = {}, replies = {}) {
  const t = setupCards({ files: ['src/page/ui-kit.js', 'src/page/toast.js'], replies });
  t.ns.toast.show({ config: { ...BASE_CONFIG, ...config }, summary: info, copy: 'copied' });
  const host = t.hosts().at(-1);
  assert.ok(host, 'a toast host is on screen');
  const root = t.rootOf(host);
  const byClass = (/** @type {string} */ name) => findAll(root, (e) => e.className === name);
  return { t, root, byClass };
}

describe('toast.js and labels.js agree', () => {
  const labels = [
    'Downloads/Spool',
    'Downloads/My Shots',
    'Screenshots',
    'Pictures › Screenshots',
    'Pictures/Screenshots',
    '/Downloads//Spool/',
    'Downloads / Spool',
  ];

  for (const label of labels) {
    it(`the short toast shows "${label}" as the helper does`, () => {
      const { byClass } = showToast(
        summary({ save: { location: 'downloads', label, files: 1, needsPermission: false } }),
      );
      assert.equal(textOf(byClass('caption')[0]), `1,500 × 2,210 px · Saved to ${formatSaveLabel(label)}`);
    });

    it(`the long toast shows "${label}" as the helper does`, () => {
      const { byClass } = showToast(
        longSummary({ save: { location: 'folder', label, files: 6, needsPermission: false } }),
      );
      assert.equal(
        textOf(byClass('caption')[0]),
        `5 AI screenshots · 1,500 × 9,000 px · Saved to ${formatSaveLabel(label)}`,
      );
    });

    it(`after a press on Save the caption shows "${label}" as the helper does`, async () => {
      const { t, root, byClass } = showToast(summary(), {}, {
        [MSG.PAGE_SAVE]: () => ({
          ok: true,
          save: { location: 'folder', label, files: 2, needsPermission: false },
          opened: false,
        }),
      });
      findOne(root, (e) => e.tagName === 'BUTTON' && textOf(e) === 'Save', 'Save').dispatch('click');
      await flush();
      assert.equal(textOf(byClass('caption')[0]), `1,500 × 2,210 px · Saved to ${formatSaveLabel(label)}`);
      assert.equal(t.consoleErrors.length, 0);
    });

    it(`the warning about the folder names "${label}" as the helper does`, () => {
      const { root } = showToast(
        summary({
          save: { location: 'none', label: 'Not saved', files: 0, needsPermission: true, folderLabel: label },
        }),
        { settings: { autoSave: true } },
      );
      assert.equal(
        textOf(findOne(root, (e) => e.className === 'problem', 'problem')),
        `Not saved: ${formatSaveLabel(label)} needs your permission.`,
      );
    });
  }

  it('an empty label of a save that wrote files falls back to "Downloads"', () => {
    const { byClass } = showToast(
      summary({ save: { location: 'downloads', label: '', files: 1, needsPermission: false } }),
    );
    assert.equal(textOf(byClass('caption')[0]), '1,500 × 2,210 px · Saved to Downloads');
  });

  it('a save in Downloads is named as Settings names it', () => {
    const { byClass } = showToast(
      summary({ save: { location: 'downloads', label: 'Downloads/Spool', files: 1, needsPermission: false } }),
    );
    assert.ok(textOf(byClass('caption')[0]).endsWith(`Saved to ${downloadsPlace('Spool')}`));
  });

  it('the folder that Settings sets up shows under the same name in the toast', () => {
    const { byClass } = showToast(
      longSummary({ save: { location: 'folder', label: 'Pictures/Screenshots', files: 6, needsPermission: false } }),
    );
    assert.ok(textOf(byClass('caption')[0]).endsWith(`Saved to ${PICTURES_PLACE}`));
  });

  it('the save state is never part of the caption when nothing was saved and auto-save is off', () => {
    const { byClass } = showToast(longSummary());
    assert.equal(textOf(byClass('caption')[0]), '5 AI screenshots · 1,500 × 9,000 px');
  });
});

describe('toast.js: the keys of the long toast are split as Settings splits them', () => {
  for (const key of ['Alt+Shift+V', 'Ctrl+Shift+9', 'Ctrl+Period', 'MacCtrl+Shift+V']) {
    it(`"${key}" gives one keycap for each part`, () => {
      const { root } = showToast(longSummary(), { shortcuts: { start: 'Alt+Shift+S', insert: key } });
      const hint = findOne(root, (e) => e.className === 'hint', 'hint');
      assert.deepEqual(findAll(hint, (e) => e.tagName === 'KBD').map(textOf), shortcutParts(key));
    });
  }

  it('no key: no keycap in the block', () => {
    const { root } = showToast(longSummary(), { shortcuts: { start: 'Alt+Shift+S', insert: '' } });
    const hint = findOne(root, (e) => e.className === 'hint', 'hint');
    assert.equal(findAll(hint, (e) => e.tagName === 'KBD').length, 0);
    assert.deepEqual(shortcutParts(''), []);
  });
});
