import { describe, expect, it } from 'vitest';
import { UtteranceCapture, rmsDb, type CaptureConfig } from '../src/capture-segmenter.ts';
import { LOUD, SILENT, frameAt } from './helpers/fake-models.ts';

const FRAME_MS = 20;
const CFG: CaptureConfig = {
  thresholdDb: -45,
  silenceMs: 200,
  leadMs: 1000,
  maxUtteranceMs: 2000,
  preRollMs: 100,
};

describe('rmsDb', () => {
  it('reads the level of a square wave as its amplitude', () => {
    expect(rmsDb(frameAt(-20))).toBeCloseTo(-20, 0);
    expect(rmsDb(SILENT)).toBe(-100);
  });
});

describe('UtteranceCapture', () => {
  it('ends an utterance after a run of quiet', () => {
    const c = new UtteranceCapture(CFG, FRAME_MS);
    c.arm([]);
    for (let i = 0; i < 10; i++) expect(c.push(LOUD)).toBeNull();
    // 200 ms of quiet = 10 frames; the 10th ends it
    for (let i = 0; i < 9; i++) expect(c.push(SILENT)).toBeNull();
    const done = c.push(SILENT);
    expect(done).toMatchObject({ forced: false, timedOut: false });
    expect(done!.durationMs).toBe(20 * FRAME_MS);
    expect(c.active).toBe(false);
  });

  it('gives up when nobody speaks after the wake word', () => {
    const c = new UtteranceCapture(CFG, FRAME_MS);
    c.arm([]);
    let done = null;
    for (let i = 0; i < 50 && !done; i++) done = c.push(SILENT);
    expect(done).toMatchObject({ timedOut: true });
    expect(done!.pcm.length).toBe(0);
  });

  it('cuts at the cap when the speaker does not pause', () => {
    const c = new UtteranceCapture(CFG, FRAME_MS);
    c.arm([]);
    let done = null;
    let frames = 0;
    while (!done) { done = c.push(LOUD); frames++; }
    expect(done).toMatchObject({ forced: true });
    expect(frames * FRAME_MS).toBe(CFG.maxUtteranceMs);
  });

  it('carries the pre-roll into the utterance', () => {
    const c = new UtteranceCapture(CFG, FRAME_MS);
    // 100 ms pre-roll = 5 frames; observe more so only the last 5 stay
    for (let i = 0; i < 12; i++) c.observe(LOUD);
    expect(c.preRollFrames).toHaveLength(5);
    c.arm(c.preRollFrames);
    c.push(LOUD);
    for (let i = 0; i < 9; i++) c.push(SILENT);
    const done = c.push(SILENT)!;
    expect(done.durationMs).toBe((5 + 1 + 10) * FRAME_MS);
  });

  it('flush returns speech in progress and nothing when none was heard', () => {
    const c = new UtteranceCapture(CFG, FRAME_MS);
    c.arm([]);
    c.push(SILENT);
    expect(c.flush()).toBeNull();
    c.arm([]);
    c.push(LOUD);
    expect(c.flush()).toMatchObject({ timedOut: false });
  });
});
