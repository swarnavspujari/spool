// @ts-check
/**
 * Pure model of the options form: field metadata, and conversion between Settings and the
 * values of the form. No DOM and no chrome.* here, so Node can test it.
 *
 * All validation rules live in `normalizeSettings` (src/shared/settings.js). This module only
 * turns strings from form controls into the types that `normalizeSettings` expects.
 */

import { shortcutParts } from '../lib/keys.js';
import { downloadsPlace } from '../lib/labels.js';
import { TILE_DETAILS, TILE_TIERS } from '../shared/constants.js';
import { DEFAULT_SETTINGS, SETTINGS_LIMITS, normalizeSettings } from '../shared/settings.js';

/** @typedef {import('../shared/types.js').Settings} Settings */

// The keys of a shortcut text, one for each keycap (src/lib/keys.js).
export { shortcutParts };

/**
 * Values of the form controls, by setting name. Numbers are strings (like `input.value`).
 * Checkboxes are booleans. A missing key means "use the default".
 * @typedef {Readonly<Partial<Record<keyof Settings, string | boolean>>>} FormRecord
 */

/**
 * @typedef {Object} FieldBase
 * @property {keyof Settings} key
 * @property {string} group   One of GROUPS[].id.
 * @property {string} label   Short, plain English.
 * @property {string} help    One short line. Shown under the label.
 * @property {string} [noun]   The name of the setting inside a sentence ("folder name"). The
 *                             label in lower case when missing.
 */
/**
 * A number that the page shows as a list of `presets`. A saved value that is not in the list
 * (an older version, or storage that was edited) stays in the list as its own entry, so the
 * form never changes it by accident. Every preset is inside [min, max].
 * @typedef {FieldBase & { type: 'number', unit: 'px' | 'ms', presets: readonly number[],
 *   min: number, max: number, step: number, defaultValue: number }} NumberField
 */
/** @typedef {FieldBase & { type: 'boolean', defaultValue: boolean }} BooleanField */
/**
 * One choice. `aside` is a short note after the label, `detail` a second line (cards only).
 * @typedef {Object} ChoiceOption
 * @property {string} value
 * @property {string} label
 * @property {string} [aside]
 * @property {string} [detail]
 */
/**
 * @typedef {FieldBase & { type: 'choice', options: ReadonlyArray<ChoiceOption>,
 *   defaultValue: string }} ChoiceField
 */
/** @typedef {FieldBase & { type: 'text', maxLength: number, defaultValue: string }} TextField */
/** @typedef {NumberField | BooleanField | ChoiceField | TextField} FieldMeta */

/**
 * @typedef {Object} Adjustment
 * @property {keyof Settings} key
 * @property {string} label
 * @property {string} entered  What the user typed. Empty string when nothing was usable.
 * @property {string} saved    What Spool stored instead.
 */

/** Longest folder name. `normalizeSettings` cuts the name at this length. */
export const FOLDER_NAME_MAX_LENGTH = 40;

/**
 * Form sections, in display order. The page adds the "Shortcut" section itself: the browser
 * owns that key, so it is not a setting of Spool. The "Saving" section also holds the folder
 * block, which is not a setting (the handle lives in IndexedDB, see src/ui/folder-store.js).
 */
export const GROUPS = Object.freeze([
  Object.freeze({ id: 'capture', title: 'Capture' }),
  Object.freeze({ id: 'screenshots', title: 'Screenshots' }),
  Object.freeze({ id: 'saving', title: 'Saving' }),
]);

/**
 * @param {'overlapCss' | 'settleMs' | 'maxHeightCss'} key
 * @param {{ group: string, label: string, help: string, unit: 'px' | 'ms' }} text
 * @param {readonly number[]} presets  Ascending. Include the default.
 * @returns {NumberField}
 */
function numberField(key, text, presets) {
  const limits = SETTINGS_LIMITS[key];
  return Object.freeze({
    type: 'number',
    key,
    ...text,
    presets: Object.freeze([...presets]),
    min: limits[0],
    max: limits[1],
    step: 1,
    defaultValue: DEFAULT_SETTINGS[key],
  });
}

/**
 * @param {'hideOverlays' | 'autoStart' | 'copyOnDone' | 'pasteAdvance' | 'copyOnFocus' |
 *   'autoSave' | 'saveTiles' | 'saveFull'} key
 * @param {{ group: string, label: string, help: string }} text
 * @returns {BooleanField}
 */
function booleanField(key, text) {
  return Object.freeze({ type: 'boolean', key, ...text, defaultValue: DEFAULT_SETTINGS[key] });
}

/**
 * @param {number} n
 * @returns {string}
 */
function formatNumber(n) {
  return n.toLocaleString('en-US');
}

/**
 * The tile size cards. The numbers come from the tiers in the constants.
 * @type {Readonly<Record<string, { label: string, aside: string, detail: string }>>}
 */
const TIER_TEXT = Object.freeze({
  high: Object.freeze({
    label: 'High resolution',
    aside: 'current models',
    detail: `Long edge ${formatNumber(TILE_TIERS.high.maxLongEdgePx)} px · fewer screenshots`,
  }),
  standard: Object.freeze({
    label: 'Standard',
    aside: 'older models',
    detail: `Long edge ${formatNumber(TILE_TIERS.standard.maxLongEdgePx)} px · more screenshots`,
  }),
});

const tierKeys = Object.keys(TILE_TIERS);

/**
 * The detail cards (`Settings.tileDetail`, version 2).
 * @type {Readonly<Record<string, { label: string, aside: string, detail: string }>>}
 */
const DETAIL_TEXT = Object.freeze({
  compact: Object.freeze({
    label: 'Compact',
    aside: 'fewer screenshots',
    detail: 'A long capture gets 1 image pixel for each page pixel',
  }),
  full: Object.freeze({
    label: 'Full detail',
    aside: 'more screenshots',
    detail: 'Every pixel of your screen · for very small text',
  }),
});

/** Form fields, in display order. One entry for each key of `Settings`. */
export const FIELDS = /** @type {readonly FieldMeta[]} */ (
  Object.freeze([
    numberField(
      'overlapCss',
      {
        group: 'capture',
        label: 'Overlap between steps',
        unit: 'px',
        help: 'Repeats a thin strip so no line is cut in half.',
      },
      [32, 64, 80, 96, 128, 160],
    ),
    numberField(
      'settleMs',
      {
        group: 'capture',
        label: 'Wait after each scroll',
        unit: 'ms',
        help: 'More time for pages that load as you scroll.',
      },
      [150, 350, 600, 1000, 2000],
    ),
    numberField(
      'maxHeightCss',
      {
        group: 'capture',
        label: 'Maximum length',
        unit: 'px',
        help: 'Auto stops here. Counted in page pixels.',
      },
      [20_000, 40_000, 100_000],
    ),
    booleanField('hideOverlays', {
      group: 'capture',
      label: 'Hide bars and buttons that float over the page',
      help: 'Keeps headers, composers and floating buttons from repeating down the image.',
    }),
    booleanField('autoStart', {
      group: 'capture',
      label: 'Start scrolling by itself',
      help: 'Auto starts when you choose the area. Stop it at any time.',
    }),
    Object.freeze({
      type: 'choice',
      key: 'tileTier',
      group: 'screenshots',
      label: 'AI screenshot size',
      help: 'How Spool cuts the tall image for your AI.',
      options: Object.freeze(
        tierKeys.map((value) =>
          Object.freeze({
            value,
            label: TIER_TEXT[value]?.label ?? value,
            ...(TIER_TEXT[value]
              ? { aside: TIER_TEXT[value].aside, detail: TIER_TEXT[value].detail }
              : {}),
          }),
        ),
      ),
      defaultValue: DEFAULT_SETTINGS.tileTier,
    }),
    Object.freeze({
      type: 'choice',
      key: 'tileDetail',
      group: 'screenshots',
      label: 'AI screenshot detail',
      help: 'Compact makes about half as many screenshots on a scaled display.',
      options: Object.freeze(
        TILE_DETAILS.map((value) =>
          Object.freeze({
            value,
            label: DETAIL_TEXT[value]?.label ?? value,
            ...(DETAIL_TEXT[value]
              ? { aside: DETAIL_TEXT[value].aside, detail: DETAIL_TEXT[value].detail }
              : {}),
          }),
        ),
      ),
      defaultValue: DEFAULT_SETTINGS.tileDetail,
    }),
    booleanField('copyOnDone', {
      group: 'screenshots',
      label: 'Copy screenshot 1 when you finish',
      help: 'It is ready to paste at once. Turn this off to copy only when you click a number.',
    }),
    booleanField('pasteAdvance', {
      group: 'screenshots',
      label: 'Load the next one after each paste',
      help: 'In a chat tab, you paste once for each screenshot. The card has the same switch.',
    }),
    booleanField('copyOnFocus', {
      group: 'screenshots',
      label: 'Copy the next one when I come back',
      help: 'On the capture page and its Desktop app window, for desktop apps and terminals.',
    }),
    booleanField('autoSave', {
      group: 'saving',
      label: 'Save every capture',
      help: 'Off: nothing is written to disk until you press Save.',
    }),
    booleanField('saveTiles', {
      group: 'saving',
      label: 'A save includes the AI screenshots',
      help: 'One PNG for each screenshot.',
    }),
    booleanField('saveFull', {
      group: 'saving',
      label: 'A save includes the full image',
      help: 'One tall PNG for people and for your records.',
    }),
    Object.freeze({
      type: 'text',
      key: 'folderName',
      group: 'saving',
      label: 'Downloads folder name',
      noun: 'folder name',
      help:
        'Spool saves here when no folder is chosen. It makes this folder in Downloads, and ' +
        'replaces characters that some systems do not allow.',
      maxLength: FOLDER_NAME_MAX_LENGTH,
      defaultValue: DEFAULT_SETTINGS.folderName,
    }),
  ])
);

/**
 * A number with its unit, as the form shows it: "80 px", "20,000 px", "350 ms", "1 s".
 * @param {number} value
 * @param {'px' | 'ms'} unit
 * @returns {string}
 */
export function formatValue(value, unit) {
  if (unit === 'ms' && value >= 1000) {
    const seconds = Math.round(value / 100) / 10;
    return `${formatNumber(seconds)} s`;
  }
  return `${formatNumber(value)} ${unit}`;
}

/**
 * The text of a choice: its label, and its aside in brackets. "High resolution (current models)".
 * @param {ChoiceOption} option
 * @returns {string}
 */
export function optionText(option) {
  return option.aside ? `${option.label} (${option.aside})` : option.label;
}

/**
 * The entries of the list for a number field: the presets, and the current value when it is
 * not one of them. In ascending order. Values are strings (like `select.value`).
 * @param {NumberField} field
 * @param {unknown} current  The value that the form must show (a number or a numeric string).
 * @returns {Array<{ value: string, label: string }>}
 */
export function numberOptions(field, current) {
  const numbers = new Set(field.presets);
  const shown = parseNumberInput(current);
  if (shown !== undefined) numbers.add(shown);
  return [...numbers]
    .sort((a, b) => a - b)
    .map((n) => ({ value: String(n), label: formatValue(n, field.unit) }));
}

/**
 * One line that tells the user the allowed values and the default of a field. The page shows
 * it as the tooltip of the control.
 * @param {FieldMeta} field
 * @returns {string}
 */
export function fieldHint(field) {
  switch (field.type) {
    case 'number':
      return (
        `Allowed: ${formatNumber(field.min)} to ${formatNumber(field.max)} ${field.unit}. ` +
        `Default: ${formatNumber(field.defaultValue)} ${field.unit}.`
      );
    case 'boolean':
      return `Default: ${field.defaultValue ? 'on' : 'off'}.`;
    case 'choice': {
      const option = field.options.find((o) => o.value === field.defaultValue);
      return `Default: ${option ? optionText(option) : field.defaultValue}.`;
    }
    case 'text':
      return `Default: ${field.defaultValue}. Maximum: ${field.maxLength} characters.`;
  }
}

// ---------------------------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------------------------

const DECIMAL_RE = /^[+-]?\d+(?:\.\d+)?$/;

/**
 * Reads a number from a form value. Accepts plain decimal text only: no exponent, no hex, no
 * unit text. Returns undefined when the value is not usable.
 * @param {unknown} value
 * @returns {number | undefined}
 */
export function parseNumberInput(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!DECIMAL_RE.test(text)) return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * @param {unknown} value
 * @returns {boolean | undefined}
 */
function parseBooleanInput(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return undefined;
  const text = value.trim().toLowerCase();
  if (text === 'true' || text === 'on') return true;
  if (text === 'false' || text === 'off') return false;
  return undefined;
}

/**
 * Converts settings to form values. Any input is safe: it goes through `normalizeSettings`.
 * @param {unknown} settings
 * @returns {Record<keyof Settings, string | boolean>}
 */
export function settingsToForm(settings) {
  const s = normalizeSettings(settings);
  return {
    overlapCss: String(s.overlapCss),
    settleMs: String(s.settleMs),
    maxHeightCss: String(s.maxHeightCss),
    hideOverlays: s.hideOverlays,
    autoStart: s.autoStart,
    tileTier: s.tileTier,
    tileDetail: s.tileDetail,
    copyOnDone: s.copyOnDone,
    pasteAdvance: s.pasteAdvance,
    copyOnFocus: s.copyOnFocus,
    autoSave: s.autoSave,
    saveTiles: s.saveTiles,
    saveFull: s.saveFull,
    folderName: s.folderName,
  };
}

/**
 * Converts form values to complete, valid settings. A number that is empty or not a plain decimal
 * becomes the default. A number outside the limits is moved to the nearest limit.
 * Unknown keys are ignored.
 * @param {FormRecord | null | undefined} record
 * @returns {Settings}
 */
export function formToSettings(record) {
  const r = /** @type {Record<string, unknown>} */ (
    typeof record === 'object' && record !== null && !Array.isArray(record) ? record : {}
  );
  return normalizeSettings({
    overlapCss: parseNumberInput(r.overlapCss),
    settleMs: parseNumberInput(r.settleMs),
    maxHeightCss: parseNumberInput(r.maxHeightCss),
    hideOverlays: parseBooleanInput(r.hideOverlays),
    autoStart: parseBooleanInput(r.autoStart),
    tileTier: typeof r.tileTier === 'string' ? r.tileTier.trim() : undefined,
    tileDetail: typeof r.tileDetail === 'string' ? r.tileDetail.trim() : undefined,
    copyOnDone: parseBooleanInput(r.copyOnDone),
    pasteAdvance: parseBooleanInput(r.pasteAdvance),
    copyOnFocus: parseBooleanInput(r.copyOnFocus),
    autoSave: parseBooleanInput(r.autoSave),
    saveTiles: parseBooleanInput(r.saveTiles),
    saveFull: parseBooleanInput(r.saveFull),
    folderName: r.folderName,
  });
}

/**
 * The settings that the user changed in the form: each key whose value, as a setting, differs
 * from the form as it was last loaded or saved. Settings saves only these and merges them into
 * what is stored, so a value that another place changed meanwhile (the switch "Copy the next one
 * when I come back" of the capture page, another Settings tab) is not written back.
 * @param {FormRecord} baseline  The form as it was last loaded or saved.
 * @param {FormRecord} entered   The form now.
 * @returns {Partial<Settings>}
 */
export function changedSettings(baseline, entered) {
  const before = formToSettings(baseline);
  const after = formToSettings(entered);
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of /** @type {(keyof Settings)[]} */ (Object.keys(after))) {
    if (after[key] !== before[key]) out[key] = after[key];
  }
  return /** @type {Partial<Settings>} */ (out);
}

/**
 * The form after the stored settings changed in another place. A field that the user has not
 * edited (its value is still the one of `baseline`) shows the stored value; an edit stays, and
 * stays unsaved. The new baseline is the stored settings. Both records list the fields in form
 * order, like the page reads them.
 * @param {FormRecord} entered   The form now.
 * @param {FormRecord} baseline  The form as it was last loaded or saved.
 * @param {unknown} stored       The settings that are stored now.
 * @returns {{ form: Record<string, string | boolean>, baseline: Record<string, string | boolean> }}
 */
export function followStored(entered, baseline, stored) {
  const next = settingsToForm(stored);
  /** @type {Record<string, string | boolean>} */
  const form = {};
  /** @type {Record<string, string | boolean>} */
  const base = {};
  for (const { key } of FIELDS) {
    const now = entered[key];
    const edited = now !== undefined && String(now) !== String(baseline[key]);
    form[key] = edited && now !== undefined ? now : next[key];
    base[key] = next[key];
  }
  return { form, baseline: base };
}

// ---------------------------------------------------------------------------------------------
// Messages for the status line
// ---------------------------------------------------------------------------------------------

/**
 * Lists the fields where the saved value differs from what the user entered. A field that
 * is missing from `record` is skipped.
 * @param {FormRecord | null | undefined} record  What the user entered.
 * @param {unknown} settings                      What Spool stored.
 * @returns {Adjustment[]}
 */
export function findAdjustments(record, settings) {
  const r = /** @type {Record<string, unknown>} */ (
    typeof record === 'object' && record !== null && !Array.isArray(record) ? record : {}
  );
  const saved = settingsToForm(settings);
  /** @type {Adjustment[]} */
  const out = [];
  for (const field of FIELDS) {
    const entered = r[field.key];
    if (entered === undefined) continue;
    const kept = String(saved[field.key]);
    let same;
    switch (field.type) {
      case 'number': {
        const n = parseNumberInput(entered);
        same = n !== undefined && String(n) === kept;
        break;
      }
      case 'boolean': {
        const b = parseBooleanInput(entered);
        same = b !== undefined && String(b) === kept;
        break;
      }
      case 'choice':
      case 'text':
        same = typeof entered === 'string' && entered.trim() === kept;
        break;
    }
    if (!same) {
      out.push({
        key: field.key,
        label: field.label,
        entered: typeof entered === 'string' ? entered.trim() : '',
        saved: field.type === 'boolean' ? (saved[field.key] ? 'on' : 'off') : kept,
      });
    }
  }
  return out;
}

/**
 * The sentence for a value that was empty: The folder name was empty, so Spool used "Spool".
 * @param {Adjustment} a
 * @returns {string}
 */
function describeEmpty(a) {
  const field = FIELDS.find((f) => f.key === a.key);
  const noun = field?.noun ?? a.label.toLowerCase();
  const used =
    field?.type === 'number'
      ? formatValue(Number(a.saved), field.unit)
      : field?.type === 'text'
        ? `"${a.saved}"`
        : a.saved;
  return `The ${noun} was empty, so Spool used ${used}.`;
}

/**
 * Plain-English text for a list of adjustments. Empty string when the list is empty. A value
 * that the browser moved into the limits says what it became. A value that was empty says what
 * Spool used, as a plain sentence.
 * @param {readonly Adjustment[]} adjustments
 * @returns {string}
 */
export function describeAdjustments(adjustments) {
  if (adjustments.length === 0) return '';
  const moved = adjustments.filter((a) => a.entered !== '');
  const empty = adjustments.filter((a) => a.entered === '');
  /** @type {string[]} */
  const parts = [];
  if (moved.length > 0) {
    const count = moved.length === 1 ? '1 value' : `${moved.length} values`;
    parts.push(
      `Spool changed ${count} to fit the limits.`,
      ...moved.map((a) => `${a.label}: ${a.entered} became ${a.saved}.`),
    );
  }
  parts.push(...empty.map(describeEmpty));
  return parts.join(' ');
}

// ---------------------------------------------------------------------------------------------
// The two "A save includes" boxes
// ---------------------------------------------------------------------------------------------

/**
 * A save always includes something, so the two "A save includes" boxes are never both off.
 * `normalizeSettings` enforces it on the stored values; this keeps the form honest while the
 * user edits: unticking the last box that is on ticks the other one.
 * @param {FormRecord} record  The form as it is now.
 * @param {'saveTiles' | 'saveFull'} changed  The box that the user just changed.
 * @returns {FormRecord}  The same record, or a copy with the other box ticked.
 */
export function keepOneSaveChoice(record, changed) {
  const other = changed === 'saveTiles' ? 'saveFull' : 'saveTiles';
  if (parseBooleanInput(record[changed]) !== false) return record;
  if (parseBooleanInput(record[other]) !== false) return record;
  return { ...record, [other]: true };
}

// ---------------------------------------------------------------------------------------------
// Save folder (the "Saving" group)
// ---------------------------------------------------------------------------------------------

/** @typedef {'granted' | 'prompt' | 'denied'} FolderPermission */
/** @typedef {'none' | 'granted' | 'prompt' | 'denied' | 'missing'} FolderState */

/**
 * What the page shows about the chosen save folder.
 * @typedef {Object} SaveFolderView
 * @property {string} title        The place ("Pictures › Screenshots"), or the Downloads place
 *                                 when no folder is chosen.
 * @property {FolderState} state
 * @property {string} help         What follows the title ("ready").
 * @property {string} text         The line that the page shows: the title and the help joined with
 *                                 " · " ("Pictures › Screenshots · ready"). With no folder it is
 *                                 the help alone: "Save writes to Downloads › Spool."
 * @property {string} note         A second line about the permission. Empty when it does not apply.
 * @property {{ id: 'pictures' | 'other' | 'allow', label: string } | null} primary
 *   The button that fixes the state (amber). `pictures` and `other` open the picker, `allow` asks
 *   Chrome for access to the chosen folder.
 * @property {boolean} showChange  "Change folder" (the user picks another folder).
 * @property {boolean} showClear   "Use Downloads instead" (a folder is chosen).
 */

/**
 * The state of the save folder: from the permission and whether the folder is still there.
 * `exists` only matters when the permission is `granted` (a folder cannot be looked at without
 * access, and a folder that Chrome refuses is not a folder that is gone).
 * @param {{ hasFolder: boolean, permission: FolderPermission, exists?: boolean }} input
 * @returns {FolderState}
 */
export function classifyFolder({ hasFolder, permission, exists = true }) {
  if (!hasFolder) return 'none';
  if (permission === 'granted') return exists ? 'granted' : 'missing';
  return permission;
}

/** Said under a folder that Chrome has not allowed yet. The words are final (docs/contracts.md 6.3). */
const ALLOW_NOTE =
  "If Chrome offers 'Allow on every visit', choose it. Then saving never asks again.";

/**
 * Text and buttons for the save folder, from what the page knows: the place of the chosen
 * folder (null when none), its permission, whether it is still there, and the name of the
 * Downloads folder. No state claims more than the browser has said.
 * @param {{ label: string | null, permission: FolderPermission, folderName: string,
 *   subPath?: readonly string[], exists?: boolean }} input
 *   `label`: the place of the target ("Pictures › Screenshots"), made with `targetPlace`.
 * @returns {SaveFolderView}
 */
export function describeSaveFolder({ label, permission, folderName, subPath = [], exists = true }) {
  const downloads = downloadsPlace(folderName);
  const state = classifyFolder({ hasFolder: label !== null, permission, exists });
  if (state === 'none') {
    return {
      title: downloads,
      state,
      help: `Save writes to ${downloads}.`,
      text: `Save writes to ${downloads}.`,
      note: '',
      primary: { id: 'pictures', label: 'Choose a folder' },
      showChange: false,
      showClear: false,
    };
  }
  const place = label === null || label === '' ? 'Chosen folder' : label;
  // Pick again the way the folder was picked: below Pictures, or exactly as it is.
  const again = { id: subPath.length > 0 ? 'pictures' : 'other', label: 'Choose a folder' };
  if (state === 'granted') {
    return {
      title: place,
      state,
      help: 'ready',
      text: `${place} · ready`,
      note: '',
      primary: null,
      showChange: true,
      showClear: true,
    };
  }
  if (state === 'prompt') {
    return {
      title: place,
      state,
      help: "Chrome asks again after you close Spool's tabs or restart the browser.",
      text: `${place} · Chrome asks again after you close Spool's tabs or restart the browser.`,
      note: ALLOW_NOTE,
      primary: { id: 'allow', label: 'Allow now' },
      showChange: true,
      showClear: true,
    };
  }
  if (state === 'denied') {
    return {
      title: place,
      state,
      help: 'Chrome is blocking this folder. Choose it again.',
      text: `${place} · Chrome is blocking this folder. Choose it again.`,
      note: '',
      primary: /** @type {SaveFolderView['primary']} */ (again),
      showChange: false,
      showClear: true,
    };
  }
  return {
    title: place,
    state,
    help: 'This folder is missing. Choose another.',
    text: `${place} · This folder is missing. Choose another.`,
    note: '',
    primary: /** @type {SaveFolderView['primary']} */ (again),
    showChange: false,
    showClear: true,
  };
}

/**
 * The line that the status bar shows after a folder was chosen.
 * @param {string} place  "Pictures › Screenshots".
 * @returns {string}
 */
export function describeFolderChosen(place) {
  return `Saves go to ${place}. Chrome may ask once more when you save.`;
}

/**
 * What the status bar says after "Allow now".
 * @param {{ state: FolderPermission | 'missing' | 'failed', prompted: boolean }} access
 * @param {string} place
 * @returns {{ text: string, level: 'ok' | 'warn' | 'error' }}
 */
export function describeAllowResult({ state, prompted }, place) {
  if (state === 'granted') return { text: `Chrome allows saving to ${place} for now.`, level: 'ok' };
  if (state === 'missing') return { text: 'This folder is missing. Choose another.', level: 'error' };
  if (state === 'failed') return { text: 'Spool could not use that folder. Try again.', level: 'error' };
  if (!prompted) return { text: "Chrome didn't show the prompt. Click again.", level: 'warn' };
  if (state === 'denied') {
    return { text: 'Chrome is blocking this folder. Choose it again.', level: 'error' };
  }
  return { text: `Not allowed. Spool will not save to ${place} until you allow it.`, level: 'warn' };
}
