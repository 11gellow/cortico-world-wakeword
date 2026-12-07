/**
 * SenseVoiceSmall through sherpa-onnx's offline recognizer, in this process through the N-API addon.
 * It recognizes a whole utterance at once, so it is given the audio collected from a wake word until
 * the speaker stops, and answers with the text. Unlike the spotter it is not always running: it is
 * loaded on the first utterance after a wake word and the model (about 230 MB) is held while the
 * World is listening.
 *
 * Only Float32Array samples go in and JSON comes back; under Electron's Node the addon refuses
 * external buffers, and this path touches none.
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import type { Logger } from 'cortico/core/types.ts';

export const SAMPLE_RATE = 16_000;
const DEFAULT_THREADS = 2;

/** The part of sherpa-onnx-node used here; tests pass a fake. */
export interface RecognizerModule {
  OfflineRecognizer: {
    createAsync(config: Record<string, unknown>): Promise<OfflineRecognizer>;
  };
}
export interface OfflineRecognizer {
  createStream(): OfflineStream;
  decodeAsync(stream: OfflineStream): Promise<{ text?: string }>;
}
export interface OfflineStream {
  acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void;
}

export type RecognizerPhase = 'stopped' | 'loading' | 'running' | 'error';

/** Languages SenseVoice names; anything else is left to its own detection. */
const SENSEVOICE_CODES = new Set(['zh', 'en', 'ja', 'ko', 'yue', 'auto']);

export interface RecognizerFiles {
  model: string;
  tokens: string;
}

export interface RecognizerOptions {
  /** The model files, or why they are not there. */
  model: () => RecognizerFiles | { missing: string };
  /** ISO 639-1, `yue`, or `auto`; anything else becomes `auto`. */
  language: () => string;
  /** CPU threads for one decode; 0 picks two. */
  threads: () => number;
  log: Logger;
  load?: () => RecognizerModule;
}

export interface Transcript {
  text: string;
  ms: number;
  error: string | null;
}

const toFloat = (pcm: Int16Array): Float32Array => {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768;
  return out;
};

export class Recognizer {
  private rec: OfflineRecognizer | null = null;
  private phase: RecognizerPhase = 'stopped';
  private detail: string | null = null;
  private loaded = '';
  private starting: Promise<void> | null = null;
  private readonly decoding = new Set<Promise<unknown>>();

  constructor(private readonly opts: RecognizerOptions) {}

  get state(): { phase: RecognizerPhase; detail: string | null } {
    return { phase: this.phase, detail: this.detail };
  }

  get running(): boolean {
    return this.phase === 'running' && this.rec !== null;
  }

  get configChanged(): boolean {
    return this.phase === 'running' && this.loaded !== this.signature();
  }

  private signature(): string {
    return `${this.language()}/${this.threads()}`;
  }

  private language(): string {
    const want = this.opts.language();
    return SENSEVOICE_CODES.has(want) ? want : 'auto';
  }

  private threads(): number {
    return this.opts.threads() > 0 ? this.opts.threads() : DEFAULT_THREADS;
  }

  start(): Promise<void> {
    this.starting ??= this.doStart().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async doStart(): Promise<void> {
    if (this.running && !this.configChanged) return;
    const files = this.opts.model();
    // no model yet is not a failure: the World waits for the download
    if ('missing' in files) { await this.release(); this.phase = 'stopped'; this.detail = files.missing; return; }
    if (!existsSync(files.model) || !existsSync(files.tokens)) { this.phase = 'error'; this.detail = '识别模型文件不完整'; return; }
    this.phase = 'loading';
    this.detail = null;
    await this.release();
    const started = Date.now();
    try {
      const sherpa = (this.opts.load ?? loadSherpa)();
      this.rec = await sherpa.OfflineRecognizer.createAsync({
        featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
        modelConfig: {
          senseVoice: { model: files.model, language: this.language(), useInverseTextNormalization: 1 },
          tokens: files.tokens,
          numThreads: this.threads(),
          provider: 'cpu',
          debug: 0,
        },
      });
      this.loaded = this.signature();
      this.phase = 'running';
      this.opts.log.info(`SenseVoice 模型已载入(${Date.now() - started} ms)`);
    } catch (err) {
      this.rec = null;
      this.phase = 'error';
      const msg = (err as Error).message;
      this.detail = /Cannot find module|MODULE_NOT_FOUND/.test(msg)
        ? `当前平台（${process.platform}-${process.arch}）缺少 sherpa-onnx 运行库`
        : `识别模型载入失败: ${msg}`;
    }
  }

  async stop(): Promise<void> {
    await this.starting;
    if (this.phase !== 'error') this.phase = 'stopped';
    await this.release();
  }

  /**
   * Drops the recognizer and, once its decodes end, collects it. sherpa-onnx-node frees a model
   * only in its finalizer, so where the process exposes `gc` (`--expose-gc`) a full GC runs here;
   * elsewhere the hundreds of MB come back at the next one.
   */
  private async release(): Promise<void> {
    if (!this.rec) return;
    this.rec = null;
    await Promise.allSettled(this.decoding);
    (globalThis as { gc?: () => void }).gc?.();
  }

  /** One finished utterance to text. */
  async transcribe(pcm: Int16Array): Promise<Transcript> {
    const started = Date.now();
    const rec = this.rec;
    if (!rec) return { text: '', ms: 0, error: this.detail ?? '识别模型尚未加载' };
    try {
      const stream = rec.createStream();
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: toFloat(pcm) });
      const run: Promise<{ text?: string }> = rec.decodeAsync(stream).finally(() => this.decoding.delete(run));
      this.decoding.add(run);
      const r = await run;
      return { text: (r.text ?? '').trim(), ms: Date.now() - started, error: null };
    } catch (err) {
      return { text: '', ms: Date.now() - started, error: (err as Error).message };
    }
  }
}

export function loadSherpa(): RecognizerModule {
  return createRequire(import.meta.url)('sherpa-onnx-node') as RecognizerModule;
}
