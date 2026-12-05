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
 * copied. 'toolarge': version 1 only (the full image was too large to copy); a tile is never too
 * large, so the version 2 agent does not send it. The toast keeps accepting it.
 */
export type CopyState = 'pending' | 'copied' | 'failed' | 'skipped' | 'toolarge';

export interface ToastHandle {
  /**
   * The copy finished (or failed): the title changes and the countdown to hide starts. `detail` is
   * a short text for a failure (for example "This image is too large to copy. Use the tiles.").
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
  /** Opens the shelf (mode 'shelf' of `__spool.config`). */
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

/** A card (toast, shelf): a host with a closed shadow root in the top layer. */
export interface CardHost {
  readonly host: Element;
  readonly shadow: ShadowRoot;
  /** The container inside the shadow root. */
  readonly root: HTMLElement;
  /** A listener that acts only on trusted events and never throws. Removed by `destroy()`. */
  listen<K extends keyof HTMLElementEventMap>(
    target: EventTarget,
    type: K,
    handler: (event: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions | boolean,
  ): void;
  keepOnTop(): void;
  /** Puts the card above everything in the top layer, also above a page element that is not
   *  seen by a hit test (`pointer-events: none`). */
  raise(): void;
  destroy(): void;
  isDestroyed(): boolean;
}

/** The kind of place that `findPasteTarget` found. */
export type PasteTargetKind = 'focused' | 'composer' | 'other' | 'none';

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
  tileFileName(index: number, count: number): string;
  contextValid(): boolean;
  /** Sends a message to the service worker. `key` is a name in `config.msg`. Never throws. */
  send(config: PageConfig, key: string, fields?: Record<string, unknown>): Promise<Reply>;
  pngBlob(base64: unknown): Blob;
  /** Clipboard write of an image; call it with no `await` before it (user gesture). */
  copyImage(blob: Promise<Blob>): Promise<boolean>;
  drawPng(canvas: HTMLCanvasElement, base64: string): Promise<boolean>;
  focusedElement(): Element | null;
  /** True for a field or an editable element: a paste has a place in it. */
  takesPaste(element: Element | null): boolean;
  /** The composer among editors: the lowest, then the largest. Pure. */
  pickComposer<T>(
    candidates: { item: T; top: number; bottom: number; left: number; right: number }[],
  ): T | null;
  /** Looks for the message box of a chat on the screen (the page and open shadow roots). */
  findComposer(): Element | null;
  /** Where a paste goes: the focused editor, a remembered one, a composer, or the body. */
  findPasteTarget(options?: {
    remembered?: Element | null;
    ignore?: Element | null;
  }): { element: Element; kind: PasteTargetKind };
  /** Cuts a count into batches of at most `limit`. `end` is exclusive. */
  planBatches(count: number, limit: number): { start: number; end: number }[];
  /** Runs work for 0..count-1, at most `limit` at once; fails with the first error. */
  mapLimit<T>(count: number, limit: number, work: (index: number) => Promise<T>): Promise<T[]>;
  /** True when width x height x 4 bytes is more than `maxBytes` (too large to copy). */
  exceedsClipboard(widthPx: number, heightPx: number, maxBytes: number): boolean;
  /** True for an element that holds another document (iframe, frame, object, embed). */
  isFrameOwner(element: Element | null): boolean;
  /** The key of a command as the browser has it ('' when none is set). */
  shortcutOf(config: PageConfig | undefined, name: 'start' | 'insert'): string;
  /** A key as it shows on screen, for the system of the user. No parts: the command has no key. */
  keysOf(
    config: PageConfig | undefined,
    name: 'start' | 'insert' | 'paste',
  ): { parts: string[]; text: string };
  /** Puts the real keys into a text that names the default keys. */
  withKeys(config: PageConfig | undefined, text: string): string;
  /** Closes every card, also the cards of an earlier injection. Never throws. */
  dismissCards(): void;
  createCardHost(css: string, options?: { onOrphan?: () => void; onDismiss?: () => void }): CardHost;
}
