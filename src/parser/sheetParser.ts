import type {
  ChordVoicing,
  GuitarEvent,
  GuitarSlot,
  Measure,
  ParsedSheet,
  ParseWarning,
  SongMetadata,
  SystemLine,
  ToneRange,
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

/**
 * Parse a complete GuitarSheet .txt file into a structured, typed ParsedSheet model.
 * 100% backward-compatible with the legacy format while also extracting section headers
 * (e.g., "_Intro", "_Chorus") and surfacing non-fatal syntax warnings.
 */
export function parseSheet(
  rawText: string,
  title = 'Untitled Sheet',
  artist?: string
): ParsedSheet {
  const warnings: ParseWarning[] = [];
  const normalized = rawText.replace(/\r\n?/g, '\n');
  const blocks = normalized.split('_');

  const metadata = parseMetadata(blocks[0] ?? '', warnings);
  const lines: SystemLine[] = [];

  // Track approximate 1-based line number in raw text for helpful diagnostics.
  let lineOffset = (blocks[0] ?? '').split('\n').length;

  for (let b = 1; b < blocks.length; b++) {
    const rawBlock = blocks[b];
    const blockLines = rawBlock.split('\n');
    const system = parseSystemBlock(blockLines, lines.length, lineOffset, warnings);
    if (system) {
      lines.push(system);
    }
    lineOffset += blockLines.length - 1;
  }

  return {
    title,
    artist,
    metadata,
    lines,
    warnings,
    rawText,
  };
}

function parseMetadata(headerBlock: string, warnings: ParseWarning[]): SongMetadata {
  let beatsPerMeasure = 4;
  let granularity = 2;
  let capoRaw = '0';

  const headerLines = headerBlock.split('\n');
  headerLines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    const eq = trimmed.indexOf('=');
    if (eq === -1) return;

    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const val = trimmed.slice(eq + 1).trim();

    if (key === 'n') {
      const parsed = Number(val);
      if (Number.isFinite(parsed) && parsed > 0) {
        beatsPerMeasure = parsed;
      } else {
        warnings.push({ line: idx + 1, message: `Invalid beats per measure "n=${val}", defaulting to 4.` });
      }
    } else if (key === 'g') {
      const parsed = Number(val);
      if (Number.isFinite(parsed) && parsed > 0) {
        granularity = parsed;
      } else {
        warnings.push({ line: idx + 1, message: `Invalid granularity "g=${val}", defaulting to 2.` });
      }
    } else if (key === 'c') {
      capoRaw = val || '0';
    }
  });

  const capoMatch = capoRaw.match(/^-?\d+/);
  const capoFret = capoMatch ? parseInt(capoMatch[0], 10) : null;

  return { beatsPerMeasure, granularity, capoRaw, capoFret };
}

function parseSystemBlock(
  blockLines: string[],
  systemIndex: number,
  startLineNumber: number,
  warnings: ParseWarning[]
): SystemLine | null {
  let sectionLabel: string | undefined;
  const measures: Measure[] = [];

  const ensureMeasure = (idx: number): Measure => {
    while (measures.length <= idx) {
      measures.push({ index: measures.length });
    }
    return measures[idx];
  };

  // Pending lyrics to attach after all tracks in the block are read (in case l= appears before v=).
  const pendingLyrics1 = new Map<number, string>();
  const pendingLyrics2 = new Map<number, string>();

  blockLines.forEach((rawLine, offset) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    const eq = trimmed.indexOf('=');
    if (eq === -1) {
      // Non key=value line right after '_' is a section rehearsal header (e.g., "Intro", "Verse1", "Chorus").
      if (!sectionLabel) {
        sectionLabel = formatSectionLabel(trimmed);
      }
      return;
    }

    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const value = trimmed.slice(eq + 1).trim();
    const measureParts = value.split('|');

    measureParts.forEach((measureText, mIdx) => {
      const measure = ensureMeasure(mIdx);
      switch (key) {
        case 'g':
          measure.guitar = parseGuitarMeasure(measureText, startLineNumber + offset, warnings);
          break;
        case 'v':
        case 'v1':
          measure.vocals1 = parseVocalMeasure(measureText, startLineNumber + offset, warnings);
          break;
        case 'l':
        case 'l1':
          pendingLyrics1.set(mIdx, measureText);
          break;
        case 'v2':
          measure.vocals2 = parseVocalMeasure(measureText, startLineNumber + offset, warnings);
          break;
        case 'l2':
          pendingLyrics2.set(mIdx, measureText);
          break;
        case 't':
          measure.text = measureText.trim();
          break;
        default:
          warnings.push({
            line: startLineNumber + offset,
            message: `Unknown track key "${key}" ignored.`,
          });
      }
    });
  });

  // Attach lyrics to their corresponding vocal tracks.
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

  if (measures.length === 0 && !sectionLabel) {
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
    sectionLabel,
    measures,
    hasGuitar,
    hasVocals1,
    hasVocals2,
    hasText,
    vocal1Range: hasVocals1 ? normalizeVocalRange(minTone1, maxTone1) : undefined,
    vocal2Range: hasVocals2 ? normalizeVocalRange(minTone2, maxTone2) : undefined,
  };
}

function formatSectionLabel(raw: string): string {
  // Turn "Verse1" -> "Verse 1", "prechorus" -> "Pre-Chorus", keep custom labels legible.
  const cleaned = raw
    .replace(/([a-zA-Z])(\d+)$/, '$1 $2')
    .replace(/^prechorus$/i, 'Pre-Chorus');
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
 * Syntax:
 * - Slots separated by '-'
 * - Optional chord prefix: `[(ChordName)frets]` or `[()frets]` (6 chars, low E to high e; a-f = 10-15; '.' = unchanged)
 * - Optional '+' prefix: grace / off-grid half-step note at `currentSlot - 0.5` without advancing slot counter
 * - Events:
 *   - `1`..`6` = pluck string
 *   - `3>6` / `6>1` = strum arrow from start to end string
 *   - `5<6` / `1<3` = soft / return strum arrow
 *   - `5.1` or `(6.10)` = override fret circled on string
 *   - `x` or `(2.x)` = percussive slap / mute (defaults to string 1)
 *   - `y` or `(2.y)` = body tap / percussive box (defaults to string 1)
 */
export function parseGuitarMeasure(
  rawMeasure: string,
  lineNum: number,
  warnings: ParseWarning[]
): GuitarSlot[] {
  const cleaned = rawMeasure.replace(/\s+/g, '');
  if (!cleaned) return [];

  const tokens = cleaned.split('-');
  const slots: GuitarSlot[] = [];
  let gridIndex = 0;

  for (const rawToken of tokens) {
    let token = rawToken;
    let chord: ChordVoicing | undefined;

    // 1. Extract optional chord diagram prefix: [(Name)frets]
    if (token.startsWith('[')) {
      const closeBracket = token.indexOf(']');
      if (closeBracket > 0) {
        const chordInner = token.slice(1, closeBracket);
        chord = parseChordVoicing(chordInner);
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

  return slots;
}

function parseChordVoicing(chordInner: string): ChordVoicing {
  let name: string | undefined;
  let fretStr = chordInner;

  if (chordInner.includes('(') && chordInner.includes(')')) {
    const openParen = chordInner.indexOf('(');
    const closeParen = chordInner.indexOf(')');
    if (closeParen > openParen) {
      const parsedName = chordInner.slice(openParen + 1, closeParen).trim();
      if (parsedName) name = parsedName;
      fretStr = chordInner.slice(closeParen + 1);
    }
  }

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

  return { name, frets };
}

function parseGuitarEvents(token: string): GuitarEvent[] {
  if (!token) return [];

  // Fast path for bare single-event 3-char tokens: "3>6", "5<6", "5.1"
  const bareEvent = tryParseCompoundExpression(token);
  if (bareEvent) {
    return [bareEvent];
  }

  // General tokenizer supporting concatenated digits, x/y, and parenthesized sub-expressions:
  // e.g. "145", "3(6.5)", "(5.11)(6.10)", "x(3>5)", "(1.8)(2.y)", "x45(6.2)"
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
  // Strum arrow: "1>6" or "6>1"
  const strumMatch = expr.match(/^([1-6])([><])([1-6])$/);
  if (strumMatch) {
    return {
      kind: 'strum',
      fromString: parseInt(strumMatch[1], 10),
      toString: parseInt(strumMatch[3], 10),
      style: strumMatch[2] === '>' ? 'normal' : 'soft',
    };
  }

  // Fret override or positioned percussion: "5.1", "6.10", "2.x", "2.y"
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
 *
 * Note pitch convention preserved from the original engine:
 * `staffPos = ((letterCode - 'c') + 7 * (octave - 4)) / 2`
 * where default octave = 4. Thus:
 *   c4 = 0.0 (Middle C), d4 = 0.5, e4 = 1.0 (bottom treble line),
 *   f4 = 1.5, g4 = 2.0, a5 = 2.5, b5 = 3.0, c5 = 3.5, d5 = 4.0,
 *   e5 = 4.5, f5 = 5.0 (top treble line), g5 = 5.5, a6 = 6.0, b6 = 6.5.
 */
export function parseVocalMeasure(
  rawMeasure: string,
  lineNum: number,
  warnings: ParseWarning[]
): VocalNote[] {
  const cleaned = rawMeasure.replace(/\s+/g, '');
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

    if (!isTie) {
      const parsedPitch = parseVocalPitch(rawTone);
      if (parsedPitch === null) {
        warnings.push({ line: lineNum, message: `Unrecognized vocal pitch "${rawTone}".` });
        continue;
      }
      pitch = parsedPitch;
    }

    const startSlot = startRaw - 1;
    noteMap.set(startSlot, {
      startSlot,
      durationSlots,
      pitch,
      isTie,
    });
  }

  // Always return sorted by numeric startSlot (fixes JS object-key ordering bug on fractional slots!).
  return Array.from(noteMap.values()).sort((a, b) => a.startSlot - b.startSlot);
}

/**
 * Convert legacy vocal pitch string (e.g., "e", "a5", "g3", "c5") to staff-line coordinate.
 */
export function parseVocalPitch(rawTone: string): number | null {
  const match = rawTone.toLowerCase().match(/^([a-g])(\d)?$/);
  if (!match) return null;
  const letter = match[1];
  const octave = match[2] ? parseInt(match[2], 10) : 4;
  return (letter.charCodeAt(0) - 'c'.charCodeAt(0) + 7 * (octave - 4)) / 2;
}

/**
 * Split hyphenated lyrics ("fo-o-or" -> ["fo", "-o", "-or"]) and attach to non-tie vocal notes in order.
 */
function attachLyrics(notes: VocalNote[], rawLyrics: string): void {
  const expanded = rawLyrics.split('-').join(' -').trim();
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
