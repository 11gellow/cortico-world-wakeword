/**
 * A stub `WebUiPanelContext` for mounting a panel in jsdom.
 *
 * The `ctx.ui` primitives are reimplemented here as the plainest elements that satisfy the
 * contract's shapes. That is deliberate: the real ones live in the WebUI host, which is not
 * published with the framework source, and a panel must work through the contract alone. What the
 * stub gives up is appearance; what it keeps is structure and text, which is what a test can check.
 *
 * The seams a test drives: `replies` is what each `invoke` method answers, `calls` records them,
 * `configWrites` records `setConfig`, and `push` hands a frame to the live channel. `unmount`
 * disposes what the panel registered, so leaked clocks and streams are visible.
 */
import type {
  Disposable, WebUi, WebUiCell, WebUiCheckbox, WebUiLog, WebUiPanelContext, WebUiProgress,
  WebUiSegmented, WebUiSheet, WebUiStat, WebUiStreamHandlers, WebUiStreamHandle, WebUiTable,
} from 'cortico/web/shared/client-panel.ts';
import type { WakeFrame } from '../../src/webui/client.ts';

export interface StubContext {
  context: WebUiPanelContext;
  root: HTMLElement;
  /** What each method answers; a method with no entry answers `{}`. */
  replies: Record<string, unknown>;
  /** Make every `invoke` reject, for the "cannot read state" path. */
  failInvoke: boolean;
  calls: Array<{ method: string; args: unknown[] }>;
  configWrites: Array<{ groupId: string; values: Record<string, unknown> }>;
  /** What `pickPath` answers. */
  pickPathResult: string | null;
  /** All the text in the panel. */
  text(): string;
  /** The button whose label contains this text. */
  button(label: string): HTMLButtonElement;
  /** Clicks that button and lets its promises settle. */
  click(label: string): Promise<void>;
  /** The first textarea. */
  textarea(): HTMLTextAreaElement;
  /** Picks the option with this label in the first select and fires `change`. */
  selectOption(label: string): Promise<void>;
  /** Hands a frame to the live channel. */
  push(frame: WakeFrame): void;
  pushRaw(text: string): void;
  /** Intervals registered, and how many are still live. */
  intervals: number;
  liveIntervals: number;
  streamOpen: boolean;
  /** Lets pending promises run. */
  settle(): Promise<void>;
  unmount(): void;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, cls?: string | null, text?: string | null,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = String(text);
  return el;
}

function field(opts: { value?: string; cls?: string; disabled?: boolean; onInput?: (v: string) => void; onChange?: (v: string) => void } | undefined, el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): void {
  el.className = `field${opts?.cls ? ` ${opts.cls}` : ''}`;
  if (opts?.value != null) el.value = opts.value;
  if (opts?.disabled) el.disabled = true;
  if (opts?.onInput) el.addEventListener('input', () => opts.onInput!(el.value));
  if (opts?.onChange) el.addEventListener('change', () => opts.onChange!(el.value));
}

export function stubPanelContext(opts: { panelId: string }): StubContext {
  const root = h('div', 'panelroot');
  document.body.replaceChildren(root);

  const controller = new AbortController();
  const disposables: Disposable[] = [];
  const timers: Array<ReturnType<typeof setInterval>> = [];
  let liveIntervals = 0;
  let streamHandlers: WebUiStreamHandlers | null = null;

  const stub: StubContext = {
    context: null as unknown as WebUiPanelContext,
    root,
    replies: {},
    failInvoke: false,
    calls: [],
    configWrites: [],
    pickPathResult: null,
    intervals: 0,
    get liveIntervals() { return liveIntervals; },
    get streamOpen() { return streamHandlers !== null; },
    text: () => root.textContent ?? '',
    button(label) {
      const found = [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(label));
      if (!found) throw new Error(`没有写着「${label}」的按钮;现有: ${[...root.querySelectorAll('button')].map((b) => b.textContent).join(' | ')}`);
      return found;
    },
    async click(label) {
      stub.button(label).click();
      await stub.settle();
    },
    textarea() {
      const found = root.querySelector('textarea');
      if (!found) throw new Error('面板里没有 textarea');
      return found;
    },
    async selectOption(label) {
      const select = root.querySelector('select');
      if (!select) throw new Error('面板里没有 select');
      const option = [...select.options].find((o) => (o.textContent ?? '').includes(label));
      if (!option) throw new Error(`下拉里没有「${label}」`);
      select.value = option.value;
      select.dispatchEvent(new window.Event('change'));
      await stub.settle();
    },
    push: (frame) => stub.pushRaw(JSON.stringify(frame)),
    pushRaw: (text) => streamHandlers?.message(text),
    async settle() {
      for (let i = 0; i < 6; i++) await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      for (let i = 0; i < 6; i++) await Promise.resolve();
    },
    unmount() {
      controller.abort();
      for (const d of [...disposables].reverse()) d.dispose();
      for (const t of timers) clearInterval(t);
      liveIntervals = 0;
      streamHandlers = null;
      root.replaceChildren();
    },
  };

  const own = <T extends Disposable>(d: T): T => {
    disposables.push(d);
    return d;
  };

  const ui: WebUi = {
    h,
    esc: (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)),
    sheet(o): WebUiSheet {
      const el = h('section', 'sheet');
      const head = h('h3', null, o.title);
      if (o.en) head.appendChild(h('span', 'en', o.en));
      const desc = o.desc ? h('div', 'sh-desc', o.desc) : null;
      const note = h('span', 'sh-note');
      const body = h('div', 'sh-body');
      el.append(head, note);
      if (desc) el.appendChild(desc);
      el.appendChild(body);
      return { el, body, note, desc };
    },
    foldSheet(_id, o) {
      return ui.sheet(o);
    },
    rowbar: () => h('div', 'rowbar'),
    section: (title, description) => {
      const el = h('div', 'section');
      el.append(h('h4', null, title));
      if (description) el.appendChild(h('div', 'pagedesc', description));
      return el;
    },
    actions: () => h('div', 'actions'),
    button(label, o) {
      const btn = h('button', `btn${o?.variant && o.variant !== 'plain' ? ` ${o.variant}` : ''}${o?.size === 'sm' ? ' sm' : ''}`, label);
      if (o?.onClick) btn.addEventListener('click', (ev) => o.onClick!(ev as MouseEvent));
      return btn;
    },
    copyButton(_text, o) {
      return ui.button(o?.label ?? '复制');
    },
    pill: (text, tone) => h('span', `pill${tone ? ` ${tone}` : ''}`, text),
    chip: (text, tone) => h('span', `chip${tone && tone !== 'plain' ? ` ${tone}` : ''}`, text),
    msgline: (text, bad) => h('div', `msgline${bad ? ' bad' : ''}`, text ?? ''),
    placeholder: (text) => h('div', 'placeholder', text),
    input(o) {
      const el = h('input', 'field');
      el.type = o?.type ?? 'text';
      field(o, el);
      if (o?.placeholder) el.placeholder = o.placeholder;
      return el;
    },
    select(o) {
      const el = h('select', 'field');
      field(o, el);
      for (const item of o?.options ?? []) {
        const value = typeof item === 'string' ? item : item.value;
        const option = h('option', null, typeof item === 'string' ? item : item.label ?? item.value);
        option.value = value;
        el.appendChild(option);
      }
      return el;
    },
    textarea(o) {
      const el = h('textarea', 'field');
      field(o, el);
      if (o?.rows) el.rows = o.rows;
      if (o?.placeholder) el.placeholder = o.placeholder;
      return el;
    },
    promptInput(o) {
      const el = h('div', 'promptinput');
      return {
        el,
        focus: () => {},
        setDisabled: () => {},
        setPlaceholder: () => {},
        restore: () => {},
        ...(o ? {} : {}),
      };
    },
    checkbox(label, o): WebUiCheckbox {
      const el = h('label', 'check');
      const input = h('input');
      input.type = 'checkbox';
      input.checked = o?.checked ?? false;
      if (o?.disabled) input.disabled = true;
      if (o?.onChange) input.addEventListener('change', () => o.onChange!(input.checked));
      el.append(input, document.createTextNode(label));
      return {
        el,
        input,
        get checked() { return input.checked; },
        setChecked: (checked) => { input.checked = checked; },
      };
    },
    field(label, control) {
      const el = h('label', 'fieldrow');
      el.append(h('span', 'fieldlabel', label), control);
      return el;
    },
    segmented(items, o): WebUiSegmented {
      const el = h('div', 'segwrap');
      let value = o?.value ?? (typeof items[0] === 'string' ? items[0] : items[0]?.value) ?? '';
      for (const item of items) {
        const v = typeof item === 'string' ? item : item.value;
        const btn = h('button', 'seg', typeof item === 'string' ? item : item.label ?? item.value);
        btn.addEventListener('click', () => { value = v; o?.onSelect?.(v); });
        el.appendChild(btn);
      }
      return { el, get value() { return value; }, setValue: (v) => { value = v; } };
    },
    table(o): WebUiTable {
      const el = h('div', 'tablewrap');
      const table = h('table');
      const body = h('tbody');
      if (o?.head) {
        const tr = h('tr');
        for (const cell of o.head) tr.appendChild(h('th', null, cell));
        table.appendChild(h('thead')).appendChild(tr);
      }
      table.appendChild(body);
      el.appendChild(table);
      const render = (cell: WebUiCell): HTMLTableCellElement => {
        const td = h('td');
        if (cell && typeof cell === 'object' && 'nodeType' in cell) td.appendChild(cell);
        else if (cell && typeof cell === 'object') {
          if (cell.cls) td.className = cell.cls;
          if (cell.el) td.appendChild(cell.el);
          else td.textContent = String(cell.text ?? '');
        } else td.textContent = cell == null ? '' : String(cell);
        return td;
      };
      return {
        el,
        body,
        addRow(cells) {
          const tr = h('tr');
          for (const cell of cells) tr.appendChild(render(cell));
          body.appendChild(tr);
          return tr;
        },
        clear(empty) {
          body.replaceChildren();
          if (empty) body.appendChild(h('tr')).appendChild(h('td', 'placeholder', empty));
        },
      };
    },
    kv(rows) {
      const table = h('table', 'kv');
      for (const row of rows) {
        const tr = h('tr');
        tr.appendChild(h('td', 'k', row.k));
        const v = h('td', 'v');
        if (row.v && typeof row.v === 'object') v.appendChild(row.v);
        else v.textContent = row.v == null ? '' : String(row.v);
        tr.append(v);
        table.appendChild(tr);
      }
      return table;
    },
    log(o): WebUiLog {
      const el = h('div', 'logview');
      let count = 0;
      const empty = o?.empty ? h('div', 'placeholder', o.empty) : null;
      if (empty) el.appendChild(empty);
      return {
        el,
        append(line, tone) {
          empty?.remove();
          const row = h('div', `logline${tone && tone !== 'plain' ? ` ${tone}` : ''}`, line);
          el.appendChild(row);
          count++;
          while (count > (o?.max ?? 400)) { el.firstElementChild?.remove(); count--; }
          return row;
        },
        clear() {
          el.replaceChildren();
          count = 0;
          if (empty) el.appendChild(empty);
        },
        get count() { return count; },
        get stuck() { return true; },
        scrollToEnd: () => {},
      };
    },
    stat(item: WebUiStat) {
      const el = h('div', `stat${item.accent ? ' accent' : ''}`);
      el.append(h('span', 'k', item.k));
      const v = h('span', 'v');
      if (item.v && typeof item.v === 'object') v.appendChild(item.v);
      else v.textContent = String(item.v);
      if (item.unit) v.appendChild(h('span', 'small', item.unit));
      el.appendChild(v);
      return el;
    },
    statgrid(items) {
      const el = h('div', 'statgrid');
      for (const item of items ?? []) el.appendChild(ui.stat(item));
      return el;
    },
    progress(o): WebUiProgress {
      const el = h('div', 'progress');
      let value = o?.value ?? 0;
      let max = o?.max ?? 1;
      const label = h('span', 'plabel', o?.label ?? '');
      el.appendChild(label);
      return {
        el,
        get value() { return value; },
        get max() { return max; },
        setValue(v, m) { value = v; if (m != null) max = m; },
        setLabel(text) { label.textContent = text; },
      };
    },
    toast(text, tone) {
      const el = h('div', `toast${tone === 'bad' ? ' bad' : ''}`, text);
      root.appendChild(el);
      return own({ dispose: () => el.remove() });
    },
    confirm: async () => true,
    drawer(title, body) {
      const el = h('div', 'drawer');
      el.append(h('h3', null, title));
      if (typeof body === 'string') el.appendChild(h('pre', 'mono', body));
      else el.appendChild(body);
      root.appendChild(el);
      return own({ dispose: () => el.remove() });
    },
    lightbox: () => own({ dispose: () => {} }),
    busy: () => own({ dispose: () => {} }),
    disable(...els) {
      const was = els.filter(Boolean).map((el) => [el!, el!.disabled] as const);
      for (const [el] of was) el.disabled = true;
      return { dispose: () => { for (const [el, prev] of was) el.disabled = prev; } };
    },
    fmt: {
      count: (n) => String(n ?? 0),
      bytes: (n) => `${n ?? 0}`,
      percent: (r) => `${Math.round((r ?? 0) * 100)}%`,
      clock: (ts) => String(ts),
      money: (n) => String(n ?? 0),
      duration: (ms) => `${ms ?? 0}ms`,
    },
  };

  stub.context = {
    pageId: 'world:wakeword',
    panelId: opts.panelId,
    language: 'zh',
    root,
    signal: controller.signal,
    async invoke<T>(method: string, args: unknown[] = []): Promise<T> {
      stub.calls.push({ method, args });
      if (stub.failInvoke) throw new Error('读不到');
      return (stub.replies[method] ?? {}) as T;
    },
    invokeBinary: async () => new Blob(),
    pickPath: async () => stub.pickPathResult,
    async setConfig(groupId, values) {
      stub.configWrites.push({ groupId, values: values as Record<string, unknown> });
      return 'ok';
    },
    stream(handlers: WebUiStreamHandlers): WebUiStreamHandle {
      streamHandlers = handlers;
      handlers.open?.();
      const handle: WebUiStreamHandle = {
        send: () => {},
        get open() { return streamHandlers === handlers; },
        dispose: () => { if (streamHandlers === handlers) streamHandlers = null; },
      };
      return own(handle);
    },
    interval(fn, ms) {
      stub.intervals++;
      liveIntervals++;
      const timer = setInterval(fn, ms);
      timers.push(timer);
      return own({
        dispose: () => { clearInterval(timer); liveIntervals = Math.max(0, liveIntervals - 1); },
      });
    },
    timeout(fn, ms) {
      const timer = setTimeout(fn, ms);
      return own({ dispose: () => clearTimeout(timer) });
    },
    frame: () => own({ dispose: () => {} }),
    own,
    memo: {
      get: <T>(_key: string, fallback: T) => fallback,
      set: () => {},
    },
    guardLeave: () => own({ dispose: () => {} }),
    scope: {},
    mountSlot: async () => ({ dispose: () => {} }),
    ui,
    refresh: async () => {},
  };

  return stub;
}
