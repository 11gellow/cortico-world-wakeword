/** A fake microphone: `openStream` keeps the callback, and the test feeds frames through it. */
import type { AudifyModule, RtAudioLike } from '../../src/capture.ts';

export interface FakeMic {
  module: AudifyModule;
  /** Feed one frame, as the real callback would. */
  frame(samples: Int16Array): void;
  /** Feed the same frame `count` times. */
  frames(samples: Int16Array, count: number): void;
  open: boolean;
  /** The device the stream was opened on. */
  openedDevice: number | null;
  /** Make `openStream` throw. */
  failWith?: string;
  devices: Array<{ id: number; name: string; inputChannels: number; isDefaultInput: number }>;
}

export function fakeMic(): FakeMic {
  let onInput: ((data: Buffer) => void) | null = null;
  const fake: FakeMic = {
    open: false,
    openedDevice: null,
    devices: [
      { id: 0, name: 'Fake Microphone', inputChannels: 1, isDefaultInput: 1 },
      { id: 1, name: 'Other Input', inputChannels: 2, isDefaultInput: 0 },
    ],
    frame(samples) {
      // the real callback hands over a Buffer view of interleaved 16-bit samples
      onInput?.(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
    },
    frames(samples, count) {
      for (let i = 0; i < count; i++) this.frame(samples);
    },
    module: null as unknown as AudifyModule,
  };
  const rt: RtAudioLike = {
    openStream: (_out, input, _format, _rate, _frameSize, _name, cb) => {
      if (fake.failWith) throw new Error(fake.failWith);
      onInput = cb;
      fake.open = true;
      fake.openedDevice = input.deviceId;
      return 0;
    },
    closeStream: () => { fake.open = false; onInput = null; },
    start: () => {},
    stop: () => {},
    isStreamOpen: () => fake.open,
    getDevices: () => fake.devices,
    getDefaultInputDevice: () => 0,
  };
  fake.module = {
    RtAudio: class { constructor() { return rt; } } as unknown as AudifyModule['RtAudio'],
    RtAudioFormat: { RTAUDIO_SINT16: 2 },
    RtAudioApi: { WINDOWS_WASAPI: 7 },
  };
  return fake;
}
