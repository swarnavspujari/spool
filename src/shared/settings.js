// @ts-check
/**
 * User settings: defaults, validation and storage. Settings are not sensitive and are stored in
 * chrome.storage.sync. Image data is never stored.
 */

import { TILE_DETAILS, TILE_TIERS } from './constants.js';
import { sanitizePathSegment } from '../lib/names.js';

/** @typedef {import('./types.js').Settings} Settings */

/** @type {Readonly<Settings>} */
export const DEFAULT_SETTINGS = Object.freeze({
  // 160 CSS px: twice the seam correction range of 80, and fewer blank ("ambiguous") overlaps.
  overlapCss: 160,
  settleMs: 350,
  // The largest value: a long chat is not cut off part-way. See SETTINGS_LIMITS.
  maxHeightCss: 100_000,
  hideOverlays: true,
  autoStart: true,
  tileTier: 'high',
  tileDetail: 'compact',
  copyOnDone: true,
  pasteAdvance: true,
  copyOnFocus: true,
  autoSave: false,
  saveTiles: true,
  saveFull: true,
  folderName: 'Spool',
});

/** Inclusive [min, max] for numeric settings. */
export const SETTINGS_LIMITS = Object.freeze({
  overlapCss: Object.freeze([16, 400]),
  settleMs: Object.freeze([0, 3000]),
  // 100,000 CSS px stays under MAX_TOTAL_HEIGHT_PX (300,000 device px) up to 3x device scale.
  maxHeightCss: Object.freeze([1000, 100_000]),
});

export const SETTINGS_STORAGE_KEY = 'settings';

/**
 * The key of the migration mark in chrome.storage.sync: the settings version that the stored
 * values were moved to. Missing: an install of version 1 that was never migrated (or a new one).
 */
export const SETTINGS_VERSION_KEY = 'settingsVersion';
/** The settings version of this release. */
export const SETTINGS_VERSION = 2;

/**
 * The defaults of version 1 that version 2 changed, with their new value. A stored value that is
 * still the old default was not chosen by the user (version 1 stored every value at each save),
 * so it moves to the new default; any other value is the user's choice and stays.
 */
const OLD_DEFAULTS = Object.freeze([
  Object.freeze({ key: 'overlapCss', was: 80, now: DEFAULT_SETTINGS.overlapCss }),
  Object.freeze({ key: 'maxHeightCss', was: 40_000, now: DEFAULT_SETTINGS.maxHeightCss }),
]);

/**
 * @param {unknown} v
 * @param {readonly number[]} limits
 * @param {number} fallback
 */
function clampInt(v, limits, fallback) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  const [min = fallback, max = fallback] = limits;
  return Math.min(max, Math.max(min, Math.round(v)));
}

/**
 * @param {unknown} v
 * @param {boolean} fallback
 */
function bool(v, fallback) {
  return typeof v === 'boolean' ? v : fallback;
}

/**
 * Returns complete, valid settings from any input. Unknown keys are dropped; bad values fall back
 * to defaults; numbers are rounded and clamped. A stored value from version 1 has no `autoSave`,
 * `autoStart`, `tileDetail`, `pasteAdvance` or `copyOnFocus`: each gets its default, so an
 * existing install stops saving by itself (`autoSave: false`). `saveTiles` and `saveFull` are
 * never both false (see below).
 * @param {unknown} raw
 * @returns {Settings}
 */
export function normalizeSettings(raw) {
  const r = typeof raw === 'object' && raw !== null ? /** @type {Record<string, unknown>} */ (raw) : {};
  const d = DEFAULT_SETTINGS;
  const tier = typeof r.tileTier === 'string' && Object.hasOwn(TILE_TIERS, r.tileTier) ? r.tileTier : d.tileTier;
  const detail =
    typeof r.tileDetail === 'string' && TILE_DETAILS.includes(r.tileDetail) ? r.tileDetail : d.tileDetail;
  const saveFull = bool(r.saveFull, d.saveFull);
  return {
    overlapCss: clampInt(r.overlapCss, SETTINGS_LIMITS.overlapCss, d.overlapCss),
    settleMs: clampInt(r.settleMs, SETTINGS_LIMITS.settleMs, d.settleMs),
    maxHeightCss: clampInt(r.maxHeightCss, SETTINGS_LIMITS.maxHeightCss, d.maxHeightCss),
    hideOverlays: bool(r.hideOverlays, d.hideOverlays),
    autoStart: bool(r.autoStart, d.autoStart),
    tileTier: /** @type {Settings['tileTier']} */ (tier),
    tileDetail: /** @type {Settings['tileDetail']} */ (detail),
    copyOnDone: bool(r.copyOnDone, d.copyOnDone),
    pasteAdvance: bool(r.pasteAdvance, d.pasteAdvance),
    copyOnFocus: bool(r.copyOnFocus, d.copyOnFocus),
    autoSave: bool(r.autoSave, d.autoSave),
    // A save always writes something: with both kinds off it writes the AI screenshots. "Save
    // nothing" is `autoSave: false`, not an empty save.
    saveTiles: bool(r.saveTiles, d.saveTiles) || !saveFull,
    saveFull,
    folderName: sanitizePathSegment(r.folderName, 40, d.folderName),
  };
}

/**
 * The one-time migration of the stored settings to version 2: `overlapCss` 80 becomes 160 and
 * `maxHeightCss` 40,000 becomes 100,000 (the old defaults); every other value stays as it is
 * stored. Runs once: the mark `SETTINGS_VERSION_KEY` is written in the same `set` call as the
 * values, so both are stored or neither is. A worker that stops before that call runs it again
 * at its next start; one that stops after it finds the mark and does nothing, so a value that the
 * user set to 80 later is never moved.
 * @param {chrome.storage.StorageArea} [area]
 * @returns {Promise<boolean>}  True when a value was moved.
 */
export async function migrateSettings(area = chrome.storage.sync) {
  const mark = (await area.get(SETTINGS_VERSION_KEY))?.[SETTINGS_VERSION_KEY];
  if (typeof mark === 'number' && mark >= SETTINGS_VERSION) return false;
  const stored = (await area.get(SETTINGS_STORAGE_KEY))?.[SETTINGS_STORAGE_KEY];
  /** @type {Record<string, unknown>} */
  const items = { [SETTINGS_VERSION_KEY]: SETTINGS_VERSION };
  let moved = false;
  if (typeof stored === 'object' && stored !== null && !Array.isArray(stored)) {
    /** @type {Record<string, unknown>} */
    const next = { ...stored };
    for (const { key, was, now } of OLD_DEFAULTS) {
      if (next[key] === was) {
        next[key] = now;
        moved = true;
      }
    }
    if (moved) items[SETTINGS_STORAGE_KEY] = next;
  }
  await area.set(items);
  return moved;
}

/** @type {Promise<void> | null} */
let migration = null;

/**
 * Starts `migrateSettings` once in this context and gives every caller the same promise. The
 * service worker starts it on an update (`runtime.onInstalled`) and waits for it before it first
 * reads the settings. Never rejects: a migration that fails is tried again at the next start of
 * the worker.
 * @returns {Promise<void>}
 */
export function settingsMigrated() {
  migration ??= migrateSettings().then(
    () => undefined,
    (e) => {
      console.error('Spool: could not migrate the settings.', e);
    },
  );
  return migration;
}

/**
 * @param {chrome.storage.StorageArea} [area]
 * @returns {Promise<Settings>}
 */
export async function loadSettings(area = chrome.storage.sync) {
  const got = await area.get(SETTINGS_STORAGE_KEY);
  return normalizeSettings(got?.[SETTINGS_STORAGE_KEY]);
}

/**
 * Merges `partial` into the stored settings, validates, stores and returns the result.
 * @param {Partial<Settings>} partial
 * @param {chrome.storage.StorageArea} [area]
 * @returns {Promise<Settings>}
 */
export async function saveSettings(partial, area = chrome.storage.sync) {
  const current = await loadSettings(area);
  const next = normalizeSettings({ ...current, ...partial });
  await area.set({ [SETTINGS_STORAGE_KEY]: next });
  return next;
}
