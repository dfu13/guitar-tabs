import type { ChordVoicing, ParsedSheet, SystemLine, TrackKey } from '../model/types';

export const TRACK_ORDER: TrackKey[] = ['g', 'v', 'l', 'v2', 'l2', 't'];

export const TRACK_META: Record<
  TrackKey,
  { label: string; shortKey: string; placeholder: string; accentClass: string }
> = {
  g: {
    label: 'Guitar',
    shortKey: 'g',
    placeholder: 'e.g. [G] 1 : 3>6-6>3 : -6>3 : 3>6-6>3',
    accentClass: 'track-guitar',
  },
  v: {
    label: 'Vocals',
    shortKey: 'v',
    placeholder: 'e.g. d(1,2) : e(3) d(4) : f(5,6) : e(7,8)',
    accentClass: 'track-vocal1',
  },
  l: {
    label: 'Lyrics',
    shortKey: 'l',
    placeholder: 'e.g. Rom-e : -o : take : me',
    accentClass: 'track-lyric',
  },
  v2: {
    label: 'Vocals 2',
    shortKey: 'v2',
    placeholder: 'e.g. g(1,2) : a5(3,4) : b5(5,6) : a5(7,8)',
    accentClass: 'track-vocal2',
  },
  l2: {
    label: 'Lyrics 2',
    shortKey: 'l2',
    placeholder: 'e.g. harm : -o-ny : line : two',
    accentClass: 'track-lyric',
  },
  t: {
    label: 'Notes / Text',
    shortKey: 't',
    placeholder: 'e.g. Softly fingerpicked / lyric cue',
    accentClass: 'track-text',
  },
};

/**
 * Extract the raw measure text for every track present in `system` at `measureIndex`.
 */
export function extractMeasureTracks(
  rawText: string,
  system: SystemLine,
  measureIndex: number
): Partial<Record<TrackKey, string>> {
  const result: Partial<Record<TrackKey, string>> = {};
  const sourceLines = system.sourceLines;
  if (!sourceLines) return result;

  const rawLines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

  for (const key of TRACK_ORDER) {
    const info = sourceLines[key];
    if (!info) continue;
    const rawLine = rawLines[info.lineNum - 1];
    if (rawLine === undefined) continue;
    const eq = rawLine.indexOf('=');
    if (eq === -1) continue;
    const parts = rawLine.slice(eq + 1).split('|');
    const slice = parts[measureIndex] ?? '';
    result[key] = slice.trim();
  }

  return result;
}

/**
 * Surgically patch a single measure's track slices inside `rawText`, preserving
 * all headers, comments, chord definitions, and other measures untouched.
 */
export function patchMeasureTracks(
  rawText: string,
  system: SystemLine,
  measureIndex: number,
  updates: Partial<Record<TrackKey, string>>
): string {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalized.split('\n');
  const sourceLines = system.sourceLines ?? {};
  const measureCount = Math.max(system.measures.length, measureIndex + 1);

  const newTracksToInsert: { key: TrackKey; value: string }[] = [];

  for (const key of TRACK_ORDER) {
    if (!(key in updates)) continue;
    const nextValue = (updates[key] ?? '').replace(/\|/g, ' ').trim();
    const info = sourceLines[key];

    if (info && info.lineNum >= 1 && info.lineNum <= rawLines.length) {
      const lineIdx = info.lineNum - 1;
      const rawLine = rawLines[lineIdx];
      const eq = rawLine.indexOf('=');
      if (eq === -1) continue;

      const prefix = rawLine.slice(0, eq + 1);
      const parts = rawLine.slice(eq + 1).split('|');
      while (parts.length <= measureIndex) {
        parts.push('');
      }
      parts[measureIndex] = nextValue;

      const rebuilt = parts.map((p) => p.trim()).join(' | ');
      rawLines[lineIdx] = `${prefix} ${rebuilt}`.trimEnd();
    } else if (nextValue !== undefined) {
      newTracksToInsert.push({ key, value: nextValue });
    }
  }

  if (newTracksToInsert.length > 0) {
    // Insert any newly added tracks right after the system's last existing source line
    const anchorLine = system.lastSourceLine ?? rawLines.length;
    const insertIdx = Math.min(rawLines.length, Math.max(0, anchorLine));
    const insertedLines = newTracksToInsert.map(({ key, value }) => {
      const parts = Array.from({ length: measureCount }, (_, i) => (i === measureIndex ? value : ''));
      const rebuilt = parts.join(' | ');
      return `${key} = ${rebuilt}`.trimEnd();
    });
    rawLines.splice(insertIdx, 0, ...insertedLines);
  }

  return rawLines.join('\n');
}

/**
 * Compute 1-based global measure number across the entire sheet.
 */
export function getMeasureGlobalNumber(
  sheet: ParsedSheet,
  systemIndex: number,
  measureIndex: number
): number {
  let num = 1;
  for (let s = 0; s < sheet.lines.length; s++) {
    if (s === systemIndex) return num + measureIndex;
    num += sheet.lines[s].measures.length;
  }
  return num;
}

/**
 * Return the step neighbor `(systemIndex, measureIndex)` when navigating prev (-1) or next (+1).
 */
export function getAdjacentMeasure(
  sheet: ParsedSheet,
  systemIndex: number,
  measureIndex: number,
  delta: -1 | 1
): { systemIndex: number; measureIndex: number } | null {
  const flat: { systemIndex: number; measureIndex: number }[] = [];
  for (const sys of sheet.lines) {
    for (let m = 0; m < sys.measures.length; m++) {
      flat.push({ systemIndex: sys.index, measureIndex: m });
    }
  }
  const idx = flat.findIndex(
    (item) => item.systemIndex === systemIndex && item.measureIndex === measureIndex
  );
  if (idx === -1) return null;
  const next = flat[idx + delta];
  return next ?? null;
}

/**
 * Find the active guitar chord carrying into the start of `(systemIndex, measureIndex)`.
 */
export function getActiveChordBeforeMeasure(
  sheet: ParsedSheet,
  systemIndex: number,
  measureIndex: number
): ChordVoicing | null {
  let running: ChordVoicing | null = null;
  for (const sys of sheet.lines) {
    for (let m = 0; m < sys.measures.length; m++) {
      if (sys.index === systemIndex && m === measureIndex) {
        return running;
      }
      const guitar = sys.measures[m].guitar;
      if (!guitar) continue;
      for (const slot of guitar) {
        if (slot.chord) {
          if (!running) {
            running = { name: slot.chord.name, frets: [...slot.chord.frets] };
          } else {
            const isPartial = slot.chord.frets.some((f) => f === null);
            running = {
              name: slot.chord.name ?? running.name,
              frets: isPartial
                ? running.frets.map((prev, i) => slot.chord!.frets[i] ?? prev)
                : [...slot.chord.frets],
            };
          }
        }
      }
    }
  }
  return running;
}
