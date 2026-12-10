export type AccidentalKind = 'sharp' | 'flat' | 'natural';

export interface KeySignature {
  /** Normalized display name (e.g. "C", "G", "Ab", "Db", "F#", "Em"). */
  name: string;
  /** Major equivalent tonic name (e.g. "G" for "Em"). */
  majorName: string;
  /** Type of accidentals in the signature. */
  type: 'sharp' | 'flat' | 'none';
  /** Number of sharps or flats (0..7). */
  count: number;
  /** Display summary like "4♭", "2♯", or "natural". */
  shortLabel: string;
  /** Pitch-class semitone (C=0 .. B=11) of the major tonic. */
  majorTonicSemitone: number;
  /** Semitone offset (-1, 0, +1) per diatonic letter 'a'..'g'. */
  accidentals: Record<string, -1 | 0 | 1>;
  /** Exact treble-clef staff-line positions for rendering the signature glyphs. */
  staffPositions: number[];
}

// Standard treble-clef key-signature placement (where 1.0 = E4 bottom line, 5.0 = F5 top line)
const SHARP_LETTERS = ['f', 'c', 'g', 'd', 'a', 'e', 'b'];
const SHARP_STAFF_POS = [5.0, 3.5, 5.5, 4.0, 2.5, 4.5, 3.0];

const FLAT_LETTERS = ['b', 'e', 'a', 'd', 'g', 'c', 'f'];
const FLAT_STAFF_POS = [3.0, 4.5, 2.5, 4.0, 2.0, 3.5, 1.5];

interface KeySpec {
  majorName: string;
  type: 'sharp' | 'flat' | 'none';
  count: number;
  majorTonicSemitone: number;
}

const MAJOR_SPECS: Record<string, KeySpec> = {
  c: { majorName: 'C', type: 'none', count: 0, majorTonicSemitone: 0 },
  g: { majorName: 'G', type: 'sharp', count: 1, majorTonicSemitone: 7 },
  d: { majorName: 'D', type: 'sharp', count: 2, majorTonicSemitone: 2 },
  a: { majorName: 'A', type: 'sharp', count: 3, majorTonicSemitone: 9 },
  e: { majorName: 'E', type: 'sharp', count: 4, majorTonicSemitone: 4 },
  b: { majorName: 'B', type: 'sharp', count: 5, majorTonicSemitone: 11 },
  'f#': { majorName: 'F#', type: 'sharp', count: 6, majorTonicSemitone: 6 },
  'c#': { majorName: 'C#', type: 'sharp', count: 7, majorTonicSemitone: 1 },
  f: { majorName: 'F', type: 'flat', count: 1, majorTonicSemitone: 5 },
  bb: { majorName: 'Bb', type: 'flat', count: 2, majorTonicSemitone: 10 },
  eb: { majorName: 'Eb', type: 'flat', count: 3, majorTonicSemitone: 3 },
  ab: { majorName: 'Ab', type: 'flat', count: 4, majorTonicSemitone: 8 },
  db: { majorName: 'Db', type: 'flat', count: 5, majorTonicSemitone: 1 },
  gb: { majorName: 'Gb', type: 'flat', count: 6, majorTonicSemitone: 6 },
  cb: { majorName: 'Cb', type: 'flat', count: 7, majorTonicSemitone: 11 },
};

// Relative minor keys map to their relative major's key signature
const MINOR_TO_MAJOR: Record<string, string> = {
  am: 'c',
  em: 'g',
  bm: 'd',
  'f#m': 'a',
  'c#m': 'e',
  'g#m': 'b',
  'd#m': 'f#',
  'a#m': 'c#',
  dm: 'f',
  gm: 'bb',
  cm: 'eb',
  fm: 'ab',
  bbm: 'db',
  ebm: 'gb',
  abm: 'cb',
};

export const KEY_C: KeySignature = buildKeySignature('C', MAJOR_SPECS.c);

export function resolveKeySignature(raw?: string): KeySignature | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b')
    .replace(/\s*(major|maj)$/i, '')
    .replace(/\s*(minor|min)$/i, 'm');

  const lower = cleaned.toLowerCase();
  if (MAJOR_SPECS[lower]) {
    const spec = MAJOR_SPECS[lower];
    return buildKeySignature(spec.majorName, spec);
  }
  if (MINOR_TO_MAJOR[lower]) {
    const majorKey = MINOR_TO_MAJOR[lower];
    const spec = MAJOR_SPECS[majorKey];
    const display = cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase();
    return buildKeySignature(display, spec);
  }
  return null;
}

export function formatKeyDisplay(name: string): string {
  return name.replace('#', '♯').replace(/(^[A-G])b/, '$1♭');
}

function buildKeySignature(displayName: string, spec: KeySpec): KeySignature {
  const accidentals: Record<string, -1 | 0 | 1> = {
    a: 0,
    b: 0,
    c: 0,
    d: 0,
    e: 0,
    f: 0,
    g: 0,
  };

  let staffPositions: number[] = [];
  if (spec.type === 'sharp') {
    for (let i = 0; i < spec.count; i++) {
      accidentals[SHARP_LETTERS[i]] = 1;
    }
    staffPositions = SHARP_STAFF_POS.slice(0, spec.count);
  } else if (spec.type === 'flat') {
    for (let i = 0; i < spec.count; i++) {
      accidentals[FLAT_LETTERS[i]] = -1;
    }
    staffPositions = FLAT_STAFF_POS.slice(0, spec.count);
  }

  const shortLabel =
    spec.count === 0 ? 'natural' : `${spec.count}${spec.type === 'sharp' ? '♯' : '♭'}`;

  return {
    name: displayName,
    majorName: spec.majorName,
    type: spec.type,
    count: spec.count,
    shortLabel,
    majorTonicSemitone: spec.majorTonicSemitone,
    accidentals,
    staffPositions,
  };
}
