# 第三方组件 · Third-party components

## 随包安装的依赖

| 组件 | 用途 | 许可 |
|---|---|---|
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 的 Node 插件 `sherpa-onnx-node` 1.13.8 及各平台预编译包 | 关键词检测与语音识别的推理 | Apache-2.0 |
| [audify](https://github.com/almoghamdani/audify)(内含 RtAudio) | 麦克风采集 | MIT |
| [pinyin-pro](https://github.com/zh-lx/pinyin-pro) | 唤醒词转拼音 | MIT |

## 运行时下载的模型

两个模型都不随包分发,在「唤醒」面板里下载,文件钉死并按 SHA-256 校验。

| 模型 | 文件 | 来源 | 许可 |
|---|---|---|---|
| sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01(int8) | `encoder-…int8.onnx`、`decoder-…int8.onnx`、`joiner-…int8.onnx`、`tokens.txt`,约 5 MB | [ModelScope pkufool/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01](https://modelscope.cn/models/pkufool/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01),训练代码见 [icefall#1428](https://github.com/k2-fsa/icefall/pull/1428) | Apache-2.0 |
| FunASR SenseVoiceSmall(int8,k2-fsa 导出) | `model.int8.onnx`、`tokens.txt`,约 230 MB | [ModelScope pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue](https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue),再 [Hugging Face csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17) | [FunASR 模型开源协议](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE) |

麦克风采集与 KWS / SenseVoice 的接法参考了 [cortico-world-asr](https://github.com/Phantivia/cortico-world-asr)(MIT)和 Coopanion 的 desktop-pet World(AGPL-3.0)的公开写法,代码是重新写的,没有复制 AGPL 部分。
