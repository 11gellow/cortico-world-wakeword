/**
 * The whole chain, with fake models and a fake microphone: a frame crosses the spotter, the wake
 * word arms a capture, the pause ends it, the recognizer answers, and one event goes out.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dryMountWorld, fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { WAKEWORD } from '../src/definition.ts';
import { WAKEWORD_DEFAULTS, type WakewordConfigSection } from '../src/config.ts';
import { KWS_MODEL, SENSEVOICE_MODEL } from '../src/runtime/model-store.ts';
import { WakewordWorld, stripLeadingWakeWord } from '../src/world.ts';
import { buildKeywordsFile } from '../src/keyword-tokens.ts';
import { FakeHost } from './helpers/fake-host.ts';
import { fakeMic, type FakeMic } from './helpers/fake-mic.ts';
import { LOUD, SILENT, fakeRecognizer, fakeSpotter, type FakeRecognizer, type FakeSpotter } from './helpers/fake-models.ts';

const TOKENS_FIXTURE = fileURLToPath(new URL('./fixtures/kws-tokens.txt', import.meta.url));

let scratchDir: string;
beforeEach(() => { scratchDir = mkdtempSync(join(tmpdir(), 'wakeword-')); });
afterEach(() => rmSync(scratchDir, { recursive: true, force: true }));

/** Lays down files of the right names so the stores report both models as present. */
function placeModels(modelsDir: string): void {
  const kws = join(modelsDir, KWS_MODEL.id);
  mkdirSync(kws, { recursive: true });
  for (const f of KWS_MODEL.files) {
    if (f.role === 'tokens') copyFileSync(TOKENS_FIXTURE, join(kws, f.name));
    else writeFileSync(join(kws, f.name), 'x');
  }
  const sv = join(modelsDir, SENSEVOICE_MODEL.id);
  mkdirSync(sv, { recursive: true });
  for (const f of SENSEVOICE_MODEL.files) writeFileSync(join(sv, f.name), 'x');
}

interface Harness {
  world: WakewordWorld;
  host: FakeHost;
  cfg: WakewordConfigSection;
  mic: FakeMic;
  spotter: FakeSpotter;
  recognizer: FakeRecognizer;
  modelsDir: string;
}

async function harness(
  overrides: Omit<Partial<WakewordConfigSection>, 'capture'> & { capture?: Partial<WakewordConfigSection['capture']> } = {},
  reply?: (samples: number) => string,
): Promise<Harness> {
  const modelsDir = join(scratchDir, 'models');
  placeModels(modelsDir);
  const cfg: WakewordConfigSection = {
    ...structuredClone(WAKEWORD_DEFAULTS),
    ...overrides,
    capture: { ...WAKEWORD_DEFAULTS.capture, silenceMs: 200, leadMs: 1000, preRollMs: 100, ...overrides.capture },
  };
  const mic = fakeMic();
  const spotter = fakeSpotter();
  const recognizer = fakeRecognizer(reply);
  const world = new WakewordWorld({
    cfg,
    timezone: 'Asia/Shanghai',
    dataDir: join(scratchDir, 'data'),
    modelsDir,
    audifyOverride: mic.module,
    loadSpotter: () => spotter.module,
    loadRecognizer: () => recognizer.module,
  });
  const host = new FakeHost();
  await world.start(host);
  return { world, host, cfg, mic, spotter, recognizer, modelsDir };
}

/** Says a wake word, then speech, then a pause long enough to end the utterance. */
async function sayAfterWake(h: Harness, { speechFrames = 10 } = {}): Promise<void> {
  h.spotter.queue.push('你好小酷');
  h.spotter.everySamples = 320;
  h.mic.frame(LOUD);
  h.spotter.everySamples = Number.POSITIVE_INFINITY;
  h.mic.frames(LOUD, speechFrames);
  h.mic.frames(SILENT, 11);
  // the transcription is a promise the frame callback started
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
}

describe('definition', () => {
  it('dry-mounts without failures', async () => {
    const report = await dryMountWorld(WAKEWORD, { scratchDir });
    expect(report.failures).toEqual([]);
  });

  it('is off by default and declares both events', () => {
    expect(WAKEWORD.defaults().enabled).toBe(false);
    expect(WAKEWORD.describe!.events.map((e) => e.type)).toEqual(['wakeword.request', 'wakeword.called']);
  });

  it('constructs through the real world context', () => {
    const world = WAKEWORD.create(fakeWorldContext(WAKEWORD, { scratchDir }));
    expect(world.id).toBe('wakeword');
    expect(world.tools()).toEqual([]);
  });
});

describe('wake words on disk', () => {
  it('writes the keywords file the spotter reads', async () => {
    const h = await harness({ words: '你好小酷' });
    const body = readFileSync(join(scratchDir, 'data', 'wakeword-keywords.txt'), 'utf8');
    expect(body.trim()).toBe('n ǐ h ǎo x iǎo k ù @你好小酷');
    await h.world.stop();
  });

  it('reports a wake word the model cannot hear and keeps the usable ones', async () => {
    const h = await harness({ words: '你好小酷, Coo' });
    const state = h.world.wakeState();
    expect((state.words as { accepted: unknown[] }).accepted).toHaveLength(1);
    expect((state.words as { rejected: Array<{ reason: string }> }).rejected[0].reason).toContain('汉字');
    await h.world.stop();
  });
});

describe('the chain', () => {
  it('delivers one request event for a wake word followed by speech', async () => {
    const h = await harness({}, () => '你好小酷,帮我看看内存占用');
    await sayAfterWake(h);
    expect(h.host.events).toHaveLength(1);
    const e = h.host.events[0];
    expect(e.type).toBe('wakeword.request');
    expect(e.source).toBe('wakeword');
    // the wake word is stripped, the request is not
    expect(e.text).toContain('帮我看看内存占用');
    expect(e.text).not.toContain('你好小酷,帮我');
    expect(e.senderKey).toBe('wakeword:用户');
    await h.world.stop();
  });

  it('delivers at once rather than batching: the person is waiting', async () => {
    const h = await harness();
    await sayAfterWake(h);
    expect(h.host.pushOpts[0]).toEqual({ trigger: 'flush' });
    await h.world.stop();
  });

  it('keeps the wake word in the text when stripping is off', async () => {
    const h = await harness({ stripWakeWord: false }, () => '你好小酷,帮我看看');
    await sayAfterWake(h);
    expect(h.host.events[0].text).toContain('你好小酷,帮我看看');
    await h.world.stop();
  });

  it('pushes nothing until a wake word fires', async () => {
    const h = await harness();
    h.mic.frames(LOUD, 50);
    h.mic.frames(SILENT, 20);
    await new Promise((r) => setImmediate(r));
    expect(h.host.events).toEqual([]);
    expect(h.recognizer.decoded).toEqual([]);
    await h.world.stop();
  });

  it('reports a bare wake word as called, and nothing when that is off', async () => {
    const h = await harness({}, () => '你好小酷');
    await sayAfterWake(h, { speechFrames: 2 });
    expect(h.host.events.map((e) => e.type)).toEqual(['wakeword.called']);

    const quiet = await harness({ deliverBareWake: false }, () => '你好小酷');
    await sayAfterWake(quiet, { speechFrames: 2 });
    expect(quiet.host.events).toEqual([]);
    await h.world.stop();
    await quiet.world.stop();
  });

  it('goes back to waiting when nobody speaks after the wake word', async () => {
    const h = await harness();
    h.spotter.queue.push('你好小酷');
    h.spotter.everySamples = 320;
    h.mic.frame(LOUD);
    h.spotter.everySamples = Number.POSITIVE_INFINITY;
    // leadMs is 1000 ms = 50 frames of quiet
    h.mic.frames(SILENT, 60);
    await new Promise((r) => setImmediate(r));
    expect(h.recognizer.decoded).toEqual([]);
    expect((h.world.wakeState().counts as { timedOut: number }).timedOut).toBe(1);
    await h.world.stop();
  });

  it('carries the pre-roll so a request said in one breath is not cut', async () => {
    const withPreRoll = await harness({ capture: { preRollMs: 100 } });
    withPreRoll.mic.frames(LOUD, 10);
    await sayAfterWake(withPreRoll, { speechFrames: 10 });
    // preRollMs of 100 keeps 5 frames, the last of them the one the wake word fired on,
    // then 10 of speech and the 10 of quiet that end it
    expect(withPreRoll.recognizer.decoded[0]).toBe(25 * 320);
    await withPreRoll.world.stop();

    // without a pre-roll the same words lose everything up to and including the wake frame
    const without = await harness({ capture: { preRollMs: 0 } });
    without.mic.frames(LOUD, 10);
    await sayAfterWake(without, { speechFrames: 10 });
    expect(without.recognizer.decoded[0]).toBe(20 * 320);
    await without.world.stop();
  });

  it('notes a recognition failure without delivering an event', async () => {
    const h = await harness();
    h.recognizer.decodeError = '模型炸了';
    await sayAfterWake(h);
    expect(h.host.events).toEqual([]);
    const state = h.world.wakeState();
    expect((state.counts as { dropped: number }).dropped).toBe(1);
    expect((state.recent as Array<{ dropped: string }>)[0].dropped).toContain('模型炸了');
    await h.world.stop();
  });
});

describe('panel', () => {
  const invoke = (h: Harness, method: string, args: unknown[] = []) =>
    h.world.invokePanel('wake', method, args) as Promise<Record<string, unknown>>;

  it('starts and stops listening, and switches device', async () => {
    const h = await harness({ autoListen: false });
    expect(h.mic.open).toBe(false);

    const started = await invoke(h, 'start');
    expect(started.listening).toBe(true);
    expect(h.mic.open).toBe(true);

    const switched = await invoke(h, 'setDevice', ['Other']);
    expect(h.mic.openedDevice).toBe(1);
    expect(switched.message).toContain('Other Input');

    const stopped = await invoke(h, 'stop');
    expect(stopped.listening).toBe(false);
    expect(h.mic.open).toBe(false);
    await h.world.stop();
  });

  it('applies changed wake words without a restart', async () => {
    const h = await harness({ words: '你好小酷' });
    h.cfg.words = '小酷小酷';
    const r = await invoke(h, 'applyWords');
    expect(r.message).toContain('小酷小酷');
    const body = readFileSync(join(scratchDir, 'data', 'wakeword-keywords.txt'), 'utf8');
    expect(body).toContain('@小酷小酷');
    expect(body).not.toContain('@你好小酷');
    await h.world.stop();
  });

  it('refuses an unknown panel and method', async () => {
    const h = await harness();
    await expect(h.world.invokePanel('nope', 'state', [])).rejects.toThrow('未知面板');
    await expect(h.world.invokePanel('wake', 'nope', [])).rejects.toThrow('未知方法');
    await h.world.stop();
  });

  it('pushes a wake and its result to an open panel', async () => {
    const h = await harness({}, () => '你好小酷,帮我看看内存');
    const sent: Array<Record<string, unknown>> = [];
    let onClose: () => void = () => {};
    const socket = {
      open: true,
      send: (text: string) => { sent.push(JSON.parse(text)); },
      close: () => {},
      onMessage: () => {},
      onClose: (cb: () => void) => { onClose = cb; },
    };
    h.world.webUi().stream!('wake', socket);
    await sayAfterWake(h);
    const types = sent.map((f) => f.type);
    expect(types).toContain('wake');
    const result = sent.find((f) => f.type === 'result')!;
    expect(result).toMatchObject({ keyword: '你好小酷', text: '帮我看看内存', dropped: null });

    // a closed panel gets nothing more
    onClose();
    const before = sent.length;
    await sayAfterWake(h);
    expect(sent.length).toBe(before);
    await h.world.stop();
  });

  it('closes a stream for an unknown panel', async () => {
    const h = await harness();
    let reason = '';
    h.world.webUi().stream!('nope', {
      open: true, send: () => {}, onMessage: () => {}, onClose: () => {},
      close: (r?: string) => { reason = r ?? ''; },
    });
    expect(reason).toContain('未知面板流');
    await h.world.stop();
  });
});

describe('env prompt', () => {
  it('names the usable wake words, and is omitted when there are none', async () => {
    const h = await harness({ words: '你好小酷, 小酷小酷' });
    expect(h.world.envPromptVars()).toMatchObject({ 'wakeword.words': '你好小酷、小酷小酷' });
    await h.world.stop();

    const none = await harness({ words: 'Coo' });
    expect(none.world.envPromptVars()).toBeNull();
    await none.world.stop();
  });
});

describe('stripLeadingWakeWord', () => {
  const keywords = buildKeywordsFile(['你好小酷']);

  it('removes the wake word and the punctuation after it', () => {
    expect(stripLeadingWakeWord('你好小酷,帮我看看内存', keywords)).toBe('帮我看看内存');
    expect(stripLeadingWakeWord('你好小酷。帮我看看内存', keywords)).toBe('帮我看看内存');
    expect(stripLeadingWakeWord('你好小酷 帮我看看内存', keywords)).toBe('帮我看看内存');
  });

  it('leaves text that does not start with a wake word alone', () => {
    expect(stripLeadingWakeWord('帮我看看内存', keywords)).toBe('帮我看看内存');
    // a wake word in the middle is part of what was said
    expect(stripLeadingWakeWord('刚才我说了你好小酷', keywords)).toBe('刚才我说了你好小酷');
  });

  it('is empty when only the wake word was said', () => {
    expect(stripLeadingWakeWord('你好小酷', keywords)).toBe('');
    expect(stripLeadingWakeWord('你好小酷。', keywords)).toBe('');
  });
});
