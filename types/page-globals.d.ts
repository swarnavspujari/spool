// Types for the page-script namespace globalThis.__spool (see docs/contracts.md section 5).
// Page scripts are classic scripts and cannot import; this file gives them types under checkJs.
//
// Two files, one for each owner (docs/contracts.md section 8):
// - this file: the namespace, and the capture side (page-lib.js, overlay.js, agent.js);
// - page-cards.d.ts: the cards (ui-kit.js, toast.js, shelf.js).
// Every type of page-cards.d.ts is also exported from here, so
// `import('../../types/page-globals.js').ToastHandle` keeps working.

import type { PageConfig, Rect } from '../src/shared/types.js';
import type { ShelfModule, ToastModule, UiKit } from './page-cards.js';

export type {
  CardHost,
  CopyState,
  IconName,
  PasteTargetKind,
  Reply,
  ShelfModule,
  ToastHandle,
  ToastModule,
  UiKit,
} from './page-cards.js';

export type ScrollTarget = { kind: 'document' | 'element'; el: Element; box: Rect };
export type OverlayCommand = 'down' | 'up' | 'auto' | 'done' | 'cancel';
export type OverlayStatus = {
  slices: number;
  heightPx: number;
  tiles: number;
  auto: boolean;
  level: 'info' | 'warn' | 'error';
  message: string;
  /** Scroll position of the target along its scroll range, 0 (top) to 1 (bottom). */
  progress: number;
  /** The end of the panel is reached: nothing more below. */
  atEnd: boolean;
  /**
   * Done is saving the capture. The Cancel button is disabled and Esc does nothing until the
   * agent reports a status without this flag (a failure) or closes the overlay.
   */
  finishing?: boolean;
};

export interface StyleJar {
  set(el: Element, prop: string, value: string): void;
  restoreAll(): void;
  readonly size: number;
}

/** Why an element stays at the same place on screen while the page scrolls. */
export type PinnedKind = 'fixed' | 'sticky';
export type PinnedElement = { el: Element; kind: PinnedKind };

export interface OverlayScanner {
  /** Fixed and sticky elements that cover part of `rect` (viewport coordinates), now. */
  collect(rect: Rect): PinnedElement[];
}

export interface PageLib {
  findScrollTarget(rect: Rect): ScrollTarget;
  /** The scroll panels on screen in reading order (the page itself when it scrolls). Never empty. */
  listScrollTargets(): ScrollTarget[];
  clipRect(a: Rect, b: Rect): Rect | null;
  getScrollTop(t: ScrollTarget): number;
  maxScrollTop(t: ScrollTarget): number;
  setScrollTop(t: ScrollTarget, top: number): void;
  contentYOf(t: ScrollTarget, rect: Rect): number;
  createOverlayScanner(ignore: Element | null, target: ScrollTarget): OverlayScanner;
  createStyleJar(): StyleJar;
  nextFrames(n?: number): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export interface OverlayHandle {
  readonly host: Element;
  beginSelect(): void;
  showSession(rect: Rect): void;
  setStatus(status: OverlayStatus): void;
  setBusy(busy: boolean): void;
  hideForCapture(): Promise<void>;
  showAfterCapture(): void;
  /** Keeps the overlay above what the page opens later (a modal dialog, a popover). */
  keepOnTop(): void;
  destroy(): void;
}

export interface OverlayModule {
  createOverlay(opts: {
    onRegion(rect: Rect): void;
    onCommand(cmd: OverlayCommand): void;
    /** False when the setting is off: the finish button says "Save". Default: true. */
    copyOnDone?: boolean;
  }): OverlayHandle;
}

export interface AgentModule {
  start(): void;
  isActive(): boolean;
}

export interface SpoolNamespace {
  config?: PageConfig;
  lib?: PageLib;
  ui?: UiKit;
  overlay?: OverlayModule;
  toast?: ToastModule;
  shelf?: ShelfModule;
  agent?: AgentModule;
  /** The overlay hosts that this world made and did not remove yet (see overlay.js). */
  overlayHosts?: Set<Element>;
  /** The same for the toast and the shelf (see ui-kit.js). */
  cardHosts?: Set<Element>;
  /** One function for each card that is on screen: it closes that card (see ui-kit.js). */
  cardClosers?: Set<() => void>;
}

declare global {
  // `var` (not let/const) is required to declare a property of globalThis.
  var __spool: SpoolNamespace | undefined;
}
