/**
 * Fakes for the two sherpa-onnx models, so the chain can be tested without the real 230 MB.
 *
 * `fakeSpotter` fires a keyword once the audio it has been fed crosses a number of samples, which
 * is how a test says "the wake word was said here". `fakeRecognizer` answers with a line the test
 * chooses, optionally by the number of samples, so stripping and empty results can be exercised.
 */
import type { RecognizerModule } from '../../src/recognizer.ts';
import type { SpotterModule, SpotterStream } from '../../src/spotter.ts';

export interface FakeSpotter {
  module: SpotterModule;
  /** Keywords to report, in order; each is consumed by one trigger. */
  queue: string[];
  /** A trigger happens once this many samples have arrived since the last one. */
  everySamples: number;
  /** Samples fed in total. */
  samples: number;
  /** Configs the spotter was built with. */
  configs: Array<Record<string, unknown>>;
  /** Make loading fail with this message. */
  failWith?: string;
}

export function fakeSpotter(): FakeSpotter {
  const fake: FakeSpotter = {
    queue: [],
    everySamples: Number.POSITIVE_INFINITY,
    samples: 0,
    configs: [],
    module: null as unknown as SpotterModule,
  };
  let sinceTrigger = 0;
  let pendingHit: string | null = null;
  fake.module = {
    KeywordSpotter: class {
      constructor(config: Record<string, unknown>) {
        if (fake.failWith) throw new Error(fake.failWith);
        fake.configs.push(config);
      }
      createStream(): SpotterStream {
        return {
          acceptWaveform: (w) => {
            fake.samples += w.samples.length;
            sinceTrigger += w.samples.length;
            if (sinceTrigger >= fake.everySamples && fake.queue.length > 0) {
              sinceTrigger = 0;
              pendingHit = fake.queue.shift()!;
            }
          },
        };
      }
      isReady(): boolean {
        return pendingHit !== null;
      }
      decode(): void {}
      getResult(): { keyword?: string } {
        return pendingHit ? { keyword: pendingHit } : {};
      }
      reset(): void {
        pendingHit = null;
      }
    },
  } as unknown as SpotterModule;
  return fake;
}

export interface FakeRecognizer {
  module: RecognizerModule;
  /** What a decode answers; `samples` is the length of the utterance. */
  reply: (samples: number) => string;
  /** Utterances decoded, by sample count. */
  decoded: number[];
  /** Make a decode throw. */
  decodeError?: string;
  /** Make loading fail. */
  failWith?: string;
}

export function fakeRecognizer(reply: (samples: number) => string = () => '好的'): FakeRecognizer {
  const fake: FakeRecognizer = { reply, decoded: [], module: null as unknown as RecognizerModule };
  fake.module = {
    OfflineRecognizer: {
      createAsync: async () => {
        if (fake.failWith) throw new Error(fake.failWith);
        return {
          createStream: () => {
            let samples = 0;
            return {
              acceptWaveform: (w: { samples: Float32Array }) => { samples += w.samples.length; },
              get samples() { return samples; },
            };
          },
          decodeAsync: async (stream: { samples: number }) => {
            if (fake.decodeError) throw new Error(fake.decodeError);
            fake.decoded.push(stream.samples);
            return { text: fake.reply(stream.samples) };
          },
        };
      },
    },
  } as unknown as RecognizerModule;
  return fake;
}

/** A frame of 16 kHz PCM at roughly the given level, in dBFS. */
export function frameAt(db: number, samples = 320): Int16Array {
  const amplitude = db <= -100 ? 0 : Math.round(10 ** (db / 20) * 32768);
  const out = new Int16Array(samples);
  // a square wave, so RMS equals the amplitude and the level is exactly what was asked for
  for (let i = 0; i < samples; i++) out[i] = i % 2 === 0 ? amplitude : -amplitude;
  return out;
}

export const SILENT = frameAt(-100);
export const LOUD = frameAt(-20);
