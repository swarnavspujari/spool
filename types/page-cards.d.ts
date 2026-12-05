// Types of the cards: ui-kit.js, toast.js and shelf.js (see docs/contracts.md section 5).
// The capture side (page-lib.js, overlay.js, agent.js) and the namespace are in
// page-globals.d.ts, which exports every type of this file again.
//
// The agent (another owner) calls these members, so their shape is frozen (docs/contracts.md
// section 8): `ToastModule.show`, `ToastModule.dismiss`, `ToastHandle.setCopy`,
// `ShelfModule.start`, `ShelfModule.dismiss`, and of `UiKit`: `send`, `pngBlob`, `copyImage`
// (it returns a boolean), `exceedsClipboard`, `dismissCards`. New members may be added.

import type { FinishSummary, PageConfig } from '../src/shared/types.js';

/** A reply of the service worker, as the page scripts read it (see `ui.send`). */
export type Reply =
  | { ok: true; data: Record<string, any> }
  | { ok: false; code: string; message: string };

/**
 * State of the copy that finish makes, as the toast shows it. Version 2: the copy is AI
 * screenshot 1 (tile 0; for a capture that fits one image that is the image), so 'copied' means
 * "screenshot 1 is on the clipboard". 'skipped': the setting `copyOnDone` is off, so nothing is
 * copied.
 */
export type CopyState = 'pending' | 'copied' | 'failed' | 'skipped';

export interface ToastHandle {
  /**
   * The copy finished (or failed): the title changes, and the countdown of a short toast starts.
   * `detail` is a short text for a failure (for example the message of the service worker).
   */
  setCopy(state: CopyState, detail?: string): void;
  close(): void;
}

export interface ToastModule {
  /** Shows the toast after a capture. Closes the toast that is on screen. Null for a bad summary. */
  show(opts: { config: PageConfig; summary: FinishSummary; copy: CopyState }): ToastHandle | null;
  dismiss(): void;
}

export interface ShelfModule {
  /** Opens the card of the last capture (mode 'shelf' of `__spool.config`). */
  start(): void;
  dismiss(): void;
}

export type IconName =
  | 'check'
  | 'close'
  | 'open'
  | 'warn'
  | 'folder'
  | 'copy'
  | 'insert'
  | 'spinner';

/** The events that a card listens to: on its own elements, on the window and on the document. */
export type CardEventMap = HTMLElementEventMap & WindowEventMap & DocumentEventMap;

/** A card (toast, shelf): a host with a closed shadow root in the top layer. */
export interface CardHost {
  readonly host: Element;
  readonly shadow: ShadowRoot;
  /** The container inside the shadow root. */
  readonly root: HTMLElement;
  /** A listener that acts only on trusted events and never throws. Removed by `destroy()`. */
  listen<K extends keyof CardEventMap>(
    target: EventTarget,
    type: K,
    handler: (event: CardEventMap[K]) => void,
    options?: AddEventListenerOptions | boolean,
  ): void;
  /**
   * Esc closes the card. A card that stays (`persistent`) takes the key only while the pointer is
   * over `surface` or the focus is inside the card; in every other case the page gets the key.
   */
  closeOnEscape(surface: Element, close: () => void, persistent: boolean): void;
  keepOnTop(): void;
  /** Puts the card above everything in the top layer, also above a page element that is not
   *  seen by a hit test (`pointer-events: none`). */
  raise(): void;
  destroy(): void;
  isDestroyed(): boolean;
}

/** What `ui.writeImage` resolves to. `name`: the name of the browser's error, or ''. */
export type WriteResult =
  | { ok: true }
  | { ok: false; reason: 'blocked' | 'unavailable' | 'data'; name: string };

/** One output of a capture: an AI screenshot (0-based) or the full image. */
export type TrayItem = number | 'full';

/**
 * What the tray tells its card to show in the status line. `kind`:
 * 'clear' (a new action started: the old line goes), 'clip' (an item is on the clipboard),
 * 'pasted' (a paste was seen), 'twice' (the same screenshot may be in the page twice), 'limit'
 * (the last image of one message was pasted), 'paused', 'next' (click this number to go on),
 * 'start' (click this number to start), 'covered' (the card is not ready for a click), 'failed',
 * 'blocked' (the page blocks the clipboard: the card points to Open), 'gone' (the capture expired
 * or was replaced: nothing of the tray works any more).
 */
export interface TrayStatus {
  kind:
    | 'clear'
    | 'clip'
    | 'pasted'
    | 'twice'
    | 'limit'
    | 'paused'
    | 'next'
    | 'start'
    | 'covered'
    | 'failed'
    | 'blocked'
    | 'gone';
  level: 'info' | 'ok' | 'error';
  text: string;
  /** A second, quiet line ("Already pasted 1? Click 2."). */
  hint?: string;
  item?: TrayItem;
}

export interface TrayState {
  /** The number of AI screenshots. */
  count: number;
  /** What shows as "on the clipboard" now. */
  clip: TrayItem | null;
  /** What is being copied now. */
  loading: TrayItem | null;
  /** The chip to use next (0-based), or -1. */
  next: number;
  /** Chips that are done. */
  done: number;
  /** Chips whose paste the tray saw. */
  pasted: number;
  /** The state of the full image, for the button of the card. */
  full: 'idle' | 'loading' | 'clip' | 'failed';
  /** The capture expired or was replaced. */
  gone: boolean;
  /** The user has clicked a chip or Copy full image. */
  touched: boolean;
  /** Paste-to-advance is switched on. */
  advance: boolean;
  /** Paste-to-advance waits for a click. */
  paused: boolean;
}

export interface TrayOptions {
  card: CardHost;
  config: PageConfig;
  /** The number of AI screenshots. */
  count: number;
  /** 'shelf': the card of Alt+Shift+V (its texts name that key). */
  place: 'toast' | 'shelf';
  /** Asks the service worker for the PNG of an item (`{ pngBase64 }`). */
  load(item: TrayItem): Promise<Reply>;
  /** Asks the service worker to write an item to the clipboard itself (`{ copied }`). */
  fallback(item: TrayItem): Promise<Reply>;
  /** False while a click on the card must not be acted on. Missing: always ready. */
  ready?: () => boolean;
  /** A number was pressed, before the tray acts on it. `keyboard`: with Enter or Space. */
  onPress?: (keyboard: boolean) => void;
  /** Paste-to-advance at the start. */
  advance?: boolean;
  onStatus(status: TrayStatus): void;
  /** The state of a chip or of the full image changed. */
  onChange?: () => void;
}

/** The numbered buttons of a card (see `createTray` in src/page/ui-kit.js). */
export interface Tray {
  /** The chips (and the note about the limit of one message). */
  readonly element: HTMLElement;
  /**
   * Copies an item, for a trusted click of the user. Nothing of the tray writes by itself before
   * the first such click (or before `adopt`).
   */
  copy(item: TrayItem): void;
  /** Another writer (the agent, at finish) put this screenshot on the clipboard. */
  adopt(index: number): void;
  /** The state of the copy that another writer makes of screenshot 1. */
  setExternal(state: 'pending' | 'failed' | 'idle', reason?: string): void;
  /** Says which number to click first ("Click 1 to start."), and makes it stand out. */
  prompt(hint?: string): void;
  /**
   * A button of the card got an error reply. When its code says that the capture is gone, the
   * tray turns every number off and says why (true); else nothing changes (false).
   */
  end(code: string): boolean;
  /** "All 5 screenshots pasted." / "All 5 screenshots copied." when every number is done, else ''. */
  finished(): string;
  setAdvance(on: boolean): void;
  state(): TrayState;
  /** The card closes: no timer and no write stays. */
  stop(): void;
}

/** Shared pieces of the cards (see src/page/ui-kit.js). */
export interface UiKit {
  FONT: string;
  BASE_CSS: string;
  el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K];
  text(value: string): Text;
  svg(tag: string, attrs: Record<string, string>): Element;
  icon(name: IconName, className?: string, size?: number): Element;
  glyph(): Element;
  num(n: number): string;
  sizeText(widthPx: number, heightPx: number): string;
  contextValid(): boolean;
  /** Sends a message to the service worker. `key` is a name in `config.msg`. Never throws. */
  send(config: PageConfig, key: string, fields?: Record<string, unknown>): Promise<Reply>;
  pngBlob(base64: unknown): Blob;
  /** True when this page has the clipboard API for images (an `http:` page has none). */
  canWriteImage(): boolean;
  /** Clipboard write of an image, with the reason when it did not work. Never rejects. */
  writeImage(blob: Promise<Blob>): Promise<WriteResult>;
  /** `writeImage` as a boolean; call it with no `await` before it (user gesture). */
  copyImage(blob: Promise<Blob>): Promise<boolean>;
  /** True while the tab is not shown. */
  pageHidden(): boolean;
  /** True when the document has the focus. */
  pageFocused(): boolean;
  /** True when the focus of the page is in a frame (also inside an open shadow root), not on `own`. */
  focusInFrame(own: Element): boolean;
  /** Gives the focus back to an element of the page, without scrolling. Never throws. */
  focusPage(element: Element): void;
  drawPng(canvas: HTMLCanvasElement, base64: string): Promise<boolean>;
  /** True when width x height x 4 bytes is more than `maxBytes` (too large to copy). */
  exceedsClipboard(widthPx: number, heightPx: number, maxBytes: number): boolean;
  /** The limits of the worker (`config.limits`), or the built-in ones. */
  limitsOf(config: PageConfig | undefined): { maxImages: number; maxClipboardBytes: number };
  /** The key of a command as the browser has it ('' when none is set). */
  shortcutOf(config: PageConfig | undefined, name: 'start' | 'insert'): string;
  /** A key as it shows on screen, for the system of the user. No parts: the command has no key. */
  keysOf(
    config: PageConfig | undefined,
    name: 'start' | 'insert' | 'paste',
  ): { parts: string[]; text: string };
  /** Puts the real keys into a text that names the default keys. */
  withKeys(config: PageConfig | undefined, text: string): string;
  /**
   * The words of a card that showed a capture, for an error reply that says the capture is gone
   * (expired, replaced, not known any more), with the way forward. '' for any other code.
   */
  goneReason(config: PageConfig | undefined, code: string, place: 'toast' | 'shelf'): string;
  /** Closes every card, also the cards of an earlier injection. Never throws. */
  dismissCards(): void;
  createCardHost(css: string, options?: { onOrphan?: () => void; onDismiss?: () => void }): CardHost;
  /** The numbered buttons of a card, with one clipboard queue and paste-to-advance. */
  createTray(options: TrayOptions): Tray;
}
