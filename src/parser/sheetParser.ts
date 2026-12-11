import type { AccidentalKind, KeySignature } from '../model/keys';
import { resolveKeySignature } from '../model/keys';
import type {
  ChordVoicing,
  GuitarEvent,
  GuitarSlot,
  Measure,
  ParsedSheet,
  ParseWarning,
  SongMetadata,
  SystemLine,
  SystemTrackSource,
  ToneRange,
  TrackKey,
  VocalNote,
} from '../model/types';

export const FIRST_VOCAL_LINE = 1;
export const LAST_VOCAL_LINE = 5;
export const FIRST_GUITAR_STRING = 1;
export const LAST_GUITAR_STRING = 6;

const HEX_FRETS: Record<string, string> = {
  a: '10',
  b: '11',
  c: '12',
  d: '13',
  e: '14',
  f: '15',
};

const TRACK_KEYS = new Set(['g', 'v', 'v1', 'v2', 'l', 'l1', 'l2', 't']);

interface RawSystemBlock {
  sectionLabel?: string;
  keySignature?: KeySignature;
  isKeyChange?: boolean;
  lines: { text: string; lineNum: number }[];
}

/**
 * Parse a complete GuitarSheet .txt file into a structured, typed ParsedSheet model.
 *
 * Supports both the modern readable syntax:
 *   - `@ChordName = 320033` reusable chord definitions in the header
 *   - `key=Ab` (or `G`, `D`, `Db`, `Em`, etc.) key signature in header or mid-song
 *   - Optional `title=`, `artist=`, `bpm=` metadata
 *   - `#` or `//` comment lines anywhere
 *   - `[Section Name]` standalone section headers, `---` dividers, and blank-line system breaks
 *   - `:` beat dividers and free whitespace inside `g=`, `v=`, and `l=`
 *
 * And stays 100% backward-compatible with legacy `_`, `_Section`, and `[(Name)frets]` files.
 */
export function parseSheet(
  rawText: string,
  fallbackTitle = 'Untitled Sheet',
  fallbackArtist?: string
): ParsedSheet {
  const warnings: ParseWarning[] = [];
  const normalized = rawText.replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');

  const metadata: SongMetadata = {
    beatsPerMeasure: 4,
    granularity: 2,
    capoRaw: '0',
    capoFret: 0,
    chords: {},
  };

  let inHeader = true;
  let activeKey: KeySignature | undefined;
  let pendingKeyChange = false;
  const blocks: RawSystemBlock[] = [];
  let currentBlock: RawSystemBlock | null = null;

  const flushBlock = () => {
    if (currentBlock && (currentBlock.lines.length > 0 || currentBlock.sectionLabel)) {
      blocks.push(currentBlock);
    }
    currentBlock = null;
  };

  const ensureBlock = (): RawSystemBlock => {
    if (!currentBlock) {
      currentBlock = {
        lines: [],
        keySignature: activeKey,
        isKeyChange: pendingKeyChange || undefined,
      };
      pendingKeyChange = false;
    }
    return currentBlock;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const lineNum = i + 1;
    const trimmed = rawLines[i].trim();

    // 1. Blank line: separates systems cleanly once tracks have been added
    if (!trimmed) {
      if (!inHeader && currentBlock && currentBlock.lines.length > 0) {
        flushBlock();
      }
      continue;
    }

    // 2. Comment line (# or //)
    if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
      continue;
    }

    // 3. Chord definition line (`@G = 320033`), allowed in header or anywhere between systems
    if (trimmed.startsWith('@') && trimmed.includes('=')) {
      parseChordDefinitionLine(trimmed, lineNum, metadata.chords, warnings);
      continue;
    }

    // 4. Legacy `_` or `_Section` divider
    if (trimmed.startsWith('_')) {
      inHeader = false;
      flushBlock();
      const afterUnderscore = trimmed.slice(1).trim();
      currentBlock = {
        sectionLabel: afterUnderscore ? formatSectionLabel(afterUnderscore) : undefined,
        keySignature: activeKey,
        isKeyChange: pendingKeyChange || undefined,
        lines: [],
      };
      pendingKeyChange = false;
      continue;
    }

    // 5. Modern `[Section Name]` divider (standalone line in brackets, no '=')
    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (sectionMatch && !trimmed.includes('=')) {
      inHeader = false;
      flushBlock();
      currentBlock = {
        sectionLabel: formatSectionLabel(sectionMatch[1].trim()),
        keySignature: activeKey,
        isKeyChange: pendingKeyChange || undefined,
        lines: [],
      };
      pendingKeyChange = false;
      continue;
    }

    // 6. Modern `---` unlabeled system divider
    if (/^-{3,}$/.test(trimmed)) {
      inHeader = false;
      flushBlock();
      continue;
    }

    // 7. Key signature line (header or mid-song modulation: `key=Eb`)
    const eq = trimmed.indexOf('=');
    if (eq > 0 && trimmed.slice(0, eq).trim().toLowerCase() === 'key') {
      const val = trimmed.slice(eq + 1).trim();
      const resolved = resolveKeySignature(val);
      if (resolved) {
        activeKey = resolved;
        if (inHeader) {
          metadata.keySignature = resolved;
        } else {
          if (currentBlock && currentBlock.lines.length === 0) {
            currentBlock.keySignature = resolved;
            currentBlock.isKeyChange = true;
          } else {
            flushBlock();
            pendingKeyChange = true;
          }
        }
      } else {
        warnings.push({ line: lineNum, message: `Unrecognized key signature "key=${val}".` });
      }
      continue;
    }

    // 8. Header metadata lines (until we hit a system divider or a track key)
    if (inHeader) {
      if (eq > 0) {
        const key = trimmed.slice(0, eq).trim().toLowerCase();
        const val = trimmed.slice(eq + 1).trim();

        const isHeaderGranularity = key === 'g' && /^\d+(\.\d+)?$/.test(val);
        if (
          key === 'n' ||
          isHeaderGranularity ||
          key === 'c' ||
          key === 'capo' ||
          key === 'title' ||
          key === 'artist' ||
          key === 'bpm' ||
          key === 'tempo'
        ) {
          applyHeaderField(key, val, lineNum, metadata, warnings);
          continue;
        }

        if (TRACK_KEYS.has(key)) {
          inHeader = false;
          ensureBlock().lines.push({ text: trimmed, lineNum });
          continue;
        }
      }
      continue;
    }

    // 9. Inside a system body
    if (eq === -1) {
      const block = ensureBlock();
      if (!block.sectionLabel && block.lines.length === 0) {
        block.sectionLabel = formatSectionLabel(trimmed);
      }
      continue;
    }

    ensureBlock().lines.push({ text: trimmed, lineNum });
  }

  flushBlock();

  const capoMatch = metadata.capoRaw.match(/^-?\d+/);
  metadata.capoFret = capoMatch ? parseInt(capoMatch[0], 10) : null;

  const lines: SystemLine[] = [];
  for (const block of blocks) {
    const system = buildSystemLine(block, lines.length, metadata.granularity, metadata.chords, warnings);
    if (system) {
      lines.push(system);
    }
  }

  return {
    title: metadata.title || fallbackTitle,
    artist: metadata.artist ?? fallbackArtist,
    metadata,
    lines,
    warnings,
    rawText,
  };
}

function applyHeaderField(
  key: string,
  val: string,
  lineNum: number,
  metadata: SongMetadata,
  warnings: ParseWarning[]
): void {
  if (key === 'n') {
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0) {
      metadata.beatsPerMeasure = parsed;
    } else {
      warnings.push({ line: lineNum, message: `Invalid beats per measure "n=${val}", defaulting to 4.` });
    }
  } else if (key === 'g') {
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0) {
      metadata.granularity = parsed;
    } else {
      warnings.push({ line: lineNum, message: `Invalid granularity "g=${val}", defaulting to 2.` });
    }
  } else if (key === 'c' || key === 'capo') {
    metadata.capoRaw = val || '0';
  } else if (key === 'title') {
    if (val) metadata.title = val;
  } else if (key === 'artist') {
    if (val) metadata.artist = val;
  } else if (key === 'bpm' || key === 'tempo') {
    const parsed = parseInt(val, 10);
    if (Number.isFinite(parsed) && parsed >= 30 && parsed <= 260) {
      metadata.bpm = parsed;
    } else {
      warnings.push({ line: lineNum, message: `Invalid tempo "${key}=${val}".` });
    }
  }
}

function parseChordDefinitionLine(
  trimmed: string,
  lineNum: number,
  chords: Record<string, ChordVoicing>,
  warnings: ParseWarning[]
): void {
  const eq = trimmed.indexOf('=');
  const name = trimmed.slice(1, eq).trim();
  const fretRaw = trimmed.slice(eq + 1).replace(/\s+/g, '');

  if (!name) {
    warnings.push({ line: lineNum, message: `Missing chord name in "${trimmed}".` });
    return;
  }
  if (!fretRaw) {
    warnings.push({ line: lineNum, message: `Missing fret voicing for chord "@${name}".` });
    return;
  }

  chords[name] = {
    name,
    frets: parseFretString(fretRaw),
  };
}

function buildSystemLine(
  block: RawSystemBlock,
  systemIndex: number,
  granularity: number,
  chordDefs: Record<string, ChordVoicing>,
  warnings: ParseWarning[]
): SystemLine | null {
  const measures: Measure[] = [];

  const ensureMeasure = (idx: number): Measure => {
    while (measures.length <= idx) {
      measures.push({ index: measures.length });
    }
    return measures[idx];
  };

  const pendingLyrics1 = new Map<number, string>();
  const pendingLyrics2 = new Map<number, string>();
  const sourceLines: Partial<Record<TrackKey, SystemTrackSource>> = {};
  let lastSourceLine = 0;

  for (const { text, lineNum } of block.lines) {
    const eq = text.indexOf('=');
    if (eq === -1) continue;

    const rawKey = text.slice(0, eq).trim();
    const key = rawKey.toLowerCase();
    const value = text.slice(eq + 1).trim();
    const measureParts = value.split('|');

    if (lineNum > lastSourceLine) lastSourceLine = lineNum;
    if (key === 'g') sourceLines.g = { lineNum, rawKey };
    else if (key === 'v' || key === 'v1') sourceLines.v = { lineNum, rawKey };
    else if (key === 'l' || key === 'l1') sourceLines.l = { lineNum, rawKey };
    else if (key === 'v2') sourceLines.v2 = { lineNum, rawKey };
    else if (key === 'l2') sourceLines.l2 = { lineNum, rawKey };
    else if (key === 't') sourceLines.t = { lineNum, rawKey };

    measureParts.forEach((measureText, mIdx) => {
      const measure = ensureMeasure(mIdx);
      switch (key) {
        case 'g':
          measure.guitar = parseGuitarMeasure(measureText, lineNum, granularity, chordDefs, warnings);
          break;
        case 'v':
        case 'v1':
          measure.vocals1 = parseVocalMeasure(measureText, lineNum, warnings);
          break;
        case 'l':
        case 'l1':
          pendingLyrics1.set(mIdx, measureText);
          break;
        case 'v2':
          measure.vocals2 = parseVocalMeasure(measureText, lineNum, warnings);
          break;
        case 'l2':
          pendingLyrics2.set(mIdx, measureText);
          break;
        case 't':
          measure.text = measureText.trim();
          break;
        default:
          warnings.push({
            line: lineNum,
            message: `Unknown track key "${key}" ignored.`,
          });
      }
    });
  }

  pendingLyrics1.forEach((lyricText, mIdx) => {
    const measure = measures[mIdx];
    if (measure?.vocals1) {
      attachLyrics(measure.vocals1, lyricText);
    }
  });
  pendingLyrics2.forEach((lyricText, mIdx) => {
    const measure = measures[mIdx];
    if (measure?.vocals2) {
      attachLyrics(measure.vocals2, lyricText);
    }
  });

  if (measures.length === 0 && !block.sectionLabel) {
    return null;
  }

  let hasGuitar = false;
  let hasVocals1 = false;
  let hasVocals2 = false;
  let hasText = false;

  let minTone1 = Infinity;
  let maxTone1 = -Infinity;
  let minTone2 = Infinity;
  let maxTone2 = -Infinity;

  for (const measure of measures) {
    if (measure.guitar) hasGuitar = true;
    if (measure.text !== undefined) hasText = true;

    if (measure.vocals1) {
      hasVocals1 = true;
      for (const note of measure.vocals1) {
        if (note.pitch !== null) {
          if (note.pitch < minTone1) minTone1 = note.pitch;
          if (note.pitch > maxTone1) maxTone1 = note.pitch;
        }
      }
    }

    if (measure.vocals2) {
      hasVocals2 = true;
      for (const note of measure.vocals2) {
        if (note.pitch !== null) {
          if (note.pitch < minTone2) minTone2 = note.pitch;
          if (note.pitch > maxTone2) maxTone2 = note.pitch;
        }
      }
    }
  }

  return {
    index: systemIndex,
    sectionLabel: block.sectionLabel,
    keySignature: block.keySignature,
    isKeyChange: block.isKeyChange,
    measures,
    hasGuitar,
    hasVocals1,
    hasVocals2,
    hasText,
    vocal1Range: hasVocals1 ? normalizeVocalRange(minTone1, maxTone1) : undefined,
    vocal2Range: hasVocals2 ? normalizeVocalRange(minTone2, maxTone2) : undefined,
    sourceLines,
    lastSourceLine: lastSourceLine || undefined,
  };
}

export function formatSectionLabel(raw: string): string {
  const cleaned = raw
    .replace(/([a-zA-Z])(\d+)$/, '$1 $2')
    .replace(/^pre[- ]?chorus$/i, 'Pre-Chorus');
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function normalizeVocalRange(minTone: number, maxTone: number): ToneRange {
  if (!Number.isFinite(minTone) || !Number.isFinite(maxTone)) {
    return { min: FIRST_VOCAL_LINE, max: LAST_VOCAL_LINE };
  }
  let min = minTone;
  let max = maxTone;

  if (min < FIRST_VOCAL_LINE) {
    if (!Number.isInteger(min)) min -= 0.5;
  } else {
    min = FIRST_VOCAL_LINE;
  }

  if (max > LAST_VOCAL_LINE) {
    if (!Number.isInteger(max)) max += 0.5;
  } else {
    max = LAST_VOCAL_LINE;
  }

  return { min, max };
}

/**
 * Parse a single measure of guitar tablature (`g=...`).
 *
 * Supports `:` as an explicit beat divider (jumping directly to `beatIndex * granularity`,
 * so you don't need to count trailing dashes) and `-` for subdivisions within a beat.
 * Whitespace is ignored freely:
 *   `g = [G] 145-45 : 45-45 : 45-45 | [Em7] 145-45 : 45-45 : 45-45`
 */
export function parseGuitarMeasure(
  rawMeasure: string,
  lineNum: number,
  granularity: number,
  chordDefs: Record<string, ChordVoicing>,
  warnings: ParseWarning[]
): GuitarSlot[] {
  const cleaned = rawMeasure.replace(/\s+/g, '');
  if (!cleaned) return [];

  const beatChunks = cleaned.split(':');
  const slots: GuitarSlot[] = [];

  for (let beatIdx = 0; beatIdx < beatChunks.length; beatIdx++) {
    const chunk = beatChunks[beatIdx];
    if (!chunk) continue;

    let gridIndex = beatIdx * granularity;
    const tokens = chunk.split('-');

    for (const rawToken of tokens) {
      let token = rawToken;
      let chord: ChordVoicing | undefined;

      // 1. Extract optional chord reference (`[G]`) or inline diagram (`[(G)320033]`, `[()....3.]`)
      if (token.startsWith('[')) {
        const closeBracket = token.indexOf(']');
        if (closeBracket > 0) {
          const chordInner = token.slice(1, closeBracket);
          chord = resolveChordToken(chordInner, chordDefs, lineNum, warnings);
          token = token.slice(closeBracket + 1);
        } else {
          warnings.push({ line: lineNum, message: `Unclosed chord bracket in "${rawToken}".` });
        }
      }

      // 2. Check for '+' half-step / grace note prefix (does not advance gridIndex)
      let isGrace = false;
      if (token.startsWith('+')) {
        isGrace = true;
        token = token.slice(1);
      }

      const position = isGrace ? Math.max(0, gridIndex - 0.5) : gridIndex;
      const events = parseGuitarEvents(token);

      if (chord || events.length > 0) {
        slots.push({ position, chord, events });
      }

      if (!isGrace) {
        gridIndex += 1;
      }
    }
  }

  return slots;
}

function resolveChordToken(
  chordInner: string,
  chordDefs: Record<string, ChordVoicing>,
  lineNum: number,
  warnings: ParseWarning[]
): ChordVoicing {
  // Inline explicit form: `[(Name)frets]` or `[()frets]`
  if (chordInner.includes('(') && chordInner.includes(')')) {
    const openParen = chordInner.indexOf('(');
    const closeParen = chordInner.indexOf(')');
    if (closeParen > openParen) {
      const parsedName = chordInner.slice(openParen + 1, closeParen).trim();
      const fretStr = chordInner.slice(closeParen + 1);
      return {
        name: parsedName || undefined,
        frets: parseFretString(fretStr),
      };
    }
  }

  // Named reference to a header `@ChordName = frets` definition
  const defined = chordDefs[chordInner];
  if (defined) {
    return {
      name: defined.name,
      frets: [...defined.frets],
    };
  }

  // Unnamed bare 6-character fret string like `[....3.]` or `[320033]`
  if (/^[0-9a-fxX.]{6}$/.test(chordInner)) {
    return {
      frets: parseFretString(chordInner),
    };
  }

  // Fallback: warn about missing `@Chord` definition but still display the chord label
  warnings.push({
    line: lineNum,
    message: `Chord "[${chordInner}]" is not defined. Add "@${chordInner} = xxxxxx" in the header.`,
  });
  return {
    name: chordInner,
    frets: [null, null, null, null, null, null],
  };
}

function parseFretString(fretStr: string): (string | null)[] {
  const frets: (string | null)[] = [];
  for (let i = 0; i < 6; i++) {
    const ch = fretStr[i];
    if (!ch || ch === '.') {
      frets.push(null);
    } else {
      const lower = ch.toLowerCase();
      if (HEX_FRETS[lower]) {
        frets.push(HEX_FRETS[lower]);
      } else {
        frets.push(ch.toUpperCase());
      }
    }
  }
  return frets;
}

function parseGuitarEvents(token: string): GuitarEvent[] {
  if (!token) return [];

  const bareEvent = tryParseCompoundExpression(token);
  if (bareEvent) {
    return [bareEvent];
  }

  const events: GuitarEvent[] = [];
  let i = 0;
  while (i < token.length) {
    const ch = token[i];
    if (ch === '(') {
      const close = token.indexOf(')', i + 1);
      if (close === -1) break;
      const expr = token.slice(i + 1, close);
      const parsed = tryParseCompoundExpression(expr);
      if (parsed) events.push(parsed);
      i = close + 1;
    } else if (ch === 'x' || ch === 'X') {
      events.push({ kind: 'mute', string: 1 });
      i += 1;
    } else if (ch === 'y' || ch === 'Y') {
      events.push({ kind: 'tap', string: 1 });
      i += 1;
    } else if (ch >= '1' && ch <= '6') {
      events.push({ kind: 'pluck', string: parseInt(ch, 10) });
      i += 1;
    } else {
      i += 1;
    }
  }

  return events;
}

function tryParseCompoundExpression(expr: string): GuitarEvent | null {
  const strumMatch = expr.match(/^([1-6])([><])([1-6])$/);
  if (strumMatch) {
    return {
      kind: 'strum',
      fromString: parseInt(strumMatch[1], 10),
      toString: parseInt(strumMatch[3], 10),
      style: strumMatch[2] === '>' ? 'normal' : 'soft',
    };
  }

  const dotMatch = expr.match(/^([1-6])\.([a-zA-Z0-9]+)$/);
  if (dotMatch) {
    const str = parseInt(dotMatch[1], 10);
    const val = dotMatch[2];
    const lower = val.toLowerCase();
    if (lower === 'x') return { kind: 'mute', string: str };
    if (lower === 'y') return { kind: 'tap', string: str };
    const normalizedFret = HEX_FRETS[lower] ?? val;
    return { kind: 'fret', string: str, fret: normalizedFret };
  }

  return null;
}

/**
 * Parse a vocal melody measure (`v=`, `v1=`, `v2=`).
 * Whitespace and `:` beat dividers are ignored so notes can align vertically with guitar beats.
 */
export function parseVocalMeasure(
  rawMeasure: string,
  lineNum: number,
  warnings: ParseWarning[]
): VocalNote[] {
  const cleaned = rawMeasure.replace(/[:\s]+/g, '');
  if (!cleaned) return [];

  const noteMap = new Map<number, VocalNote>();
  const parts = cleaned.split(')');

  for (const part of parts) {
    if (!part) continue;
    const openParen = part.indexOf('(');
    if (openParen === -1) continue;

    const rawTone = part.slice(0, openParen).trim();
    const posStr = part.slice(openParen + 1).trim();
    if (!rawTone || !posStr) continue;

    const posTokens = posStr.split(',');
    const startRaw = parseFloat(posTokens[0]);
    const endRaw = posTokens[1] !== undefined && posTokens[1] !== '' ? parseFloat(posTokens[1]) : startRaw;

    if (!Number.isFinite(startRaw) || !Number.isFinite(endRaw)) {
      warnings.push({ line: lineNum, message: `Invalid vocal timing "${part})".` });
      continue;
    }

    let durationSlots = endRaw === 0.5 ? 0.5 : endRaw - startRaw + 1;
    if (durationSlots <= 0) {
      warnings.push({
        line: lineNum,
        message: `Vocal note "${part})" has non-positive duration (${durationSlots}); clamped to 0.5.`,
      });
      durationSlots = 0.5;
    }

    const isTie = rawTone === '-' || rawTone === '_';
    let pitch: number | null = null;
    let accidental: AccidentalKind | undefined;

    if (!isTie) {
      const parsed = parseVocalPitchWithAccidental(rawTone);
      if (!parsed) {
        warnings.push({ line: lineNum, message: `Unrecognized vocal pitch "${rawTone}".` });
        continue;
      }
      pitch = parsed.pitch;
      accidental = parsed.accidental;
    }

    const startSlot = startRaw - 1;
    noteMap.set(startSlot, {
      startSlot,
      durationSlots,
      pitch,
      accidental,
      isTie,
    });
  }

  return Array.from(noteMap.values()).sort((a, b) => a.startSlot - b.startSlot);
}

export function parseVocalPitch(rawTone: string): number | null {
  return parseVocalPitchWithAccidental(rawTone)?.pitch ?? null;
}

function parseVocalPitchWithAccidental(
  rawTone: string
): { pitch: number; accidental?: AccidentalKind } | null {
  const match = rawTone.toLowerCase().match(/^([a-g])(#|b|n)?(\d)?$/);
  if (!match) return null;
  const letter = match[1];
  const accChar = match[2];
  const octave = match[3] ? parseInt(match[3], 10) : 4;
  const pitch = (letter.charCodeAt(0) - 'c'.charCodeAt(0) + 7 * (octave - 4)) / 2;
  const accidental: AccidentalKind | undefined =
    accChar === '#' ? 'sharp' : accChar === 'b' ? 'flat' : accChar === 'n' ? 'natural' : undefined;
  return { pitch, accidental };
}

function attachLyrics(notes: VocalNote[], rawLyrics: string): void {
  const expanded = rawLyrics.replace(/:/g, ' ').split('-').join(' -').trim();
  if (!expanded) return;
  const syllables = expanded.split(/\s+/).filter(Boolean);

  let sylIdx = 0;
  for (const note of notes) {
    if (!note.isTie && sylIdx < syllables.length) {
      note.lyric = syllables[sylIdx];
      sylIdx += 1;
    }
  }
}
