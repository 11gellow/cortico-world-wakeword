/**
 * The 「唤醒」 panel: wake words, microphone, models, and what was heard.
 *
 * The part worth tuning on screen is the **level meter**. Its vertical mark is
 * `worlds.wakeword.capture.thresholdDb`, the level that counts as speech once a wake word has
 * fired: your voice should cross it and a quiet room should not. The level is pushed over
 * `ctx.stream` at 10 Hz rather than polled, so it stops the moment the panel is left.
 *
 * Wake words are edited here rather than only in the config page, because the conversion to pinyin
 * has to be shown: a wake word the model's vocabulary does not hold would otherwise silently never
 * fire. Pressing 应用 writes the keywords file and reloads the spotter.
 *
 * What was heard goes in a `ui.log` rather than a `ui.table`: a line is appended per wake, and the
 * log keeps the scroll stuck to the bottom without redrawing the rows above.
 */
import type { WebUiPanel, WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import { clock, errText, msgLine, type WakeFrame, type WakeState } from './client.ts';
import { mountModelsSection } from './models.ts';

const DESC =
  '收听期间，麦克风持续检测唤醒词。检测到唤醒词后，系统将后续语音转为文字。';

/** The meter shows down to this level; below it is all floor noise. */
const FLOOR_DB = -60;

function pct(db: number): number {
  return Math.max(0, Math.min(100, ((db - FLOOR_DB) / -FLOOR_DB) * 100));
}

export const wakePanel: WebUiPanel = {
  mount(ctx: WebUiPanelContext) {
    const { ui, root } = ctx;
    const card = ui.sheet({ title: '唤醒', en: 'wake', desc: DESC });
    const s = card.body;
    root.appendChild(card.el);

    const msg = msgLine(ctx, 'grow');
    const btnListen = ui.button('开始收听', { size: 'sm', variant: 'primary' });
    const btnStop = ui.button('停止', { size: 'sm', variant: 'danger' });
    const bar = ui.rowbar();
    bar.append(btnListen, btnStop, msg.el);
    s.append(bar);

    // ---- wake words ----
    const wordsInput = ui.textarea({
      rows: 2,
      placeholder: '你好小酷\n小酷小酷',
    });
    const btnApply = ui.button('应用唤醒词', { size: 'sm', variant: 'primary' });
    // a plain rowbar, not `ui.actions()`: that one is a card footer and would draw a rule
    // across the middle of this group
    const wordsBar = ui.rowbar();
    const wordsMsg = msgLine(ctx, 'grow');
    wordsBar.append(btnApply, wordsMsg.el);
    const wordsChips = ui.h('div', 'ww-chips');
    s.append(
      ui.section('唤醒词', '多个唤醒词可用换行或逗号分隔。'),
      wordsInput,
      wordsChips,
      wordsBar,
    );

    // ---- microphone and level ----
    const devSel = ui.select();
    const devForm = ui.h('div', 'ww-form');
    // the section head already says 麦克风; the label only has to name the control
    devForm.append(ui.field('输入设备', devSel));
    const meter = ui.h('div', 'ww-meter');
    const fill = ui.h('div', 'ww-meterfill');
    const mark = ui.h('div', 'ww-metermark');
    const readout = ui.h('span', 'ww-readout', '—');
    meter.append(fill, mark);
    const meterRow = ui.h('div', 'ww-meterrow');
    meterRow.append(meter, readout);
    const actual = ui.h('div', 'pagedesc');
    s.append(
      ui.section('麦克风'),
      devForm,
      meterRow,
      actual,
    );

    // ---- what was heard ----
    const stats = ui.statgrid();
    const logView = ui.log({ max: 200, empty: '暂无唤醒记录。' });
    const btnClear = ui.button('清空', { size: 'sm' });
    const logBar = ui.actions();
    logBar.append(ui.h('span', 'grow'), btnClear);
    s.append(
      ui.section('唤醒记录'),
      stats,
      logView.el,
      logBar,
    );

    // -----------------------------------------------------------------------

    let cur: WakeState | null = null;
    /** The newest entry already in the log, so a refresh does not repeat lines. */
    let seenAt = 0;
    /** The device list as last rendered; rebuilt only on change so the open dropdown survives. */
    let deviceKey = '';
    /** True while the person is typing, so a refresh does not overwrite the box under them. */
    let editingWords = false;

    function renderWords(st: WakeState): void {
      if (!editingWords) wordsInput.value = st.words.accepted.map((w) => w.text).join('\n');
      wordsChips.replaceChildren();
      for (const w of st.words.accepted) {
        // the name and its pinyin need a visible gap: two spaces in a text node collapse to one
        const chip = ui.chip('', 'accent');
        chip.append(ui.h('b', null, w.text), ` · ${w.tokens}`);
        chip.title = `匹配读音：${w.tokens}`;
        wordsChips.appendChild(chip);
      }
      for (const w of st.words.rejected) {
        const chip = ui.chip('', 'warn');
        chip.append(ui.h('b', null, w.text), ` · ${w.reason}`);
        chip.title = w.reason;
        wordsChips.appendChild(chip);
      }
      if (st.words.accepted.length === 0) {
        wordsChips.appendChild(ui.placeholder('没有可用的唤醒词。请输入中文唤醒词，然后选择「应用唤醒词」。'));
      }
    }

    function render(st: WakeState | null): void {
      if (ctx.signal.aborted) return;
      cur = st;
      if (!st) {
        msg.say('无法读取唤醒状态', true);
        return;
      }

      // the device list is rebuilt only when it changed: doing it every tick would close the dropdown
      const key = st.devices.map((d) => d.name).join('\0');
      if (key !== deviceKey) {
        deviceKey = key;
        devSel.replaceChildren();
        const auto = ui.h('option', null, '系统默认');
        auto.value = '';
        devSel.appendChild(auto);
        for (const d of st.devices) {
          const op = ui.h('option', null, `${d.name}${d.isDefault ? '(默认)' : ''}`);
          op.value = d.name;
          devSel.appendChild(op);
        }
      }
      devSel.value = st.devices.some((d) => d.name === st.device) ? st.device : '';
      actual.textContent = st.current ? `当前设备：${st.current}` : '';
      const noDevice = st.devices.length === 0;
      if (noDevice) msg.say('未检测到可用的麦克风', true);

      mark.style.left = `${pct(st.thresholdDb)}%`;
      setLevel(st.level, st.armed, st.listening);

      renderWords(st);

      // only the keyword model is needed to listen; SenseVoice can come later, wakes still show
      const kwsReady = st.models.find((m) => m.id.startsWith('kws-'))?.phase === 'ready';
      const ready = st.words.accepted.length > 0 && kwsReady;
      btnListen.disabled = st.listening || noDevice || !ready;
      btnStop.disabled = !st.listening;
      devSel.disabled = noDevice;

      stats.replaceChildren(
        ui.stat({ k: '已唤醒', v: st.counts.wakes }),
        ui.stat({ k: '已发送', v: st.counts.delivered, accent: true }),
        ui.stat({ k: '等待语音超时', v: st.counts.timedOut }),
        ui.stat({ k: '识别失败', v: st.counts.dropped }),
      );

      // on first mount the log is filled from the recent list; the live channel only carries what follows
      for (const r of [...st.recent].reverse()) {
        if (r.at <= seenAt) continue;
        seenAt = r.at;
        appendResult(r);
      }
      if (st.message) msg.say(st.message, /失败|无法|未下载|没有可用/.test(st.message));
      else if (st.detail) msg.say(st.detail, true);
    }

    function appendResult(r: WakeState['recent'][number]): void {
      const head = `${clock(r.at)}  「${r.keyword}」`;
      if (r.dropped) logView.append(`${head}  — ${r.dropped}`, 'warn');
      else logView.append(`${head}  ${r.text}  (${r.ms}ms)`);
    }

    function setLevel(db: number, armed: boolean, listening: boolean): void {
      fill.style.width = `${pct(db)}%`;
      fill.classList.toggle('on', armed);
      readout.textContent = listening
        ? `${Math.round(db)} dB${armed ? ' · 正在采集语音' : ' · 待唤醒'}`
        : '未收听';
    }

    const refresh = (): Promise<void> =>
      ctx.invoke<WakeState>('state').then(render, () => render(null));

    async function act(fn: () => Promise<WakeState>, working: string): Promise<void> {
      if (working) msg.say(working);
      const lock = ui.disable(btnListen, btnStop, btnApply);
      let next: WakeState | null = null;
      try {
        next = await fn();
      } catch (err) {
        if (!ctx.signal.aborted) msg.say(`操作失败：${errText(err)}`, true);
      } finally {
        lock.dispose();
      }
      if (next) render(next);
    }

    btnListen.addEventListener('click', () => {
      void act(() => ctx.invoke<WakeState>('start'), '正在打开麦克风…');
    }, { signal: ctx.signal });
    btnStop.addEventListener('click', () => {
      void act(() => ctx.invoke<WakeState>('stop'), '正在停止收听…');
    }, { signal: ctx.signal });
    btnClear.addEventListener('click', () => {
      logView.clear();
      seenAt = Date.now();
      void act(() => ctx.invoke<WakeState>('clearRecent'), '');
    }, { signal: ctx.signal });
    devSel.addEventListener('change', () => {
      void act(() => ctx.invoke<WakeState>('setDevice', [devSel.value]), '正在切换麦克风…');
    }, { signal: ctx.signal });

    // the box is the person's until they apply or leave it, so a refresh does not fight the typing
    wordsInput.addEventListener('focus', () => { editingWords = true; }, { signal: ctx.signal });
    wordsInput.addEventListener('blur', () => { editingWords = false; }, { signal: ctx.signal });

    btnApply.addEventListener('click', () => {
      void (async () => {
        const words = wordsInput.value;
        wordsMsg.say('正在应用唤醒词…');
        const lock = ui.disable(btnApply, wordsInput);
        try {
          // the config write goes first: `applyWords` re-reads the section
          await ctx.setConfig('world:wakeword', { 'worlds.wakeword.words': words });
          const next = await ctx.invoke<WakeState>('applyWords');
          editingWords = false;
          render(next);
          wordsMsg.say(next.message ?? '已应用', /没有可用|不支持/.test(next.message ?? ''));
        } catch (err) {
          if (!ctx.signal.aborted) wordsMsg.say(`应用失败：${errText(err)}`, true);
        } finally {
          lock.dispose();
        }
      })();
    }, { signal: ctx.signal });

    // ---- live channel: level, wakes and results ----
    ctx.stream({
      message: (raw) => {
        let frame: WakeFrame;
        try {
          frame = JSON.parse(raw) as WakeFrame;
        } catch {
          return;
        }
        if (frame.type === 'level') {
          // the level is the only thing on the fast clock; a change of listening state pulls a read
          setLevel(frame.level, frame.armed, frame.listening);
          if (cur && cur.listening !== frame.listening) void refresh();
          return;
        }
        if (frame.type === 'wake') {
          logView.append(`${clock(frame.at)}  「${frame.keyword}」  已检测到唤醒词`, 'dim');
          return;
        }
        seenAt = Math.max(seenAt, frame.at);
        appendResult(frame);
      },
    });

    void refresh();
    // counts and model state are not on the live channel, so one slow read keeps them fresh
    ctx.interval(() => { if (!editingWords) void refresh(); }, 5000);

    mountModelsSection(ctx, () => cur, () => void refresh());
  },
};
