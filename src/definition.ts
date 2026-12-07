import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { WAKEWORD_DEFAULTS, WAKEWORD_ID, type WakewordConfigSection } from './config.ts';
import { WAKEWORD_TOOL_DECLS, WakewordWorld } from './world.ts';

export const WAKEWORD: WorldDefinition<WakewordConfigSection> = {
  id: WAKEWORD_ID,
  label: '语音唤醒词',
  defaults: () => structuredClone(WAKEWORD_DEFAULTS),
  // `ctx.cfg` is the shared `worlds.wakeword` object: hot fields take effect as they are read
  create: (ctx) =>
    new WakewordWorld({
      cfg: ctx.cfg,
      timezone: ctx.timezone,
      dataDir: ctx.dataDir,
      onDevice: (device) => ctx.persist({ device }),
    }),
  describe: {
    tools: describeTools(WAKEWORD_TOOL_DECLS, {}),
    events: [
      {
        type: 'wakeword.request',
        description: {
          zh: '检测到唤醒词和后续语音时，立即发送识别结果，同时投递排队中的事件。',
          en: 'A wake word followed by a request. Only what comes after the wake word is in the event; delivered at once, carrying any backlog.',
        },
        trigger: 'flush',
      },
      {
        type: 'wakeword.called',
        description: {
          zh: '仅检测到唤醒词时通知桌宠。关闭「仅唤醒时通知桌宠」后，此事件停用。',
          en: 'Only the wake word was said, with nothing after it. Not pushed when worlds.wakeword.deliverBareWake is off.',
        },
        trigger: 'flush',
      },
    ],
  },
};
