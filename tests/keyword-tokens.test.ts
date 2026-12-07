import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildKeywordsFile, parseTokens, parseWakeWords, splitSyllable, toKeywordLine,
} from '../src/keyword-tokens.ts';

/**
 * The model's own `tokens.txt`, checked in as a fixture so the vocabulary test uses the real table.
 * Its lines are `<token> <id>`.
 */
const VOCAB = parseTokens(readFileSync(fileURLToPath(new URL('./fixtures/kws-tokens.txt', import.meta.url)), 'utf8'));

describe('splitSyllable', () => {
  it('splits a syllable into the longest initial and its final', () => {
    expect(splitSyllable('zhōu')).toEqual(['zh', 'ōu']);
    expect(splitSyllable('xiǎo')).toEqual(['x', 'iǎo']);
  });

  it('keeps a syllable with no initial whole', () => {
    expect(splitSyllable('ài')).toEqual(['ài']);
    expect(splitSyllable('ér')).toEqual(['ér']);
  });
});

describe('toKeywordLine', () => {
  it('matches the pinyin tokens the model documents', () => {
    // from the model card: 小爱同学 → x iǎo ài t óng x ué
    expect(toKeywordLine('小爱同学')).toMatchObject({
      ok: true,
      line: 'x iǎo ài t óng x ué @小爱同学',
    });
    expect(toKeywordLine('你好军哥')).toMatchObject({ ok: true, line: 'n ǐ h ǎo j ūn g ē @你好军哥' });
    expect(toKeywordLine('女儿')).toMatchObject({ ok: true, line: 'n ǚ ér @女儿' });
  });

  it('rejects empty and non-Han input', () => {
    expect(toKeywordLine('')).toMatchObject({ ok: false, reason: 'empty' });
    expect(toKeywordLine('Coo')).toMatchObject({ ok: false, reason: 'not-han' });
    expect(toKeywordLine('小酷!')).toMatchObject({ ok: false, reason: 'not-han' });
  });

  it('every token of an accepted word is in the real vocabulary', () => {
    for (const word of ['你好小酷', '小酷小酷', '桌宠', '可缇', '落实']) {
      const r = toKeywordLine(word, VOCAB);
      expect(r, word).toMatchObject({ ok: true });
    }
  });
});

describe('buildKeywordsFile', () => {
  it('collapses duplicate wake words', () => {
    const f = buildKeywordsFile(['小酷', '小酷']);
    expect(f.accepted).toHaveLength(1);
    expect(f.body.split('\n')).toHaveLength(1);
  });

  it('keeps the usable wake words and reports the rest', () => {
    const f = buildKeywordsFile(['你好小酷', 'Coo', '']);
    expect(f.accepted.map((a) => a.text)).toEqual(['你好小酷']);
    expect(f.rejected.map((r) => r.reason)).toEqual(['not-han', 'empty']);
  });
});

describe('parseWakeWords', () => {
  it('splits on newlines, commas and semicolons', () => {
    expect(parseWakeWords('你好小酷, 小酷小酷\n桌宠；可缇')).toEqual(['你好小酷', '小酷小酷', '桌宠', '可缇']);
  });
});
