/**
 * After a wake word fires, what the speaker says next has to be collected and handed to the
 * recognizer as one utterance. This is a small level-gated segmenter: once armed it keeps frames
 * while there is speech and ends the utterance after a run of quiet, or at a hard cap so one long
 * stretch cannot grow without bound.
 *
 * It is deliberately simpler than the desktop pet's segmenter. There is no partial decoding and no
 * merging of sentences: a wake word opens exactly one utterance, which is why arming starts with a
 * pre-roll of the frames just before the wake word ended — the model recognizes the wake word plus
 * whatever was said in the same breath, and the leading wake word is stripped from the text later.
 *
 * Frames are 16-bit mono PCM at 16 kHz. `frameMs` is how long one frame is, so the time thresholds
 * are counted in frames.
 */

/** A level below which a frame holds no speech, in dBFS. */
export function rmsDb(frame: Int16Array): number {
  if (frame.length === 0) return -100;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i] / 32768;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / frame.length);
  return rms <= 1e-5 ? -100 : Math.max(-100, 20 * Math.log10(rms));
}

function concat(frames: Int16Array[]): Int16Array {
  let total = 0;
  for (const f of frames) total += f.length;
  const out = new Int16Array(total);
  let at = 0;
  for (const f of frames) {
    out.set(f, at);
    at += f.length;
  }
  return out;
}

export interface CaptureConfig {
  /** Level at or above which a frame counts as speech, in dBFS. */
  thresholdDb: number;
  /** A run of quiet this long ends the utterance, in ms. */
  silenceMs: number;
  /** Hardest cap on one utterance, in ms; it ends even if the speaker has not paused. */
  maxUtteranceMs: number;
  /** How long to wait for speech after a wake word before giving up, in ms. */
  leadMs: number;
  /** Frames kept from before arming, carried into the utterance, in ms. */
  preRollMs: number;
}

export interface CaptureResult {
  pcm: Int16Array;
  durationMs: number;
  /** The cap ended it, not a pause. */
  forced: boolean;
  /** No speech arrived within `leadMs`; `pcm` is empty. */
  timedOut: boolean;
}

/**
 * Collects one utterance after a wake word. `arm` starts it with the pre-roll frames; `push` feeds
 * frames and returns a result on the frame that ends the utterance, otherwise null.
 */
export class UtteranceCapture {
  private cfg: CaptureConfig;
  private readonly frameMs: number;
  private preRoll: Int16Array[] = [];
  private collected: Int16Array[] = [];
  private armed = false;
  private speechSeen = false;
  private sinceArmMs = 0;
  private belowMs = 0;
  private lastDb = -100;

  constructor(cfg: CaptureConfig, frameMs: number) {
    this.cfg = cfg;
    this.frameMs = frameMs;
  }

  configure(cfg: CaptureConfig): void {
    this.cfg = cfg;
  }

  get active(): boolean {
    return this.armed;
  }

  get level(): number {
    return this.lastDb;
  }

  /** Starts collecting; `preRoll` are the frames from just before the wake word ended. */
  arm(preRoll: Int16Array[]): void {
    const keep = Math.max(0, Math.round(this.cfg.preRollMs / this.frameMs));
    this.collected = keep > 0 ? preRoll.slice(-keep) : [];
    this.armed = true;
    this.speechSeen = false;
    this.sinceArmMs = 0;
    this.belowMs = 0;
  }

  /** Called on every frame so the pre-roll buffer stays fresh even while not armed. */
  observe(frame: Int16Array): void {
    this.lastDb = rmsDb(frame);
    if (this.armed) return;
    this.preRoll.push(frame);
    const keep = Math.max(1, Math.ceil(this.cfg.preRollMs / this.frameMs));
    while (this.preRoll.length > keep) this.preRoll.shift();
  }

  /** The frames buffered before arming, for `arm`. */
  get preRollFrames(): Int16Array[] {
    return this.preRoll;
  }

  /** Feeds one frame to an armed capture; returns the utterance when it ends. */
  push(frame: Int16Array): CaptureResult | null {
    if (!this.armed) return null;
    const db = rmsDb(frame);
    this.lastDb = db;
    this.sinceArmMs += this.frameMs;
    const loud = db >= this.cfg.thresholdDb;
    this.collected.push(frame);

    if (!this.speechSeen) {
      if (loud) {
        this.speechSeen = true;
        this.belowMs = 0;
      } else if (this.sinceArmMs >= this.cfg.leadMs) {
        // nobody spoke after the wake word: a false trigger, or the name said on its own
        this.disarm();
        return { pcm: new Int16Array(0), durationMs: 0, forced: false, timedOut: true };
      }
      return null;
    }

    this.belowMs = loud ? 0 : this.belowMs + this.frameMs;
    const heldMs = this.collected.length * this.frameMs;
    if (this.belowMs >= this.cfg.silenceMs) return this.finish(false);
    if (heldMs >= this.cfg.maxUtteranceMs) return this.finish(true);
    return null;
  }

  /** Ends an armed capture early (listening stopped); returns the utterance so far, if any. */
  flush(): CaptureResult | null {
    if (!this.armed || !this.speechSeen) {
      this.disarm();
      return null;
    }
    return this.finish(false);
  }

  private finish(forced: boolean): CaptureResult {
    const pcm = concat(this.collected);
    const durationMs = this.collected.length * this.frameMs;
    this.disarm();
    return { pcm, durationMs, forced, timedOut: false };
  }

  private disarm(): void {
    this.armed = false;
    this.speechSeen = false;
    this.collected = [];
    this.belowMs = 0;
    this.sinceArmMs = 0;
  }
}
