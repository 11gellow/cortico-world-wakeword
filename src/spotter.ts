/**
 * The keyword spotter: sherpa-onnx's streaming `KeywordSpotter` on the wenetspeech KWS model
 * (`runtime/model-store.ts`), about 3.3M parameters, running in this process through the N-API
 * addon. This is the part that is always listening, so it has to stay cheap; at this size a 100 ms
 * chunk decodes in well under 100 ms on one thread.
 *
 * Audio goes in as it arrives and detections come out through `onDetect`. The spotter keeps its own
 * stream state across chunks, which is what lets a wake word be recognized while it is still being
 * spoken; after each detection the stream is reset so the same keyword can fire again.
 *
 * The keywords come from a file the caller writes (`keyword-tokens.ts` builds its body), so changing
 * the wake words means building a new spotter. `signature` is what the current configuration hashes
 * to, so the World can tell whether the loaded spotter is still the right one.
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import type { Logger } from 'cortico/core/types.ts';

export const SAMPLE_RATE = 16_000;

/** The part of sherpa-onnx-node used here; tests pass a fake. */
export interface SpotterModule {
  KeywordSpotter: new (config: Record<string, unknown>) => SpotterHandle;
}

export interface SpotterHandle {
  createStream(): SpotterStream;
  isReady(stream: SpotterStream): boolean;
  decode(stream: SpotterStream): void;
  reset(stream: SpotterStream): void;
  getResult(stream: SpotterStream): { keyword?: string };
}

export interface SpotterStream {
  acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void;
}

export type SpotterPhase = 'stopped' | 'loading' | 'running' | 'error';

export interface SpotterModelFiles {
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
}

export interface SpotterOptions {
  /** The model files, or why they are not there. */
  model: () => SpotterModelFiles | { missing: string };
  /** Path of the keywords file the caller wrote; its body decides what fires. */
  keywordsFile: () => string;
  /**
   * How sure the spotter must be before it reports a keyword, 0 to 1. The model's own default is
   * 0.25; lower hears the wake word more often and also hears it when it was not said.
   */
  threshold: () => number;
  /**
   * Added to the score of every keyword token. Raising it makes a keyword easier to reach from a
   * partial match, so it trades missed wake words for false ones. The model's default is 1.
   */
  score: () => number;
  log: Logger;
  load?: () => SpotterModule;
}

export function loadSherpa(): SpotterModule {
  return createRequire(import.meta.url)('sherpa-onnx-node') as SpotterModule;
}

const toFloat = (pcm: Int16Array): Float32Array => {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768;
  return out;
};

export class KeywordSpotter {
  private spotter: SpotterHandle | null = null;
  private stream: SpotterStream | null = null;
  private phase: SpotterPhase = 'stopped';
  private detail: string | null = null;
  private loaded = '';
  private starting: Promise<void> | null = null;
  private detections = 0;

  constructor(private readonly opts: SpotterOptions) {}

  get state(): { phase: SpotterPhase; detail: string | null; detections: number } {
    return { phase: this.phase, detail: this.detail, detections: this.detections };
  }

  get running(): boolean {
    return this.phase === 'running' && this.spotter !== null;
  }

  /** The keywords file or a threshold changed since the spotter was built. */
  get configChanged(): boolean {
    return this.phase === 'running' && this.loaded !== this.signature();
  }

  private signature(): string {
    return `${this.opts.keywordsFile()}/${this.opts.threshold()}/${this.opts.score()}`;
  }

  start(): Promise<void> {
    this.starting ??= this.doStart().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async doStart(): Promise<void> {
    if (this.running && !this.configChanged) return;
    const files = this.opts.model();
    // no model yet is not a failure: the World waits for the download
    if ('missing' in files) {
      this.release();
      this.phase = 'stopped';
      this.detail = files.missing;
      return;
    }
    const keywords = this.opts.keywordsFile();
    if (!keywords || !existsSync(keywords)) {
      this.release();
      this.phase = 'stopped';
      this.detail = '没有可用的唤醒词';
      return;
    }
    this.phase = 'loading';
    this.detail = null;
    this.release();
    const started = Date.now();
    try {
      const sherpa = (this.opts.load ?? loadSherpa)();
      this.spotter = new sherpa.KeywordSpotter({
        featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
        modelConfig: {
          transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
          tokens: files.tokens,
          numThreads: 1,
          provider: 'cpu',
          debug: 0,
        },
        keywordsFile: keywords,
        keywordsThreshold: this.opts.threshold(),
        keywordsScore: this.opts.score(),
      });
      this.stream = this.spotter.createStream();
      this.loaded = this.signature();
      this.phase = 'running';
      this.opts.log.info(`唤醒词检测已就绪(${Date.now() - started} ms)`);
    } catch (err) {
      this.spotter = null;
      this.stream = null;
      this.phase = 'error';
      const msg = (err as Error).message;
      this.detail = /Cannot find module|MODULE_NOT_FOUND/.test(msg)
        ? `当前平台（${process.platform}-${process.arch}）缺少 sherpa-onnx 运行库`
        : `唤醒词模型载入失败: ${msg}`;
      this.opts.log.warn(this.detail);
    }
  }

  stop(): void {
    if (this.phase !== 'error') this.phase = 'stopped';
    this.release();
  }

  private release(): void {
    this.spotter = null;
    this.stream = null;
  }

  /**
   * One frame of microphone audio. Returns the wake words heard in it, usually none; a frame may
   * complete more than one keyword when they overlap.
   */
  push(frame: Int16Array): string[] {
    const spotter = this.spotter;
    const stream = this.stream;
    if (!spotter || !stream) return [];
    const hits: string[] = [];
    try {
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: toFloat(frame) });
      while (spotter.isReady(stream)) {
        spotter.decode(stream);
        const keyword = spotter.getResult(stream).keyword;
        if (keyword) {
          hits.push(keyword);
          this.detections++;
          // the spotter holds the match until the stream is reset, so without this every later
          // frame would report the same wake word again
          spotter.reset(stream);
        }
      }
    } catch (err) {
      this.phase = 'error';
      this.detail = `唤醒词检测出错: ${(err as Error).message}`;
      this.opts.log.warn(this.detail);
      this.release();
    }
    return hits;
  }
}
