/**
 * WakewordWorld — a custom voice wake word.
 *
 * What it is: a second pair of ears that is cheap enough to leave on. The desktop pet's own voice
 * input has three modes (hold a key, toggle a key, always listening), and all three cost something:
 * a key press every time, or every nearby conversation transcribed and sent to the model. This
 * World sits between them. A 3.3M-parameter keyword spotter runs on every frame of microphone
 * audio and nothing leaves the machine until it hears the name you chose.
 *
 * One chain, four stages, each replaceable:
 *
 *   mic (capture.ts) → keyword spotter (spotter.ts) → utterance (capture-segmenter.ts)
 *     → SenseVoice (recognizer.ts) → one event
 *
 * The spotter decodes continuously; SenseVoice is only asked to transcribe the stretch between a
 * wake word and the next pause. So the recurring cost is the spotter's, and the model is only
 * called for speech that was addressed to the bot.
 *
 * The pet's microphone, segmentation and recognition are inside the pet page and the desktop-pet
 * World with no interface open to other Worlds, so none of that chain is reused: this World opens
 * its own microphone and runs its own models. That is also why both can listen at once — if the pet's
 * own voice input is on, every utterance would arrive twice, so turning it off is the documented setup.
 *
 * Event vocabulary (when it wakes × how it reads):
 *   wakeword.request   a wake word and what was said after it   flush
 *   wakeword.called    only the name, nothing after it          flush
 *
 * Both are delivered at once rather than batched: the person said the bot's name and is waiting.
 */
import { existsSync } from 'node:fs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ToolDef, World, WorldHost, WorldLamp, WorldPanelDecl, WorldStreamSocket, WorldWebUiDecl,
} from 'cortico/core/types.ts';
import { nowIso } from 'cortico/core/util.ts';
import { modelsRoot } from 'cortico/paths.ts';
import { MicCapture, SAMPLE_RATE, type AudifyModule, type MicDevice } from './capture.ts';
import { UtteranceCapture, type CaptureConfig } from './capture-segmenter.ts';
import {
  WAKEWORD_CONFIG_GROUP, WAKEWORD_ID, WAKEWORD_TUNING_CONFIG_GROUP, type WakewordConfigSection,
} from './config.ts';
import { buildKeywordsFile, parseTokens, parseWakeWords, type KeywordsFile } from './keyword-tokens.ts';
import { Recognizer } from './recognizer.ts';
import { KWS_MODEL, ModelStore, SENSEVOICE_MODEL } from './runtime/model-store.ts';
import { KeywordSpotter } from './spotter.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));

/** One frame: 20 ms is the usual compromise between a responsive level meter and callback cost. */
const FRAME_MS = 20;
/** How many recent wakes the panel keeps. */
const RECENT_CAP = 30;
/** How often the level is pushed to an open panel; nothing else is on this clock. */
const TICK_MS = 100;
/** Recognition failures warn at most this often: a broken model would otherwise flood the log. */
const FAIL_WARN_GAP_MS = 60_000;

export const WAKEWORD_PANEL_DECLS: readonly WorldPanelDecl[] = [
  { id: 'wake', title: '唤醒', description: '麦克风、唤醒词、模型下载与最近输入。' },
];

export interface RecentWake {
  /** The wake word that fired. */
  keyword: string;
  /** What was said after it; empty when only the name was called. */
  text: string;
  at: number;
  /** How long recognition took, in ms. */
  ms: number;
  /** Why nothing was delivered, when nothing was. */
  dropped: string | null;
}

export interface WakewordWorldOptions {
  /** The shared `worlds.wakeword` section; read at use so hot changes take effect. */
  cfg: WakewordConfigSection;
  timezone: string;
  /** Where this World keeps its models and its generated keywords file. */
  dataDir: string;
  /** Writes the picked microphone back to config.json. */
  onDevice?: (device: string) => void;
  /** Where the models live; defaults to `<CORTICO_HOME>/models/wakeword`. */
  modelsDir?: string;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  audifyOverride?: AudifyModule;
  loadSpotter?: () => import('./spotter.ts').SpotterModule;
  loadRecognizer?: () => import('./recognizer.ts').RecognizerModule;
}

/** This World has no tools: hearing is purely inbound. */
export const WAKEWORD_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [];

export class WakewordWorld implements World {
  readonly id = WAKEWORD_ID;

  private host: WorldHost | null = null;
  private listening = false;
  private detail: string | null = null;

  private readonly capture: MicCapture;
  private readonly utterance: UtteranceCapture;
  private readonly spotter: KeywordSpotter;
  private readonly recognizer: Recognizer;
  private readonly kwsStore: ModelStore;
  private readonly senseVoiceStore: ModelStore;

  /** The keywords file as last built, so the panel can report what will and will not fire. */
  private keywords: KeywordsFile = { body: '', accepted: [], rejected: [] };
  /** The config value the current keywords file was built from. */
  private keywordsFrom = '\u0000';
  private readonly keywordsPath: string;

  private readonly recent: RecentWake[] = [];
  private readonly counts = { wakes: 0, delivered: 0, dropped: 0, timedOut: 0 };
  private lastFailWarnAt = 0;
  private failWarnSuppressed = 0;
  /** Open panel connections; the level meter is pushed to them rather than polled. */
  private readonly panelSockets = new Set<WorldStreamSocket>();
  /** The clock that pushes the level; nothing else depends on it. */
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  /** The wake word that armed the current capture, for the event text. */
  private armedBy = '';
  /** Transcriptions in flight, so `stop` can wait for them. */
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private readonly opts: WakewordWorldOptions) {
    const root = opts.modelsDir ?? join(modelsRoot(), WAKEWORD_ID);
    this.keywordsPath = join(opts.dataDir, 'wakeword-keywords.txt');

    this.kwsStore = new ModelStore(KWS_MODEL, join(root, KWS_MODEL.id), this.log, opts.fetchImpl);
    this.senseVoiceStore = new ModelStore(SENSEVOICE_MODEL, join(root, SENSEVOICE_MODEL.id), this.log, opts.fetchImpl);

    this.capture = new MicCapture({
      device: () => this.cfg.device,
      frameMs: FRAME_MS,
      onFrame: (frame) => this.onFrame(frame),
      log: this.log,
      audifyOverride: opts.audifyOverride,
    });
    this.utterance = new UtteranceCapture(this.captureConfig(), FRAME_MS);
    this.spotter = new KeywordSpotter({
      model: () => (this.kwsStore.complete
        ? {
          encoder: this.kwsStore.file('encoder'),
          decoder: this.kwsStore.file('decoder'),
          joiner: this.kwsStore.file('joiner'),
          tokens: this.kwsStore.file('tokens'),
        }
        : { missing: '唤醒词模型未下载' }),
      keywordsFile: () => this.keywordsPath,
      threshold: () => this.cfg.kws.threshold,
      score: () => this.cfg.kws.score,
      log: this.log,
      load: opts.loadSpotter,
    });
    this.recognizer = new Recognizer({
      model: () => this.senseVoiceFiles(),
      language: () => this.cfg.asr.language,
      threads: () => this.cfg.asr.threads,
      log: this.log,
      load: opts.loadRecognizer,
    });
  }

  private get cfg(): WakewordConfigSection {
    return this.opts.cfg;
  }

  /** Before `start`, logging has no host; a no-op logger keeps construction working. */
  private get log(): WorldHost['log'] {
    return this.host?.log ?? NO_LOG;
  }

  private captureConfig(): CaptureConfig {
    const c = this.cfg.capture;
    return {
      thresholdDb: c.thresholdDb,
      silenceMs: c.silenceMs,
      maxUtteranceMs: c.maxUtteranceMs,
      leadMs: c.leadMs,
      preRollMs: c.preRollMs,
    };
  }

  /**
   * SenseVoice's files: a directory the operator supplied, else this World's managed copy. The
   * desktop pet downloads the same export, so pointing at its directory avoids a second 230 MB.
   */
  private senseVoiceFiles(): { model: string; tokens: string } | { missing: string } {
    const own = this.cfg.asr.modelDir.trim();
    if (own) {
      const model = join(own, 'model.int8.onnx');
      const tokens = join(own, 'tokens.txt');
      if (existsSync(model) && existsSync(tokens)) return { model, tokens };
      return { missing: `自定义模型目录缺少 model.int8.onnx 或 tokens.txt（${own}）` };
    }
    if (!this.senseVoiceStore.complete) return { missing: '识别模型未下载' };
    return { model: this.senseVoiceStore.file('model'), tokens: this.senseVoiceStore.file('tokens') };
  }

  // ---- contract ------------------------------------------------------------

  /** The env prompt says the bot can be called by name; the names themselves are the variable. */
  envPromptVars(): Record<string, string> | null {
    const words = this.keywords.accepted.map((a) => a.text);
    if (words.length === 0) return null;
    return {
      'wakeword.words': words.join('、'),
      'wakeword.speaker': this.cfg.speaker,
    };
  }

  tools(): ToolDef[] {
    return [];
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    this.syncKeywords();
    // the panel's level meter is pushed, not polled, so this runs whether or not listening started
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    if (!this.kwsStore.complete) {
      this.detail = '唤醒词模型未下载。请在「唤醒」面板下载模型。';
      host.log.warn(`语音唤醒词 World 已启动,但${this.detail}`);
      return;
    }
    await this.spotter.start();
    if (this.cfg.autoListen) {
      const err = this.startListening();
      if (err) host.log.warn(`语音唤醒词没能开始收听: ${err}`);
    }
    const ready = this.keywords.accepted.map((a) => a.text).join('、') || '(没有可用的唤醒词)';
    host.log.info(`语音唤醒词 World 已启动,唤醒词: ${ready}`);
  }

  async stop(): Promise<void> {
    this.stopListening();
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    for (const s of [...this.panelSockets]) s.close('World 停止');
    this.panelSockets.clear();
    this.spotter.stop();
    await Promise.allSettled(this.pending);
    await this.recognizer.stop();
    this.host = null;
  }

  /** The level and the armed flag, for an open panel; skipped when nobody is looking. */
  private tick(): void {
    if (this.panelSockets.size === 0) return;
    this.toPanels({
      type: 'level',
      level: this.utterance.level,
      armed: this.utterance.active,
      listening: this.listening,
    });
  }

  private toPanels(frame: Record<string, unknown>): void {
    if (this.panelSockets.size === 0) return;
    const payload = JSON.stringify(frame);
    for (const s of this.panelSockets) s.send(payload);
  }

  // ---- mic → spotter → utterance → recognizer → event ---------------------

  /** Starts listening; returns the wording of the failure, or null. */
  private startListening(): string | null {
    if (this.listening) return null;
    if (!this.kwsStore.complete) return '唤醒词模型未下载';
    if (this.keywords.accepted.length === 0) return '没有可用的唤醒词';
    this.utterance.configure(this.captureConfig());
    const err = this.capture.start();
    if (err) {
      this.detail = err;
      return err;
    }
    this.listening = true;
    this.detail = null;
    return null;
  }

  private stopListening(): void {
    if (!this.listening) return;
    this.capture.stop();
    this.listening = false;
    // a request in progress still goes through: pressing stop right after speaking is normal
    const tail = this.utterance.flush();
    if (tail && tail.pcm.length > 0) this.transcribe(tail.pcm, this.armedBy, tail.durationMs);
  }

  /**
   * Every frame, on audify's callback thread. The spotter sees all audio; an armed capture also
   * collects it, so a request said in the same breath as the wake word is not split.
   */
  private onFrame(frame: Int16Array): void {
    this.utterance.observe(frame);

    if (this.utterance.active) {
      const done = this.utterance.push(frame);
      if (!done) return;
      if (done.timedOut) {
        this.counts.timedOut++;
        this.note({ keyword: this.armedBy, text: '', at: Date.now(), ms: 0, dropped: '等待语音超时' });
        if (this.cfg.deliverBareWake) void this.deliverCalled(this.armedBy);
        return;
      }
      this.transcribe(done.pcm, this.armedBy, done.durationMs);
      return;
    }

    // waiting for a wake word: only the spotter runs
    const hits = this.spotter.push(frame);
    if (hits.length === 0) return;
    this.counts.wakes++;
    this.armedBy = hits[hits.length - 1];
    this.utterance.arm(this.utterance.preRollFrames);
    this.toPanels({ type: 'wake', keyword: this.armedBy, at: Date.now() });
  }

  /** One utterance to text and then to an event; failures are noted, never thrown at the caller. */
  private transcribe(pcm: Int16Array, keyword: string, durationMs: number): void {
    const run = (async () => {
      await this.recognizer.start();
      const result = await this.recognizer.transcribe(pcm);
      if (result.error) {
        this.counts.dropped++;
        this.note({ keyword, text: '', at: Date.now(), ms: result.ms, dropped: result.error });
        this.warnTranscribeFailed(result.error);
        return;
      }
      const spoken = this.cfg.stripWakeWord ? stripLeadingWakeWord(result.text, this.keywords) : result.text;
      if (!spoken.trim()) {
        // the recognizer heard only the wake word, or nothing it could read
        this.note({ keyword, text: '', at: Date.now(), ms: result.ms, dropped: '未识别到后续语音' });
        if (this.cfg.deliverBareWake) await this.deliverCalled(keyword);
        return;
      }
      this.note({ keyword, text: spoken, at: Date.now(), ms: result.ms, dropped: null });
      await this.deliverRequest(keyword, spoken, durationMs);
    })().finally(() => this.pending.delete(run));
    this.pending.add(run);
  }

  private async deliverRequest(keyword: string, text: string, durationMs: number): Promise<void> {
    const host = this.host;
    if (!host) return;
    this.counts.delivered++;
    await host
      .pushEvent(
        {
          ts: nowIso(this.opts.timezone),
          source: this.id,
          type: 'wakeword.request',
          text: `[唤醒] ${this.cfg.speaker}叫了你「${keyword}」,接着说:${text}`,
          senderKey: `wakeword:${this.cfg.speaker}`,
          meta: { keyword, durationMs },
        },
        // the person said the bot's name and is waiting, so this goes in at once
        { trigger: 'flush' },
      )
      .catch((e) => host.log.warn('唤醒事件投递失败', { err: String(e) }));
  }

  private async deliverCalled(keyword: string): Promise<void> {
    const host = this.host;
    if (!host) return;
    this.counts.delivered++;
    await host
      .pushEvent(
        {
          ts: nowIso(this.opts.timezone),
          source: this.id,
          type: 'wakeword.called',
          text: `[唤醒] ${this.cfg.speaker}叫了你一声「${keyword}」,后面没说别的。`,
          senderKey: `wakeword:${this.cfg.speaker}`,
          meta: { keyword },
        },
        { trigger: 'flush' },
      )
      .catch((e) => host.log.warn('唤醒事件投递失败', { err: String(e) }));
  }

  private warnTranscribeFailed(error: string): void {
    const now = Date.now();
    if (now - this.lastFailWarnAt < FAIL_WARN_GAP_MS) {
      this.failWarnSuppressed++;
      return;
    }
    const same = this.failWarnSuppressed > 0 ? `,此前 ${this.failWarnSuppressed} 条同类未记` : '';
    this.lastFailWarnAt = now;
    this.failWarnSuppressed = 0;
    this.log.warn(`唤醒后的识别失败: ${error}(累计丢弃 ${this.counts.dropped} 句${same})`);
  }

  private note(entry: RecentWake): void {
    this.recent.unshift(entry);
    while (this.recent.length > RECENT_CAP) this.recent.pop();
    this.toPanels({ type: 'result', ...entry });
  }

  // ---- wake words ---------------------------------------------------------

  /**
   * Rebuilds the keywords file when the config value changed. The spotter reads a file, so a new
   * wake word means writing it and letting the spotter notice (`configChanged`); the vocabulary
   * check needs `tokens.txt`, so before the model is downloaded a wake word is accepted
   * provisionally and re-checked once it is there.
   */
  private syncKeywords(): void {
    if (this.cfg.words === this.keywordsFrom && this.keywords.accepted.length > 0) return;
    const source = this.kwsStore.read('tokens');
    const vocabulary = source ? parseTokens(source) : undefined;
    this.keywords = buildKeywordsFile(parseWakeWords(this.cfg.words), vocabulary);
    this.keywordsFrom = this.cfg.words;
    try {
      mkdirSync(this.opts.dataDir, { recursive: true });
      writeFileSync(this.keywordsPath, this.keywords.body ? `${this.keywords.body}\n` : '', 'utf8');
    } catch (err) {
      this.detail = `无法写入唤醒词文件 ${this.keywordsPath}：${(err as Error).message}`;
      this.log.warn(this.detail);
      return;
    }
    for (const bad of this.keywords.rejected) {
      this.log.warn(`唤醒词「${bad.text}」用不了: ${rejectionWording(bad)}`);
    }
  }

  /** Re-reads the wake words and reloads the spotter if they changed. */
  private async applyKeywords(): Promise<string> {
    const before = this.keywordsFrom;
    this.syncKeywords();
    if (before === this.keywordsFrom && !this.spotter.configChanged) return '唤醒词未更改';
    await this.spotter.start();
    const ok = this.keywords.accepted.map((a) => a.text).join('、');
    const bad = this.keywords.rejected.map((r) => `${r.text}(${rejectionWording(r)})`).join('、');
    if (!ok) return `没有可用的唤醒词${bad ? `: ${bad}` : ''}`;
    return `唤醒词已更新：${ok}${bad ? `；不支持的唤醒词：${bad}` : ''}`;
  }

  // ---- WebUI --------------------------------------------------------------

  /**
   * Three lamps, because the three break independently: the spotter can be loaded while the
   * microphone is not open, and recognition can be missing while the wake word still fires (the
   * panel then shows the wake but no text). One aggregate lamp could only report the worst of them
   * and the reader would still have to guess which.
   */
  private lamps(): WorldLamp[] {
    const spotter = this.spotter.state;
    const recognizer = this.recognizer.state;
    return [
      {
        label: '麦克风',
        ...(this.listening
          ? this.detail
            ? { state: 'error' as const, hint: this.detail }
            : { state: 'online' as const, hint: this.capture.current?.name ?? '收听中' }
          : { state: 'offline' as const, hint: this.detail ?? '未开始收听' }),
      },
      {
        label: '唤醒词检测',
        ...(spotter.phase === 'error'
          ? { state: 'error' as const, hint: spotter.detail ?? '载入失败' }
          : spotter.phase === 'loading'
            ? { state: 'loading' as const, hint: '载入中' }
            : spotter.phase === 'running'
              ? { state: 'online' as const, hint: this.keywords.accepted.map((a) => a.text).join('、') }
              : { state: 'offline' as const, hint: spotter.detail ?? '未载入' }),
      },
      {
        label: '唤醒后识别',
        ...(recognizer.phase === 'error'
          ? { state: 'error' as const, hint: recognizer.detail ?? '载入失败' }
          : recognizer.phase === 'loading'
            ? { state: 'loading' as const, hint: '载入中' }
            : recognizer.phase === 'running'
              ? { state: 'online' as const, hint: SENSEVOICE_MODEL.label }
              : { state: 'offline' as const, hint: recognizer.detail ?? '首次唤醒时载入' }),
      },
    ];
  }

  webUi(): WorldWebUiDecl {
    const last = this.recent[0];
    const words = this.keywords.accepted.map((a) => a.text).join('、');
    return {
      lamps: this.lamps(),
      badges: [
        {
          label: '唤醒词',
          value: words || '未设置',
          tone: words ? 'on' : 'off',
        },
        {
          label: '收听',
          value: this.listening ? (this.capture.current?.name ?? '进行中') : '未开始',
          tone: this.listening ? 'on' : 'off',
        },
        {
          label: '已唤醒',
          value: this.counts.wakes,
          tone: this.counts.wakes > 0 ? 'plain' : 'off',
        },
        {
          label: '最近识别结果',
          value: last ? (last.text || last.dropped || '—').slice(0, 18) : '—',
          tone: last ? 'plain' : 'off',
        },
      ],
      panels: [...WAKEWORD_PANEL_DECLS],
      invoke: (panel, method, args) => this.invokePanel(panel, method, args),
      stream: (panel, socket) => {
        if (panel !== 'wake') {
          socket.close(`未知面板流: ${panel}`);
          return;
        }
        this.panelSockets.add(socket);
        socket.onClose(() => this.panelSockets.delete(socket));
      },
      promptDocs: [
        {
          key: 'worlds.wakeword.envPrompt',
          title: '语音唤醒词 · 环境提示词',
          description: '向桌宠说明唤醒词和语音消息的处理方式。',
          path: ENV_PROMPT_FILE,
          role: 'envPrompt',
          vars: [
            { name: 'wakeword.words', description: '当前可识别的唤醒词。' },
            { name: 'wakeword.speaker', description: '语音消息中的说话人名称。' },
          ],
        },
      ],
      config: [WAKEWORD_CONFIG_GROUP, WAKEWORD_TUNING_CONFIG_GROUP],
    };
  }

  /** Everything the panel shows, in one read. */
  wakeState(message?: string): Record<string, unknown> {    return {
      message: message ?? null,
      listening: this.listening,
      detail: this.detail,
      device: this.cfg.device,
      current: this.capture.current?.name ?? null,
      devices: this.capture.devices().map((d: MicDevice) => ({ name: d.name, isDefault: d.isDefault })),
      level: this.utterance.level,
      thresholdDb: this.cfg.capture.thresholdDb,
      armed: this.utterance.active,
      words: {
        accepted: this.keywords.accepted.map((a) => ({ text: a.text, tokens: a.tokens.join(' ') })),
        rejected: this.keywords.rejected.map((r) => ({ text: r.text, reason: rejectionWording(r) })),
      },
      spotter: this.spotter.state,
      recognizer: this.recognizer.state,
      models: [this.kwsStore.state(), this.senseVoiceStore.state()],
      ownModelDir: this.cfg.asr.modelDir,
      counts: { ...this.counts },
      recent: [...this.recent],
      sampleRate: SAMPLE_RATE,
    };
  }

  /** The panel's method calls; public so tests drive the panel the way the WebUI does. */
  async invokePanel(panel: string, method: string, args: unknown[]): Promise<unknown> {
    if (panel !== 'wake') throw new Error(`未知面板: ${panel}`);
    switch (method) {
      case 'state':
        return this.wakeState();
      case 'start': {
        const err = this.startListening();
        return this.wakeState(err ?? '开始收听');
      }
      case 'stop': {
        this.stopListening();
        return this.wakeState('已停止收听');
      }
      case 'setDevice': {
        const name = typeof args[0] === 'string' ? args[0] : '';
        this.cfg.device = name;
        this.opts.onDevice?.(name);
        if (!this.listening) return this.wakeState(`下次收听将使用「${name || '系统默认'}」`);
        // the device is fixed when the stream opens, so switching reopens it
        this.capture.stop();
        this.listening = false;
        const err = this.startListening();
        const now = this.capture.current?.name ?? (name || '系统默认');
        return this.wakeState(err ?? `麦克风已切换为「${now}」`);
      }
      case 'applyWords':
        return this.wakeState(await this.applyKeywords());
      case 'downloadModel': {
        const which = typeof args[0] === 'string' ? args[0] : '';
        const store = which === SENSEVOICE_MODEL.id ? this.senseVoiceStore
          : which === KWS_MODEL.id ? this.kwsStore
            : null;
        if (!store) throw new Error(`未知模型: ${which}`);
        try {
          await store.download();
        } catch (err) {
          return this.wakeState(`下载失败：${(err as Error).message}`);
        }
        if (store === this.kwsStore) {
          // tokens.txt only arrives with the model, so wake words were accepted unchecked until now
          this.keywordsFrom = '\u0000';
          await this.applyKeywords();
        }
        return this.wakeState(`${store.spec.label} 已下载`);
      }
      case 'clearRecent':
        this.recent.length = 0;
        return this.wakeState('已清空最近记录');
      default:
        throw new Error(`未知方法: ${method}`);
    }
  }
}

/** The wording for a wake word that cannot be used. */
export function rejectionWording(problem: { reason: string; unknown?: string[] }): string {
  switch (problem.reason) {
    case 'empty':
      return '唤醒词为空';
    case 'not-han':
      return '仅支持汉字';
    case 'unknown-tokens':
      return `模型不支持以下读音：${(problem.unknown ?? []).join(' ')}`;
    default:
      return problem.reason;
  }
}

/**
 * Removes the wake word from the front of a transcription. The recognizer transcribes the wake word
 * too, because the capture starts before it ended; matching is on the plain characters so the
 * recognizer's punctuation between the name and the request does not get in the way.
 */
export function stripLeadingWakeWord(text: string, keywords: KeywordsFile): string {
  const trimmed = text.trim();
  for (const { text: word } of keywords.accepted) {
    // the recognizer may put punctuation or a space after the name
    const at = trimmed.indexOf(word);
    if (at >= 0 && at <= 2) return trimmed.slice(at + word.length).replace(/^[\s,，.。!！?？、:：~～]+/, '').trim();
  }
  return trimmed;
}

const NO_LOG = {
  child() { return this; },
  info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {},
} as unknown as WorldHost['log'];
