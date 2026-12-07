/**
 * Microphone capture through audify's RtAudio (WASAPI on Windows, CoreAudio on macOS, ALSA on
 * Linux), delivered frame by frame as 16-bit mono PCM.
 *
 * This World cannot use the desktop pet's microphone: the pet's capture, segmentation and
 * recognition live inside the pet page and the desktop-pet World, with no interface open to other
 * Worlds. So the extension captures its own audio, the way `cortico-world-asr` does.
 *
 * On Windows RtAudio is opened on WASAPI explicitly: its default there is ASIO, which after an ASIO
 * driver is installed enumerates only that one device. Mono is requested at a fixed 16 kHz, the
 * rate every model here was trained on; RtAudio resamples when the device will not give 16 kHz.
 */
import { createRequire } from 'node:module';
import type { Logger } from 'cortico/core/types.ts';

export const SAMPLE_RATE = 16_000;

export interface MicDevice {
  id: number;
  name: string;
  channels: number;
  isDefault: boolean;
}

interface RtAudioLike {
  openStream(
    out: null,
    input: { deviceId: number; nChannels: number; firstChannel: number },
    format: number,
    sampleRate: number,
    frameSize: number,
    streamName: string,
    inputCallback: (data: Buffer) => void,
    frameOutputCallback: null,
  ): number;
  closeStream(): void;
  start(): void;
  stop(): void;
  isStreamOpen(): boolean;
  getDevices(): Array<{ id: number; name: string; inputChannels: number; isDefaultInput: number }>;
  getDefaultInputDevice(): number;
}

interface AudifyModule {
  RtAudio: new (api?: number) => RtAudioLike;
  RtAudioFormat: { RTAUDIO_SINT16: number };
  RtAudioApi: { WINDOWS_WASAPI: number };
}

/** The part of audify used here; tests pass a fake that calls the input callback themselves. */
export type { AudifyModule, RtAudioLike };

function loadAudify(log: Logger): AudifyModule | null {
  try {
    return createRequire(import.meta.url)('audify') as AudifyModule;
  } catch (err) {
    log.warn(`audify 载入失败,麦克风不可用: ${(err as Error).message}`);
    return null;
  }
}

function makeRt(audify: AudifyModule): RtAudioLike {
  return new audify.RtAudio(process.platform === 'win32' ? audify.RtAudioApi.WINDOWS_WASAPI : undefined);
}

/** System input devices; an empty list when audify will not load. */
export function listInputDevices(log: Logger, audifyOverride?: AudifyModule): MicDevice[] {
  const audify = audifyOverride ?? loadAudify(log);
  if (!audify) return [];
  try {
    const rt = makeRt(audify);
    const def = rt.getDefaultInputDevice();
    return rt.getDevices()
      .filter((d) => d.inputChannels > 0)
      .map((d) => ({ id: d.id, name: d.name, channels: d.inputChannels, isDefault: d.id === def || d.isDefaultInput === 1 }));
  } catch (err) {
    log.warn(`枚举输入设备失败: ${(err as Error).message}`);
    return [];
  }
}

/** A name fragment to a device id; `''` takes the system default, and so does no match. */
export function pickDevice(devices: MicDevice[], want: string): MicDevice | null {
  if (devices.length === 0) return null;
  const key = want.trim().toLowerCase();
  if (key) {
    const hit = devices.find((d) => d.name.toLowerCase().includes(key));
    if (hit) return hit;
  }
  return devices.find((d) => d.isDefault) ?? devices[0];
}

export interface MicCaptureOptions {
  /** Device name fragment; `''` for the system default. Read at start, so a change needs a restart. */
  device: () => string;
  /** One frame in ms; smaller is smoother levels and more callbacks. */
  frameMs: number;
  /** Called once per frame with 16-bit mono samples (the first channel of a multi-channel device). */
  onFrame: (frame: Int16Array) => void;
  log: Logger;
  audifyOverride?: AudifyModule;
}

/** One capture stream. `start` returns an error string for the panel, or null on success. */
export class MicCapture {
  private rt: RtAudioLike | null = null;
  private device: MicDevice | null = null;
  private frames = 0;

  constructor(private readonly opts: MicCaptureOptions) {}

  get running(): boolean {
    return this.rt !== null;
  }

  get current(): MicDevice | null {
    return this.device;
  }

  get frameCount(): number {
    return this.frames;
  }

  devices(): MicDevice[] {
    return listInputDevices(this.opts.log, this.opts.audifyOverride);
  }

  start(): string | null {
    if (this.rt) return null;
    const audify = this.opts.audifyOverride ?? loadAudify(this.opts.log);
    if (!audify) return '无法加载 audify 音频模块，麦克风不可用';
    const devices = listInputDevices(this.opts.log, audify);
    const picked = pickDevice(devices, this.opts.device());
    if (!picked) return '未检测到可用的麦克风';
    const frameSize = Math.round((SAMPLE_RATE * this.opts.frameMs) / 1000);
    try {
      const rt = makeRt(audify);
      rt.openStream(
        null,
        { deviceId: picked.id, nChannels: 1, firstChannel: 0 },
        audify.RtAudioFormat.RTAUDIO_SINT16,
        SAMPLE_RATE,
        frameSize,
        'cortico-wakeword',
        (data: Buffer) => {
          this.frames++;
          this.opts.onFrame(new Int16Array(data.buffer, data.byteOffset, data.byteLength >> 1));
        },
        null,
      );
      rt.start();
      this.rt = rt;
      this.device = picked;
      this.frames = 0;
      this.opts.log.info(`麦克风已开: ${picked.name}(${SAMPLE_RATE}Hz 单声道)`);
      return null;
    } catch (err) {
      this.rt = null;
      this.device = null;
      return `打开麦克风失败(${picked.name}): ${(err as Error).message}`;
    }
  }

  stop(): void {
    const rt = this.rt;
    this.rt = null;
    this.device = null;
    if (!rt) return;
    try {
      rt.stop();
      rt.closeStream();
      this.opts.log.info('麦克风已关闭');
    } catch (err) {
      this.opts.log.warn(`关闭麦克风出错: ${(err as Error).message}`);
    }
  }
}
