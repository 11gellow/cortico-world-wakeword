/**
 * Runs the keyword spotter against the real model and a real wave file, so the pinyin conversion and
 * the spotter's configuration can be checked outside the unit tests (which use fakes).
 *
 *   npx tsx scripts/check-real-models.ts <model dir> <wav> [wake word...]
 *
 * `<model dir>` is where the panel put the KWS model, by default
 * `<CORTICO_HOME>/models/wakeword/kws-zipformer-wenetspeech-3.3M-2024-01-01/`. The wave file must be
 * single-channel 16-bit; the model's own `test_wavs/` are a good start, with 蒋友伯 or 周望军 as the
 * wake word. Audio is fed in 100 ms chunks, the way the microphone delivers it.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildKeywordsFile, parseTokens } from '../src/keyword-tokens.ts';
import { KWS_MODEL } from '../src/runtime/model-store.ts';

const [modelDir, wav, ...words] = process.argv.slice(2);
if (!modelDir || !wav) {
  console.error('用法: tsx scripts/check-real-models.ts <模型目录> <wav> [唤醒词...]');
  process.exit(2);
}
if (words.length === 0) words.push('你好小酷');

const require_ = createRequire(import.meta.url);
const sherpa = require_('sherpa-onnx-node') as {
  KeywordSpotter: new (config: Record<string, unknown>) => {
    createStream(): { acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void };
    isReady(s: unknown): boolean;
    decode(s: unknown): void;
    reset(s: unknown): void;
    getResult(s: unknown): { keyword?: string };
  };
  readWave(path: string): { sampleRate: number; samples: Float32Array };
};

const paths = Object.fromEntries(KWS_MODEL.files.map((f) => [f.role, join(modelDir, f.name)]));
const absent = Object.values(paths).filter((p) => !existsSync(p));
if (absent.length > 0) {
  console.error(`模型目录里缺这些文件:\n  ${absent.join('\n  ')}`);
  console.error(`目录里现有: ${readdirSync(modelDir).join(', ')}`);
  process.exit(1);
}

const vocabulary = parseTokens(readFileSync(paths.tokens, 'utf8'));
const keywords = buildKeywordsFile(words, vocabulary);
for (const bad of keywords.rejected) console.error(`唤醒词「${bad.text}」用不了: ${bad.reason} ${bad.unknown?.join(' ') ?? ''}`);
if (keywords.accepted.length === 0) process.exit(1);
for (const a of keywords.accepted) console.log(`唤醒词 ${a.text} → ${a.tokens.join(' ')}`);

const keywordsPath = join(tmpdir(), 'wakeword-check-keywords.txt');
writeFileSync(keywordsPath, `${keywords.body}\n`, 'utf8');

const spotter = new sherpa.KeywordSpotter({
  featConfig: { sampleRate: 16_000, featureDim: 80 },
  modelConfig: {
    transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner },
    tokens: paths.tokens,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
  },
  keywordsFile: keywordsPath,
  keywordsThreshold: 0.25,
  keywordsScore: 1,
});

const audio = sherpa.readWave(wav);
const stream = spotter.createStream();
const chunk = Math.round(audio.sampleRate / 10);
const hits: Array<{ keyword: string; atMs: number }> = [];
const drain = (atMs: number) => {
  while (spotter.isReady(stream)) {
    spotter.decode(stream);
    const keyword = spotter.getResult(stream).keyword;
    if (keyword) {
      hits.push({ keyword, atMs });
      spotter.reset(stream);
    }
  }
};
const started = Date.now();
for (let at = 0; at < audio.samples.length; at += chunk) {
  stream.acceptWaveform({ sampleRate: audio.sampleRate, samples: audio.samples.subarray(at, at + chunk) });
  drain(Math.round((at / audio.sampleRate) * 1000));
}
// trailing silence, so a wake word at the very end still decodes
stream.acceptWaveform({ sampleRate: audio.sampleRate, samples: new Float32Array(audio.sampleRate) });
drain(Math.round((audio.samples.length / audio.sampleRate) * 1000));

const audioMs = Math.round((audio.samples.length / audio.sampleRate) * 1000);
const spentMs = Date.now() - started;
console.log(`音频 ${audioMs} ms,检测用了 ${spentMs} ms(实时的 ${(spentMs / audioMs).toFixed(2)} 倍)`);
if (hits.length === 0) {
  console.log('没有听见唤醒词。');
  process.exit(1);
}
for (const hit of hits) console.log(`听见「${hit.keyword}」在 ${hit.atMs} ms`);
