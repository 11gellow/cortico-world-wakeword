/**
 * Managed model downloads. Two models are needed: the keyword spotting model that is always
 * listening (about 5 MB) and SenseVoiceSmall, which transcribes what follows a wake word (about
 * 230 MB). Files of a model live together in `<CORTICO_HOME>/models/wakeword/<model id>/`.
 *
 * Every file is pinned and checked against its published SHA-256. A file downloads to
 * `<name>.partial` and is renamed into place only once the hash matches, so an interrupted or
 * corrupted download never passes for a complete one. A model is usable only when all its files
 * are present; a half-downloaded model behaves exactly like an absent one.
 *
 * Sources are tried in order. ModelScope answers from mainland China and is first for both models.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'cortico/core/types.ts';
import { downloadFile } from './download.ts';

export interface ModelFile {
  /** How the recognizer loads the file; names differ between models, roles do not. */
  role: string;
  name: string;
  bytes: number;
  sha256: string;
}

export interface ModelSpec {
  /** Directory name under the models root; also what the panel shows. */
  id: string;
  /** For the panel. */
  label: string;
  files: readonly ModelFile[];
  /** Tried in order for each file. */
  sources: ReadonlyArray<(file: string) => string>;
  /** Where the files come from and under what licence, for the panel and the notices. */
  origin: string;
}

/**
 * The keyword spotter's model: the int8 export of
 * `sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01`, with the fp32 decoder the model card
 * recommends (quantizing a 181 KB decoder buys nothing and costs accuracy). Trained on WenetSpeech,
 * so Chinese only. It is not on Hugging Face under its authors' names; the other official copy is a
 * `.tar.bz2` on sherpa-onnx's GitHub releases, which the README tells how to unpack by hand.
 */
export const KWS_MODEL: ModelSpec = {
  id: 'kws-zipformer-wenetspeech-3.3M-2024-01-01',
  label: 'KWS Zipformer (WenetSpeech 3.3M)',
  files: [
    {
      role: 'encoder',
      name: 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
      bytes: 4_807_159,
      sha256: '017af32f2c0138f931d05fbc009ee864295e910aff304f77d2f563815fc834fb',
    },
    {
      role: 'decoder',
      name: 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
      bytes: 181_025,
      sha256: 'fe53b8d6a07bc5373d1770649025a5a985c8fb3dab70323386a1b73aacba0546',
    },
    {
      role: 'joiner',
      name: 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
      bytes: 65_208,
      sha256: '431de10b554f134ef8af320feea2db337e641290449a3d3f6cb6e5f5fd2c9c3d',
    },
    {
      role: 'tokens',
      name: 'tokens.txt',
      bytes: 1_627,
      sha256: '72316508d9119696145abc6f1f8cdc46287535c34e5ce7e595f845cb1499cf2e',
    },
  ],
  sources: [
    (file) => `https://modelscope.cn/models/pkufool/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01/resolve/master/${file}`,
  ],
  origin: 'pkufool/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01 (Apache-2.0)',
};

/**
 * FunASR's SenseVoiceSmall, int8, as sherpa-onnx loads it. The same export the desktop pet uses for
 * its own voice input, so a deployment that already downloaded it there pays the 230 MB once:
 * the files are byte-identical, and pointing this World's model directory at the pet's copy works.
 */
export const SENSEVOICE_MODEL: ModelSpec = {
  id: 'sensevoice-small-int8-2024-07-17',
  label: 'SenseVoiceSmall (FunASR)',
  files: [
    {
      role: 'model',
      name: 'model.int8.onnx',
      bytes: 239_233_841,
      sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
    },
    {
      role: 'tokens',
      name: 'tokens.txt',
      bytes: 315_894,
      sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
    },
  ],
  sources: [
    (file) => `https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/master/${file}`,
    (file) => `https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/${file}`,
  ],
  origin: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17 (FunASR model licence)',
};

export type ModelPhase = 'absent' | 'downloading' | 'ready' | 'error';

export interface ModelState {
  id: string;
  label: string;
  phase: ModelPhase;
  dir: string;
  /** Bytes on disk of the files in place, plus what has arrived of the one being fetched. */
  done: number;
  total: number;
  /** The file being fetched, or why the model is unusable. */
  detail: string | null;
  /** The files still missing, by name. */
  missing: string[];
}

function sha256(path: string): Promise<string> {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', fail)
      .on('end', () => done(hash.digest('hex')));
  });
}

export class ModelStore {
  private active: { name: string; done: number } | null = null;
  private failure: string | null = null;
  readonly total: number;

  /** `dir` holds this model's files and nothing else. */
  constructor(
    readonly spec: ModelSpec,
    readonly dir: string,
    private readonly log: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.total = spec.files.reduce((sum, f) => sum + f.bytes, 0);
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  /** The file of a role, whatever it is named. */
  file(role: string): string {
    const spec = this.spec.files.find((f) => f.role === role);
    if (!spec) throw new Error(`${this.spec.id} 没有 ${role} 这个文件`);
    return this.path(spec.name);
  }

  /** Every role as a path; what a recognizer is handed. */
  paths(): Record<string, string> {
    return Object.fromEntries(this.spec.files.map((f) => [f.role, this.path(f.name)]));
  }

  /** Every file is in place, so the model can load. */
  get complete(): boolean {
    return this.spec.files.every((f) => existsSync(this.path(f.name)));
  }

  get downloading(): boolean {
    return this.active !== null;
  }

  /** The text of a file, for a table that is read rather than loaded; null when absent. */
  read(role: string): string | null {
    const path = this.file(role);
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
  }

  state(): ModelState {
    const missing = this.spec.files.filter((f) => !existsSync(this.path(f.name))).map((f) => f.name);
    let done = 0;
    for (const f of this.spec.files) {
      const path = this.path(f.name);
      if (existsSync(path)) done += statSync(path).size;
    }
    const base = { id: this.spec.id, label: this.spec.label, dir: this.dir, total: this.total, missing };
    if (this.active) return { ...base, phase: 'downloading', done: done + this.active.done, detail: this.active.name };
    if (this.failure) return { ...base, phase: 'error', done, detail: this.failure };
    if (missing.length === 0) return { ...base, phase: 'ready', done, detail: null };
    return { ...base, phase: 'absent', done, detail: null };
  }

  /**
   * Downloads every missing file. A second concurrent call is refused: two downloads of one file
   * would write the same `.partial`.
   */
  async download(): Promise<void> {
    if (this.active) throw new Error(`${this.spec.label} 正在下载`);
    this.failure = null;
    mkdirSync(this.dir, { recursive: true });
    try {
      for (const spec of this.spec.files) {
        if (existsSync(this.path(spec.name))) continue;
        await this.fetchOne(spec);
      }
      this.log.info(`${this.spec.label} 已齐 ${this.dir}`);
    } catch (err) {
      this.failure = (err as Error).message;
      this.log.warn(`${this.spec.label} 下载失败：${this.failure}`);
      throw err;
    }
  }

  private async fetchOne(spec: ModelFile): Promise<void> {
    const dest = this.path(spec.name);
    const partial = `${dest}.partial`;
    const reasons: string[] = [];
    for (const source of this.spec.sources) {
      const url = source(spec.name);
      rmSync(partial, { force: true });
      this.active = { name: spec.name, done: 0 };
      try {
        await downloadFile(url, partial, {
          fetchImpl: this.fetchImpl,
          onProgress: (done) => {
            if (this.active?.name === spec.name) this.active.done = done;
          },
        });
        const digest = await sha256(partial);
        if (digest !== spec.sha256) throw new Error(`内容校验不符(${digest.slice(0, 12)}…)`);
        renameSync(partial, dest);
        this.log.info(`${this.spec.label} 的 ${spec.name} 已就位`);
        return;
      } catch (err) {
        reasons.push(`${new URL(url).host}: ${(err as Error).message}`);
      } finally {
        rmSync(partial, { force: true });
        this.active = null;
      }
    }
    throw new Error(`下载 ${spec.name} 失败(${reasons.join('; ')})`);
  }
}
