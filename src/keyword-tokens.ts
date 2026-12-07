/**
 * A wake word is written in Chinese; the keyword spotter wants the pinyin tokens its model was
 * trained on. `tokens.txt` of the wenetspeech KWS model is a table of initials (`zh`, `x`, `n`) and
 * tone-marked finals (`ǎo`, `üè`, `ér`), so a keyword line is those pieces separated by spaces
 * followed by `@<the original text>`:
 *
 *     x iǎo ài t óng x ué @小爱同学
 *
 * `pinyin-pro` gives tone-marked syllables (`xiǎo ài tóng xué`), which are split here into the
 * initial and final the table holds. The split is by the longest initial that the syllable starts
 * with, which is also how the model's own `text2token` does it; a syllable with no initial (`ài`,
 * `ér`) contributes only a final.
 *
 * Anything the table does not hold is reported rather than dropped: a wake word whose syllables are
 * not in the vocabulary would silently never trigger, and the panel has to be able to say so.
 */
import { pinyin } from 'pinyin-pro';

/** Initials of Mandarin, longest first so `zh` wins over `z`. */
const INITIALS = [
  'zh', 'ch', 'sh',
  'b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's', 'y', 'w',
];

export interface WakeWordTokens {
  /** The keyword line for the spotter's keywords file, without the trailing newline. */
  line: string;
  /** The tokens, in order, as the model names them. */
  tokens: string[];
}

export interface WakeWordProblem {
  /** The wake word as the person wrote it. */
  text: string;
  /** Why it cannot be used. */
  reason: 'empty' | 'not-han' | 'unknown-tokens';
  /** For `unknown-tokens`: the pieces the model's vocabulary does not hold. */
  unknown?: string[];
}

export type WakeWordConversion =
  | ({ ok: true } & WakeWordTokens)
  | ({ ok: false } & WakeWordProblem);

/** Reads the token strings out of a `tokens.txt` body (`<token> <id>` per line). */
export function parseTokens(body: string): Set<string> {
  const out = new Set<string>();
  for (const line of body.split('\n')) {
    const token = line.trimEnd().split(' ')[0];
    if (token) out.add(token);
  }
  return out;
}

const HAN = /^[\u3400-\u4dbf\u4e00-\u9fff]+$/u;

/** Splits one tone-marked syllable into the initial and final the model names. */
export function splitSyllable(syllable: string): string[] {
  const initial = INITIALS.find((i) => syllable.startsWith(i));
  if (!initial) return [syllable];
  const final = syllable.slice(initial.length);
  return final ? [initial, final] : [initial];
}

/**
 * One wake word to its keyword line. `vocabulary` is the model's token set; pass it so an unusable
 * wake word is reported instead of silently never matching.
 */
export function toKeywordLine(text: string, vocabulary?: ReadonlySet<string>): WakeWordConversion {
  const word = text.trim();
  if (!word) return { ok: false, text: word, reason: 'empty' };
  if (!HAN.test(word)) return { ok: false, text: word, reason: 'not-han' };

  const syllables = pinyin(word, { type: 'array', toneType: 'symbol', v: true }) as string[];
  const tokens = syllables.flatMap((s) => splitSyllable(s.trim())).filter(Boolean);
  if (tokens.length === 0) return { ok: false, text: word, reason: 'not-han' };

  if (vocabulary) {
    const unknown = [...new Set(tokens.filter((t) => !vocabulary.has(t)))];
    if (unknown.length > 0) return { ok: false, text: word, reason: 'unknown-tokens', unknown };
  }
  return { ok: true, line: `${tokens.join(' ')} @${word}`, tokens };
}

export interface KeywordsFile {
  /** The whole file body, ready to write; empty when no wake word converted. */
  body: string;
  /** The wake words that converted, in the order given. */
  accepted: Array<{ text: string } & WakeWordTokens>;
  /** The wake words that did not. */
  rejected: WakeWordProblem[];
}

/**
 * Every wake word to one keywords file. Duplicates collapse: the spotter reports a keyword by its
 * `@` text, so two identical lines would double every detection.
 */
export function buildKeywordsFile(words: readonly string[], vocabulary?: ReadonlySet<string>): KeywordsFile {
  const accepted: KeywordsFile['accepted'] = [];
  const rejected: WakeWordProblem[] = [];
  const seen = new Set<string>();
  for (const word of words) {
    const converted = toKeywordLine(word, vocabulary);
    if (!converted.ok) {
      const { ok: _ok, ...problem } = converted;
      rejected.push(problem);
      continue;
    }
    if (seen.has(converted.line)) continue;
    seen.add(converted.line);
    accepted.push({ text: word.trim(), line: converted.line, tokens: converted.tokens });
  }
  return { body: accepted.map((a) => a.line).join('\n'), accepted, rejected };
}

/** The wake words of a config value: one per line or separated by commas, Chinese or English. */
export function parseWakeWords(value: string): string[] {
  return value
    .split(/[\n,，;；]/)
    .map((w) => w.trim())
    .filter(Boolean);
}
