import type { AccidentalKind, KeySignature } from './keys';

export interface CatalogEntry {
  id: string;
  file: string;
  title: string;
  artist: string;
  capo: string;
  key?: string;
  beatsPerMeasure: number;
  granularity: number;
  systems: number;
  hasGuitar: boolean;
  hasVocals: boolean;
  hasDuet: boolean;
  hasText: boolean;
}

export interface SongMetadata {
  /** Number of main beats per measure (e.g., 4 for 4/4, 6 for 6/8, 3 for 3/4). */
  beatsPerMeasure: number;
  /** Subdivisions per beat (e.g., 1, 2, or 4). Total slots per measure = beatsPerMeasure * granularity. */
  granularity: number;
  /** Raw capo string from file (e.g., "2", "-1", "2 (4 for chainsmokers)"). */
  capoRaw: string;
  /** Parsed numeric capo offset in semitones if available, otherwise null. */
  capoFret: number | null;
  /** Optional musical key signature for vocal tracks (e.g. G, D, Ab, Db, Em). */
  keySignature?: KeySignature;
  /** Optional song metadata defined directly inside the .txt header. */
  title?: string;
  artist?: string;
  bpm?: number;
  /** Reusable chord definitions declared in the header via `@Name = frets`. */
  chords: Record<string, ChordVoicing>;
}

export interface ChordVoicing {
  /** Optional chord name (e.g., "G", "Em7", "Cadd9", "D/F#"). */
  name?: string;
  /**
   * 6 string entries from string 1 (Low E, index 0) to string 6 (High e, index 5).
   * - null means unchanged / omitted ('.')
   * - 'X' means muted string
   * - '0'..'15' means fret number (hex a-f normalized to 10-15)
   */
  frets: (string | null)[];
}

export type GuitarEvent =
  | { kind: 'pluck'; string: number }
  | { kind: 'fret'; string: number; fret: string }
  | { kind: 'strum'; fromString: number; toString: number; style: 'normal' | 'soft' }
  | { kind: 'mute'; string: number }
  | { kind: 'tap'; string: number };

export interface GuitarSlot {
  /** 0-based subdivision slot index within the measure (may be fractional e.g. 6.5 for '+' grace notes). */
  position: number;
  /** Optional chord diagram / fingering change placed just ahead of this slot. */
  chord?: ChordVoicing;
  /** Simultaneous events played at this slot. */
  events: GuitarEvent[];
}

export interface VocalNote {
  /** 0-based subdivision slot index where the note starts. */
  startSlot: number;
  /** Duration measured in subdivision slots (divide by granularity for beats). */
  durationSlots: number;
  /**
   * Diatonic staff position where:
   * - 0.0 = C4 (middle C, ledger line below treble staff)
   * - 1.0 = E4 (bottom line of treble staff)
   * - 5.0 = F5 (top line of treble staff)
   * null when `isTie` is true (sustains previous note's pitch).
   */
  pitch: number | null;
  /** Optional inline accidental override ('sharp', 'flat', 'natural') e.g. f#5(3), bb(4), fn(5). */
  accidental?: AccidentalKind;
  /** True for '-' continuation/tie notes. */
  isTie: boolean;
  /** Optional aligned lyric syllable. */
  lyric?: string;
}

export interface Measure {
  index: number;
  guitar?: GuitarSlot[];
  vocals1?: VocalNote[];
  vocals2?: VocalNote[];
  text?: string;
}

export interface ToneRange {
  min: number;
  max: number;
}

export type TrackKey = 'g' | 'v' | 'l' | 'v2' | 'l2' | 't';

export interface SystemTrackSource {
  /** 1-based line number in rawText for this track line. */
  lineNum: number;
  /** Original track prefix before '=' (e.g., 'g', 'v', 'v1', 'l', 'l1', 'v2', 'l2', 't'). */
  rawKey: string;
}

export interface SystemLine {
  index: number;
  /** Optional rehearsal / section label parsed from the line after '_' or '[Section]'. */
  sectionLabel?: string;
  /** Active musical key signature for this system (supports mid-song modulations). */
  keySignature?: KeySignature;
  /** True when this system introduces a mid-song key change. */
  isKeyChange?: boolean;
  measures: Measure[];
  hasGuitar: boolean;
  hasVocals1: boolean;
  hasVocals2: boolean;
  hasText: boolean;
  vocal1Range?: ToneRange;
  vocal2Range?: ToneRange;
  /** Source line mapping for each track present in this system. */
  sourceLines?: Partial<Record<TrackKey, SystemTrackSource>>;
  /** Last 1-based line number belonging to this system in rawText. */
  lastSourceLine?: number;
}

export interface ParseWarning {
  line: number;
  message: string;
}

export interface ParsedSheet {
  title: string;
  artist?: string;
  metadata: SongMetadata;
  lines: SystemLine[];
  warnings: ParseWarning[];
  rawText: string;
}

export type ViewMode = 'scroll' | 'pages';
