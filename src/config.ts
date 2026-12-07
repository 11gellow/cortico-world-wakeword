import type { ConfigGroup } from 'cortico/core/types.ts';

export const WAKEWORD_ID = 'wakeword';

/** `worlds.wakeword` in config.json. Off by default; the operator turns it on. */
export interface WakewordConfigSection {
  enabled: boolean;
  /**
   * The wake words, one per line or separated by commas. Chinese characters only: the keyword
   * model was trained on WenetSpeech. Several are allowed so a name and a nickname both work.
   */
  words: string;
  /** Microphone name fragment; empty for the system default. */
  device: string;
  /** Start listening when the World starts; off means only the panel's button starts it. */
  autoListen: boolean;
  /** What the event calls the person speaking; recognition cannot tell who it is. */
  speaker: string;
  /**
   * Leave the wake word out of the delivered text. On by default: the bot does not need to read
   * its own name in front of every request.
   */
  stripWakeWord: boolean;
  /** Deliver a bare wake word with nothing after it as an event, so the bot can answer it. */
  deliverBareWake: boolean;
  kws: {
    /** How sure the spotter must be, 0 to 1. Higher means fewer false wakes and more missed ones. */
    threshold: number;
    /** Boost added to each keyword token; higher makes the wake word easier to reach. */
    score: number;
  };
  capture: {
    /** Level at or above which a frame counts as speech, in dBFS. */
    thresholdDb: number;
    /** Quiet this long after speech ends the request, in ms. */
    silenceMs: number;
    /** No speech for this long after the wake word goes back to waiting, in ms. */
    leadMs: number;
    /** Longest request, in ms. */
    maxUtteranceMs: number;
    /** Audio kept from before the wake word ended, in ms; covers a request said in the same breath. */
    preRollMs: number;
  };
  asr: {
    /** ISO 639-1, `yue` or `auto`; SenseVoice detects the language when `auto`. */
    language: string;
    /** CPU threads for one decode; 0 picks two. */
    threads: number;
    /**
     * A directory already holding SenseVoice's `model.int8.onnx` and `tokens.txt`, such as the copy
     * the desktop pet downloaded; empty uses this World's own managed copy.
     */
    modelDir: string;
  };
}

export const WAKEWORD_DEFAULTS: WakewordConfigSection = {
  enabled: false,
  words: '你好小酷',
  device: '',
  autoListen: true,
  speaker: '用户',
  stripWakeWord: true,
  deliverBareWake: true,
  kws: {
    threshold: 0.25,
    score: 1.0,
  },
  capture: {
    thresholdDb: -45,
    silenceMs: 800,
    leadMs: 4000,
    maxUtteranceMs: 20_000,
    preRollMs: 1500,
  },
  asr: {
    language: 'zh',
    threads: 0,
    modelDir: '',
  },
};

export const WAKEWORD_CONFIG_GROUP: ConfigGroup = {
  id: 'world:wakeword',
  owner: 'world:wakeword',
  schema: {
    type: 'object',
    title: '语音唤醒词 · 常用',
    description: '设置唤醒词、输入设备和发送给桌宠的内容。',
    properties: {
      'worlds.wakeword.words': {
        // the keywords file is written when the spotter starts, so this one waits for a restart;
        // the panel's 应用唤醒词 is the live path
        type: 'string', title: '唤醒词', 'x-hot': false,
        description: '请输入中文唤醒词，多个词可用换行或逗号分隔。',
      },
      'worlds.wakeword.device': {
        type: 'string', title: '麦克风', 'x-hot': true,
        description: '留空时使用系统默认麦克风。',
      },
      'worlds.wakeword.autoListen': {
        type: 'boolean', title: '自动收听', 'x-hot': false,
        description: '启动 World 时自动开启麦克风。',
      },
      'worlds.wakeword.speaker': {
        type: 'string', title: '用户称呼', 'x-hot': true,
        description: '桌宠收到语音消息时显示的说话人名称。',
      },
      'worlds.wakeword.stripWakeWord': {
        type: 'boolean', title: '移除开头的唤醒词', 'x-hot': true,
        description: '发送识别结果时省略开头的唤醒词。',
      },
      'worlds.wakeword.deliverBareWake': {
        type: 'boolean', title: '仅唤醒时通知桌宠', 'x-hot': true,
        description: '检测到唤醒词后，即使没有后续语音，也会通知桌宠。',
      },
    },
  },
};

export const WAKEWORD_TUNING_CONFIG_GROUP: ConfigGroup = {
  id: 'world:wakeword:tuning',
  owner: 'world:wakeword',
  schema: {
    type: 'object',
    title: '语音唤醒词 · 高级设置',
    description: '设置唤醒灵敏度、录音时长和语音识别参数。',
    properties: {
      'worlds.wakeword.kws.threshold': {
        type: 'number', title: '唤醒检测阈值', minimum: 0.01, maximum: 0.99, 'x-hot': true,
        description: '降低阈值可提高灵敏度，也会增加误唤醒的可能。',
      },
      'worlds.wakeword.kws.score': {
        type: 'number', title: '唤醒词匹配加分', minimum: 0.1, maximum: 5, 'x-hot': true,
        description: '提高每个音的匹配加分，可使唤醒词更容易触发。',
      },
      'worlds.wakeword.capture.thresholdDb': {
        type: 'integer', title: '语音电平阈值', minimum: -90, maximum: 0, 'x-suffix': 'dB', 'x-hot': true,
        description: '唤醒后，达到此电平的声音视为语音。',
      },
      'worlds.wakeword.capture.silenceMs': {
        type: 'integer', title: '结束录音前的静音时长', minimum: 200, maximum: 5000, 'x-suffix': 'ms', 'x-hot': true,
        description: '连续静音达到此时长后结束录音。若句中停顿导致录音提前结束，可延长此时间。',
      },
      'worlds.wakeword.capture.leadMs': {
        type: 'integer', title: '唤醒后等待时长', minimum: 500, maximum: 15_000, 'x-suffix': 's', 'x-scale': 1000, 'x-hot': true,
        description: '唤醒后，在此时间内未检测到语音将返回待唤醒状态。',
      },
      'worlds.wakeword.capture.maxUtteranceMs': {
        type: 'integer', title: '单次录音时长上限', minimum: 2000, maximum: 60_000, 'x-suffix': 's', 'x-scale': 1000, 'x-hot': true,
        description: '达到上限后结束本次录音。',
      },
      'worlds.wakeword.capture.preRollMs': {
        type: 'integer', title: '唤醒前音频时长', minimum: 0, maximum: 3000, 'x-suffix': 'ms', 'x-hot': true,
        description: '保留触发唤醒前的一段音频，以免遗漏紧接唤醒词的语音。',
      },
      'worlds.wakeword.asr.language': {
        type: 'string', title: '识别语言', enum: ['zh', 'en', 'ja', 'ko', 'yue', 'auto'], 'x-hot': true,
        description: '选择 auto 时，由 SenseVoice 自动检测语言。',
      },
      'worlds.wakeword.asr.threads': {
        type: 'integer', title: '识别线程数', minimum: 0, maximum: 32, 'x-hot': true,
        description: '设为 0 时使用两个线程。',
      },
      'worlds.wakeword.asr.modelDir': {
        type: 'string', title: '自定义识别模型目录', 'x-hot': true,
        description: '选择包含 model.int8.onnx 和 tokens.txt 的 SenseVoice 目录。留空时使用默认模型目录。',
        'x-path': { kind: 'directory' },
      },
    },
  },
};
