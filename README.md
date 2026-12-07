# 语音唤醒词 · Wake Word

[中文](#中文) · [English](#english)

叫桌宠的名字就能说话,不用按键。

Say the bot's name instead of pressing a key.

## 中文

Coopanion 的桌宠自带三种收音方式:按住说话键、用说话键切换、一直收音。前两种每次都要按键;一直收音时,跟别人说的话也会被识别、送进模型。这个 World 在两者之间:本机用一个很小的模型(3.3M 参数)持续听**唤醒词**,没听见时什么都不送,不产生模型调用;听见了才录下接着说的那句话,在本机识别,再把唤醒词**之后**的内容作为一条事件送给 Coo。

例如说「你好小酷,帮我看看电脑的内存占用」,Coo 收到的是:

```
[唤醒] 用户叫了你「你好小酷」,接着说:帮我看看电脑的内存占用
```

### 它怎么工作

```
麦克风 ─→ 关键词检测(一直在跑,很省) ─→ 听见唤醒词
                                          │
                                          ▼
                           录音,直到你停下来(或等不到开口就放弃)
                                          │
                                          ▼
                        SenseVoice 在本机识别 ─→ 去掉开头的唤醒词 ─→ 一条事件
```

- **唤醒词和后面的话可以一口气说完。**触发时会往前多带一段音频(「唤醒前音频时长」,默认 1.5 秒),所以「你好小酷帮我……」不会丢开头的字。
- **只喊名字也行。**后面没说话时,Coo 收到「叫了你一声」,可以应一声。不想要就关掉「仅唤醒时通知桌宠」。
- **说完或等不到开口就回去待唤醒。**喊完名字 4 秒内没开口就放弃;说完之后安静 0.8 秒算说完。

桌宠的麦克风、分句和识别都在桌宠页和 desktop-pet World 内部,没有开放给别的 World,所以这个扩展自己开麦克风、自己跑模型,不经过桌宠的语音链路。

### 安装

1. 在 Coopanion 的「扩展」页搜 `cortico-world-wakeword` 安装,重启后在 World 总览里启用。

   还没发布到 npm 时,用「选本机目录」装这个文件夹(以 link 方式装入,改了源码重启就生效)。命令行:

   ```bash
   cd extensions
   corepack pnpm add <这个目录的路径>
   corepack pnpm approve-builds audify
   ```

   `audify`(麦克风采集)带原生模块,扩展页安装会自动批准它的构建;命令行装要手动批准。

2. 打开 World 的「唤醒」面板,在「模型」卡上下载两个模型:

   | 模型 | 大小 | 用途 |
   |---|---|---|
   | KWS Zipformer (WenetSpeech 3.3M) | 约 5 MB | 一直在听的关键词检测 |
   | SenseVoiceSmall (FunASR) | 约 230 MB | 语音转写 |

   **桌宠已经下过 FunASR 识别模型的话,不用再下一遍:**点「选择已有模型目录…」,选桌宠那份目录(通常是 `<模型根>/desktop-pet/sensevoice-small-int8-2024-07-17/`),两边是同一份文件。

3. 在「唤醒词」里填你要喊的名字,点「应用唤醒词」。面板会显示它转成的拼音,模型不认的音会标出来。

4. 点「开始收听」(或者开着「自动收听」,下次启动自动听)。对着麦克风喊一声,「唤醒记录」里会出现一行。

4. **把桌宠自己的「一直收音」关掉。**两边各开各的麦克风,都开着的话同一句话会送两次。按键说话可以留着,和唤醒词并不冲突。

ModelScope 下不动时,KWS 模型也可以手动装:从 [sherpa-onnx 的 kws-models 发布页](https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models)下载 `sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01.tar.bz2`,解压后把 `encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx`、`decoder-…int8.onnx`、`joiner-…int8.onnx`、`tokens.txt` 四个文件放进 `<模型根>/wakeword/kws-zipformer-wenetspeech-3.3M-2024-01-01/`。

### 面板

World 只有一页「唤醒」,从上到下四块:

- **唤醒词**:填名字、点应用。下面的小标签是每个唤醒词转成的拼音,模型不认的音标成警示色。
- **麦克风**:选设备,看电平条。竖线是唤醒之后的「语音电平阈值」——说话时电平要越过它,安静时不越过,就调对了。待唤醒时条是灰的,唤醒之后变成强调色,表示正在录你说的话。
- **唤醒记录**:显示检测到的唤醒词、识别结果和耗时。等待语音超时或识别失败时，记录会显示原因。
- **模型**:两个模型各一行,状态、位置、下载按钮。识别模型可以指向已有目录。

### 选唤醒词

- **只认中文汉字。**检测模型是在 WenetSpeech 上训的,只会中文。写「Coo」这种会在面板上标出来用不了。
- **三到五个字最好。**两个字太容易在日常对话里误触发;太长不好喊。「你好小酷」「小酷小酷」这种叠词或带「你好」的比单独喊名字稳。
- **可以写几个**,一行一个或用逗号隔开,任一个都能唤醒。
- 每个唤醒词会自动转成模型用的拼音(面板上能看到,如 `n ǐ h ǎo x iǎo k ù`)。多音字按 pinyin-pro 的默认读音,读音不对时换个写法。

### 调灵敏度

| 现象 | 调什么 |
|---|---|
| 没喊也被唤醒 | 「唤醒检测阈值」调高(0.25 → 0.35),或「唤醒词匹配加分」调低 |
| 喊了没反应 | 「唤醒检测阈值」调低(0.25 → 0.15),或换个长一点的唤醒词 |
| 话没说完就被截断 | 「结束录音前的静音时长」调长 |
| 说完要等很久才有反应 | 「结束录音前的静音时长」调短 |
| 一口气说的开头几个字丢了 | 「唤醒前音频时长」调长,要比唤醒词本身长 |
| 说话了却当成没说 | 「语音电平阈值」调低 |

### 配置

在 World 配置页改,或写进部署 `config.json` 的 `worlds.wakeword`:

| 键 | 默认 | 说明 |
|---|---|---|
| `words` | `你好小酷` | 唤醒词,一行一个或逗号隔开 |
| `device` | 空 | 麦克风名字的一段;空 = 系统默认 |
| `autoListen` | `true` | World 启动就开始听 |
| `speaker` | `用户` | 事件里说话人的称呼 |
| `stripWakeWord` | `true` | 送出的文字里去掉开头的唤醒词 |
| `deliverBareWake` | `true` | 只喊名字时也送一条事件 |
| `kws.threshold` | `0.25` | 唤醒检测阈值,0 到 1 |
| `kws.score` | `1.0` | 唤醒词匹配加分 |
| `capture.thresholdDb` | `-45` | 语音电平阈值(dB) |
| `capture.silenceMs` | `800` | 结束录音前的静音时长(ms) |
| `capture.leadMs` | `4000` | 喊完名字后等多久开口(ms) |
| `capture.maxUtteranceMs` | `20000` | 单次最长(ms) |
| `capture.preRollMs` | `1500` | 唤醒前音频时长(ms) |
| `asr.language` | `zh` | 识别语言:zh / en / ja / ko / yue / auto |
| `asr.threads` | `0` | 识别线程数;0 用两个 |
| `asr.modelDir` | 空 | 自备的 SenseVoice 目录 |


### 目录

```
src/
  definition.ts        WorldDefinition:id、默认配置、事件自描述
  world.ts             主体:麦克风 → 检测 → 录音 → 识别 → 事件,以及面板接口
  config.ts            配置段与 WebUI 配置组
  capture.ts           麦克风(audify / RtAudio)
  spotter.ts           关键词检测(sherpa-onnx KeywordSpotter)
  capture-segmenter.ts 唤醒之后录到什么时候停
  recognizer.ts        SenseVoice 识别(sherpa-onnx OfflineRecognizer)
  keyword-tokens.ts    唤醒词 → 模型用的拼音 token
  runtime/             模型下载与校验
  webui/               「唤醒」面板:client.ts 入口、wake.ts 主体、models.ts 模型卡、style.css
  ENV_PROMPT.md        给 Coo 的环境提示词
dist/                  pnpm build 打出的面板产物(webui.js / webui.css)
```

## English

The desktop pet's voice input has three modes: hold a key, toggle a key, or always listen. The first two need a key press each time; always-listening also transcribes and sends conversations with other people. This World sits between them: a tiny model (3.3M parameters) listens locally for a **wake word**, sending nothing until it hears it. Then it records what follows, transcribes it locally with SenseVoice, and delivers what came **after** the wake word to the bot as one event.


The pet's microphone, segmentation and recognition live inside the pet page and the desktop-pet World with no interface for other Worlds, so this extension opens its own microphone and runs its own models. **Turn off the pet's own always-listening mode**, or each utterance arrives twice.

Wake words are **Chinese characters only** for now: the keyword model is trained on WenetSpeech. Install, models, tuning and configuration are described in the Chinese section above; the configuration keys are the same.

## License

MIT. Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
