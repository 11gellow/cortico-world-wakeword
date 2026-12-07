/**
 * The panel renders in a browser, so it is mounted here against a stub `WebUiPanelContext` in
 * jsdom: the `ctx.ui` primitives are the real contract's shapes reduced to plain elements, and
 * `invoke` answers with a state the test chooses.
 *
 * This checks the panel does what a panel must: one read on mount, buttons that call the right
 * methods, live frames that land in the log, and nothing left running after unmount. It cannot
 * check how it looks.
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import bundle from '../src/webui/client.ts';
import type { WakeFrame, WakeState } from '../src/webui/client.ts';
import { stubPanelContext, type StubContext } from './helpers/stub-panel.ts';

function state(over: Partial<WakeState> = {}): WakeState {
  return {
    message: null,
    listening: true,
    detail: null,
    device: '',
    current: 'Fake Microphone',
    devices: [{ name: 'Fake Microphone', isDefault: true }, { name: 'Other Input', isDefault: false }],
    level: -30,
    thresholdDb: -45,
    armed: false,
    words: { accepted: [{ text: '你好小酷', tokens: 'n ǐ h ǎo x iǎo k ù' }], rejected: [] },
    spotter: { phase: 'running', detail: null, detections: 0 },
    recognizer: { phase: 'stopped', detail: null },
    models: [
      { id: 'kws-zipformer-wenetspeech-3.3M-2024-01-01', label: 'KWS Zipformer', phase: 'ready', dir: '/m/kws', done: 5e6, total: 5e6, detail: null, missing: [] },
      { id: 'sensevoice-small-int8-2024-07-17', label: 'SenseVoiceSmall', phase: 'absent', dir: '/m/sv', done: 0, total: 2.4e8, detail: null, missing: ['model.int8.onnx'] },
    ],
    ownModelDir: '',
    counts: { wakes: 2, delivered: 1, dropped: 0, timedOut: 1 },
    recent: [],
    sampleRate: 16_000,
    ...over,
  };
}

let ctx: StubContext;
afterEach(() => ctx?.unmount());

async function mount(initial: WakeState = state()): Promise<StubContext> {
  ctx = stubPanelContext({ panelId: 'wake' });
  ctx.replies.state = initial;
  await bundle.panels.wake!.mount(ctx.context);
  // the panel's first read is a promise
  await ctx.settle();
  return ctx;
}

describe('the wake panel', () => {
  it('reads state once on mount and shows the wake words with their pinyin', async () => {
    const c = await mount();
    expect(c.calls.map((call) => call.method)).toContain('state');
    expect(c.text()).toContain('你好小酷');
    // the pinyin is shown, because a wake word the model cannot hear would otherwise be silent
    expect(c.text()).toContain('n ǐ h ǎo x iǎo k ù');
  });

  it('says so when no wake word is usable', async () => {
    const c = await mount(state({ words: { accepted: [], rejected: [{ text: 'Coo', reason: '仅支持汉字' }] } }));
    expect(c.text()).toContain('仅支持汉字');
    expect(c.text()).toContain('没有可用的唤醒词');
  });

  it('start and stop call their methods', async () => {
    const c = await mount(state({ listening: false }));
    c.replies.start = state({ listening: true, message: '开始收听' });
    await c.click('开始收听');
    expect(c.calls.map((call) => call.method)).toContain('start');
    expect(c.text()).toContain('开始收听');

    c.replies.stop = state({ listening: false, message: '已停止收听' });
    await c.click('停止');
    expect(c.calls.map((call) => call.method)).toContain('stop');
  });

  it('cannot start listening while the keyword model is missing', async () => {
    const models = state().models.map((m) => (m.id.startsWith('kws-') ? { ...m, phase: 'absent' as const } : m));
    const c = await mount(state({ listening: false, models }));
    expect(c.button('开始收听').disabled).toBe(true);
  });

  it('applying wake words writes the config and reloads the spotter', async () => {
    const c = await mount();
    c.textarea().value = '小酷小酷';
    c.replies.applyWords = state({ message: '唤醒词已更新：小酷小酷' });
    await c.click('应用唤醒词');
    expect(c.configWrites).toEqual([
      { groupId: 'world:wakeword', values: { 'worlds.wakeword.words': '小酷小酷' } },
    ]);
    expect(c.calls.map((call) => call.method)).toContain('applyWords');
    expect(c.text()).toContain('唤醒词已更新');
  });

  it('switching the microphone passes the chosen name', async () => {
    const c = await mount();
    c.replies.setDevice = state({ current: 'Other Input' });
    await c.selectOption('Other Input');
    expect(c.calls.find((call) => call.method === 'setDevice')?.args).toEqual(['Other Input']);
  });

  it('a live wake and result reach the log', async () => {
    const c = await mount();
    c.push({ type: 'wake', keyword: '你好小酷', at: Date.parse('2026-12-05T10:00:00') });
    c.push({
      type: 'result', keyword: '你好小酷', text: '帮我看看内存', at: Date.parse('2026-12-05T10:00:02'), ms: 410, dropped: null,
    });
    expect(c.text()).toContain('帮我看看内存');
    expect(c.text()).toContain('已检测到唤醒词');
  });

  it('a live level frame moves the meter without a read', async () => {
    const c = await mount();
    const before = c.calls.length;
    c.push({ type: 'level', level: -12, armed: true, listening: true });
    expect(c.text()).toContain('-12 dB');
    expect(c.text()).toContain('正在采集语音');
    expect(c.calls.length).toBe(before);
  });

  it('a result that was dropped says why', async () => {
    const c = await mount();
    c.push({
      type: 'result', keyword: '你好小酷', text: '', at: Date.now(), ms: 0, dropped: '等待语音超时',
    });
    expect(c.text()).toContain('等待语音超时');
  });

  it('ignores a frame that is not JSON', async () => {
    const c = await mount();
    expect(() => c.pushRaw('not json')).not.toThrow();
  });

  it('shows each model, its purpose and its size', async () => {
    const c = await mount();
    expect(c.text()).toContain('KWS Zipformer');
    expect(c.text()).toContain('唤醒词检测');
    expect(c.text()).toContain('SenseVoiceSmall');
    expect(c.text()).toContain('240 MB');
  });

  it('downloading a model passes its id', async () => {
    const c = await mount();
    c.replies.downloadModel = state({ message: 'SenseVoiceSmall 已下载' });
    await c.click('下载');
    expect(c.calls.find((call) => call.method === 'downloadModel')?.args)
      .toEqual(['sensevoice-small-int8-2024-07-17']);
  });

  it('pointing at an existing model directory writes the config', async () => {
    const c = await mount();
    c.pickPathResult = 'D:/coo/models/desktop-pet/sensevoice-small-int8-2024-07-17';
    await c.click('选择已有模型目录…');
    expect(c.configWrites).toEqual([{
      groupId: 'world:wakeword:tuning',
      values: { 'worlds.wakeword.asr.modelDir': 'D:/coo/models/desktop-pet/sensevoice-small-int8-2024-07-17' },
    }]);
  });

  it('says which directory is in use and offers to go back', async () => {
    const c = await mount(state({ ownModelDir: 'D:/coo/models/desktop-pet/sv' }));
    expect(c.text()).toContain('D:/coo/models/desktop-pet/sv');
    expect(c.button('使用默认模型目录').hidden).toBe(false);
  });

  it('survives a panel that cannot read state', async () => {
    ctx = stubPanelContext({ panelId: 'wake' });
    ctx.failInvoke = true;
    await bundle.panels.wake!.mount(ctx.context);
    await ctx.settle();
    expect(ctx.text()).toContain('无法读取唤醒状态');
  });

  it('stops its clocks and its stream on unmount', async () => {
    const c = await mount();
    expect(c.intervals).toBeGreaterThan(0);
    expect(c.streamOpen).toBe(true);
    c.unmount();
    expect(c.liveIntervals).toBe(0);
    expect(c.streamOpen).toBe(false);
  });
});
