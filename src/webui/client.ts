/**
 * The WebUI bundle for this World: the one 「唤醒」 panel.
 *
 * This file is only the entry point and the shapes shared with the server side; the panel itself is
 * in `wake.ts`. The browser side may only `import type` from `cortico/*`, so everything here comes
 * from the panel context: one read is `ctx.invoke`, live frames are `ctx.stream`, DOM is built with
 * the `ctx.ui` primitives, and the one clock is `ctx.interval`.
 *
 * `style.css` holds only what `ctx.ui` has no primitive for (the level meter with its threshold
 * mark). Everything else uses WebUI's own classes so the panel follows the theme.
 */
import type { WebUiClientBundle, WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import './style.css';
import { wakePanel } from './wake.ts';

// ---------------------------------------------------------------------------
// Shapes: these mirror what `WakewordWorld.wakeState()` returns
// ---------------------------------------------------------------------------

export interface WakeDevice {
  name: string;
  isDefault: boolean;
}

export interface WakeWordEntry {
  text: string;
  /** The pinyin tokens the model matches, space separated. */
  tokens: string;
}

export interface WakeWordProblem {
  text: string;
  /** Already worded for display. */
  reason: string;
}

export interface WakeModelState {
  id: string;
  label: string;
  phase: 'absent' | 'downloading' | 'ready' | 'error';
  dir: string;
  done: number;
  total: number;
  detail: string | null;
  missing: string[];
}

export interface WakeRecent {
  keyword: string;
  text: string;
  at: number;
  ms: number;
  dropped: string | null;
}

/** `wake.state` and every other method's reply. */
export interface WakeState {
  message: string | null;
  listening: boolean;
  detail: string | null;
  /** The device fragment pinned in the config; `''` follows the system default. */
  device: string;
  /** The device actually open, or null. */
  current: string | null;
  devices: WakeDevice[];
  /** The level of the last frame, in dBFS. */
  level: number;
  thresholdDb: number;
  /** A wake word fired and speech is being collected. */
  armed: boolean;
  words: { accepted: WakeWordEntry[]; rejected: WakeWordProblem[] };
  spotter: { phase: string; detail: string | null; detections: number };
  recognizer: { phase: string; detail: string | null };
  models: WakeModelState[];
  ownModelDir: string;
  counts: { wakes: number; delivered: number; dropped: number; timedOut: number };
  recent: WakeRecent[];
  sampleRate: number;
}

/** Frames on the panel's live channel. */
export type WakeFrame =
  | { type: 'level'; level: number; armed: boolean; listening: boolean }
  | { type: 'wake'; keyword: string; at: number }
  | ({ type: 'result' } & WakeRecent);

// ---------------------------------------------------------------------------
// Small helpers the panel shares
// ---------------------------------------------------------------------------

export function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface MsgLine {
  el: HTMLDivElement;
  say(text?: string | null, bad?: boolean): void;
}

export function msgLine(ctx: WebUiPanelContext, cls?: string): MsgLine {
  const el = ctx.ui.msgline('');
  if (cls) el.classList.add(cls);
  return {
    el,
    say(text, bad) {
      el.textContent = text ?? '';
      el.classList.toggle('bad', bad === true);
    },
  };
}

/** Bytes for a download progress line. */
export function mb(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB` : `${bytes} B`;
}

export function clock(at: number): string {
  return new Date(at).toTimeString().slice(0, 8);
}

const bundle: WebUiClientBundle = {
  panels: {
    wake: wakePanel,
  },
};

export default bundle;
