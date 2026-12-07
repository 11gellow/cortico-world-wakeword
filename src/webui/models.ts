/**
 * The models card: the keyword model that is always listening, and SenseVoice for what follows a
 * wake word. Each row says whether it is there, how much has arrived while it downloads, and why it
 * failed when it did; the download button fetches whatever is missing.
 *
 * A download is a single `invoke` that returns only when it is done, so progress comes from polling
 * `state` while it runs. The poll stops as soon as nothing is downloading, and with the panel.
 *
 * SenseVoice is the same export the desktop pet downloads. If the pet already has it, pointing
 * 「识别模型目录(自备)」 at the pet's copy skips 230 MB; the card says so and offers a folder picker.
 */
import type { WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import { errText, mb, msgLine, type WakeModelState, type WakeState } from './client.ts';

const DESC =
  '唤醒检测和语音识别均在本机运行。若桌宠已下载 SenseVoice，可选择已有模型目录。';

const PURPOSE: Record<string, string> = {
  kws: '唤醒词检测',
  sensevoice: '语音转写',
};

function purpose(id: string): string {
  return id.startsWith('kws-') ? PURPOSE.kws : PURPOSE.sensevoice;
}

function stateText(m: WakeModelState): string {
  switch (m.phase) {
    case 'ready':
      return `已就绪 · ${mb(m.done)}`;
    case 'downloading':
      return `下载中 ${m.detail ?? ''} · ${mb(m.done)} / ${mb(m.total)} (${Math.round((m.done / m.total) * 100)}%)`;
    case 'error':
      return m.detail ?? '下载失败';
    default:
      return `未下载 · 约 ${mb(m.total)}`;
  }
}

export function mountModelsSection(
  ctx: WebUiPanelContext,
  current: () => WakeState | null,
  onChanged: () => void,
): void {
  const { ui } = ctx;
  const card = ui.sheet({ title: '模型', en: 'models', desc: DESC });
  ctx.root.appendChild(card.el);

  const msg = msgLine(ctx, 'grow');
  const rows = ui.h('div');
  const ownLine = ui.h('div', 'pagedesc');
  const btnOwn = ui.button('选择已有模型目录…', { size: 'sm' });
  const btnOwnClear = ui.button('使用默认模型目录', { size: 'sm' });
  const ownBar = ui.actions();
  ownBar.append(msg.el, btnOwnClear, btnOwn);
  card.body.append(rows, ownLine, ownBar);

  let polling = false;
  /** Rows are rebuilt with their buttons, so a download in flight keeps its button disabled. */
  const inFlight = new Set<string>();

  function render(st: WakeState | null): void {
    if (!st || ctx.signal.aborted) return;
    rows.replaceChildren();
    const usingOwn = st.ownModelDir.trim().length > 0;
    for (const m of st.models) {
      const isSenseVoice = !m.id.startsWith('kws-');
      const row = ui.h('div', 'mountrow');
      const dot = ui.h('span', `navdot${m.phase === 'ready' ? ' on' : m.phase === 'downloading' ? ' warn' : m.phase === 'error' ? ' bad' : ''}`);
      const name = ui.h('span', 'mname ww-name', m.label);
      const state = ui.h('span', `mstate${m.phase === 'error' ? ' ww-bad' : ''}`, stateText(m));
      const detail = ui.h('span', 'mdetail', isSenseVoice && usingOwn ? `已指定本地模型目录 · ${purpose(m.id)}` : purpose(m.id));
      detail.title = `${m.label}\n${m.dir}`;
      const acts = ui.h('span', 'macts');
      if (m.phase !== 'ready') {
        const btn = ui.button(m.phase === 'error' ? '重试' : '下载', {
          size: 'sm',
          variant: isSenseVoice && usingOwn ? 'plain' : 'primary',
          onClick: () => void download(m.id, m.label),
        });
        btn.disabled = m.phase === 'downloading' || inFlight.has(m.id);
        acts.appendChild(btn);
      }
      row.append(dot, name, state, detail, acts);
      rows.appendChild(row);
    }
    ownLine.textContent = usingOwn ? `当前模型目录：${st.ownModelDir}` : '';
    btnOwnClear.hidden = !usingOwn;
  }

  async function download(id: string, label: string): Promise<void> {
    inFlight.add(id);
    msg.say(`${label} 正在下载…`);
    void poll();
    try {
      const next = await ctx.invoke<WakeState>('downloadModel', [id]);
      if (ctx.signal.aborted) return;
      render(next);
      msg.say(next.message ?? `${label} 已下载`, /失败/.test(next.message ?? ''));
    } catch (err) {
      if (!ctx.signal.aborted) msg.say(`下载失败：${errText(err)}`, true);
    } finally {
      inFlight.delete(id);
      onChanged();
    }
  }

  /** Progress while a download runs; the download's own `invoke` answers only at the end. */
  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      while (!ctx.signal.aborted) {
        let st: WakeState;
        try {
          st = await ctx.invoke<WakeState>('state');
        } catch {
          break;
        }
        render(st);
        if (!st.models.some((m) => m.phase === 'downloading') && inFlight.size === 0) break;
        await new Promise<void>((done) => { ctx.timeout(done, 800); });
      }
    } finally {
      polling = false;
    }
  }

  btnOwn.addEventListener('click', () => {
    void (async () => {
      const lock = ui.disable(btnOwn, btnOwnClear);
      try {
        const dir = await ctx.pickPath({
          kind: 'directory',
          title: '选择包含 model.int8.onnx 和 tokens.txt 的模型目录',
          ...(current()?.ownModelDir ? { currentPath: current()!.ownModelDir } : {}),
        });
        if (!dir || ctx.signal.aborted) return;
        await ctx.setConfig('world:wakeword:tuning', { 'worlds.wakeword.asr.modelDir': dir });
        msg.say(`已选择模型目录：${dir}`);
        onChanged();
        const next = await ctx.invoke<WakeState>('state');
        render(next);
      } catch (err) {
        if (!ctx.signal.aborted) msg.say(`设置模型目录失败：${errText(err)}`, true);
      } finally {
        lock.dispose();
      }
    })();
  }, { signal: ctx.signal });

  btnOwnClear.addEventListener('click', () => {
    void (async () => {
      try {
        await ctx.setConfig('world:wakeword:tuning', { 'worlds.wakeword.asr.modelDir': '' });
        msg.say('已恢复默认模型目录');
        const next = await ctx.invoke<WakeState>('state');
        render(next);
        onChanged();
      } catch (err) {
        if (!ctx.signal.aborted) msg.say(`恢复默认模型目录失败：${errText(err)}`, true);
      }
    })();
  }, { signal: ctx.signal });

  void ctx.invoke<WakeState>('state').then(render, () => {});
  // the main card refreshes every 5 s; the models card follows it without its own clock
  ctx.interval(() => { if (!polling) render(current()); }, 5000);
}
