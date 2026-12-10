import { formatSectionLabel } from './sheetParser';

interface ParsedRawBlock {
  sectionLabel?: string;
  keyChange?: string;
  tracks: { key: string; value: string }[];
}

interface RawVocalItem {
  raw: string;
  startSlot: number;
  isTie: boolean;
}

/**
 * Losslessly reformat any GuitarSheet .txt source into the modern readable format:
 *   - Extracts repeated inline chords `[(G)320033]` into aligned header `@G = 320033` definitions
 *   - Converts `_Section` markers into `[Section]` headings and separates systems with blank lines
 *   - Uses `:` as a consistent beat divider across guitar, vocal, and lyric tracks
 *   - Vertically aligns `=` prefixes, `:` beat dividers, and `|` measure bars across all tracks in each system
 *
 * Semantically lossless: `parseSheet(formatSheetSource(raw))` produces the exact same musical data.
 */
export function formatSheetSource(rawText: string): string {
  const normalized = rawText.replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');

  const headerFields: { key: string; value: string }[] = [];
  const existingChords = new Map<string, string>();
  let beatsPerMeasure = 4;
  let granularity = 2;

  const blocks: ParsedRawBlock[] = [];
  let currentBlock: ParsedRawBlock | null = null;
  let pendingKeyChange: string | undefined;
  let inHeader = true;

  const flushBlock = () => {
    if (currentBlock && (currentBlock.tracks.length > 0 || currentBlock.sectionLabel)) {
      blocks.push(currentBlock);
    }
    currentBlock = null;
  };

  const ensureBlock = (): ParsedRawBlock => {
    if (!currentBlock) {
      currentBlock = { tracks: [], keyChange: pendingKeyChange };
      pendingKeyChange = undefined;
    }
    return currentBlock;
  };

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      if (!inHeader && currentBlock && currentBlock.tracks.length > 0) {
        flushBlock();
      }
      continue;
    }

    if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
      continue;
    }

    if (trimmed.startsWith('@') && trimmed.includes('=')) {
      const eq = trimmed.indexOf('=');
      const name = trimmed.slice(1, eq).trim();
      const frets = trimmed.slice(eq + 1).replace(/\s+/g, '');
      if (name && frets) existingChords.set(name, frets);
      continue;
    }

    if (trimmed.startsWith('_')) {
      inHeader = false;
      flushBlock();
      const label = trimmed.slice(1).trim();
      currentBlock = {
        sectionLabel: label ? formatSectionLabel(label) : undefined,
        keyChange: pendingKeyChange,
        tracks: [],
      };
      pendingKeyChange = undefined;
      continue;
    }

    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (sectionMatch && !trimmed.includes('=')) {
      inHeader = false;
      flushBlock();
      currentBlock = {
        sectionLabel: formatSectionLabel(sectionMatch[1].trim()),
        keyChange: pendingKeyChange,
        tracks: [],
      };
      pendingKeyChange = undefined;
      continue;
    }

    if (/^-{3,}$/.test(trimmed)) {
      inHeader = false;
      flushBlock();
      continue;
    }

    const eq = trimmed.indexOf('=');
    if (eq > 0 && trimmed.slice(0, eq).trim().toLowerCase() === 'key') {
      const val = trimmed.slice(eq + 1).trim();
      if (inHeader) {
        headerFields.push({ key: 'key', value: val });
      } else if (currentBlock && currentBlock.tracks.length === 0) {
        currentBlock.keyChange = val;
      } else {
        flushBlock();
        pendingKeyChange = val;
      }
      continue;
    }

    if (inHeader && eq > 0) {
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
        if (key === 'n') beatsPerMeasure = Number(val) || 4;
        if (isHeaderGranularity) granularity = Number(val) || 2;
        headerFields.push({ key, value: val });
        continue;
      }
      inHeader = false;
    }

    if (eq === -1) {
      const b = ensureBlock();
      if (!b.sectionLabel && b.tracks.length === 0) {
        b.sectionLabel = formatSectionLabel(trimmed);
      }
      continue;
    }

    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const value = trimmed.slice(eq + 1).trim();
    ensureBlock().tracks.push({ key, value });
  }

  flushBlock();

  // 1. Collect inline chord voicings and pick the canonical voicing per chord name
  const voicingCounts = new Map<string, Map<string, number>>();
  const inlineChordRegex = /\[\(([^()]+)\)([^\]]+)\]/g;

  for (const block of blocks) {
    for (const track of block.tracks) {
      if (track.key !== 'g') continue;
      let match: RegExpExecArray | null;
      inlineChordRegex.lastIndex = 0;
      while ((match = inlineChordRegex.exec(track.value)) !== null) {
        const name = match[1].trim();
        const frets = match[2].replace(/\s+/g, '');
        if (!name || !frets || /[=\[\]]/.test(name)) continue;
        if (/^\?+$/.test(name)) continue;

        let byFret = voicingCounts.get(name);
        if (!byFret) {
          byFret = new Map();
          voicingCounts.set(name, byFret);
        }
        byFret.set(frets, (byFret.get(frets) ?? 0) + 1);
      }
    }
  }

  const canonicalChords = new Map<string, string>(existingChords);
  for (const [name, byFret] of voicingCounts.entries()) {
    if (canonicalChords.has(name)) continue;
    let bestFrets = '';
    let bestCount = -1;
    for (const [frets, count] of byFret.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestFrets = frets;
      }
    }
    if (bestFrets) {
      canonicalChords.set(name, bestFrets);
    }
  }

  // 2. Build clean output
  const out: string[] = [];

  for (const f of headerFields) {
    out.push(`${f.key}=${f.value}`);
  }

  if (canonicalChords.size > 0) {
    out.push('');
    out.push('# Chord definitions (Low E -> High e)');
    const maxNameLen = Math.max(...Array.from(canonicalChords.keys()).map((k) => k.length));
    for (const [name, frets] of canonicalChords.entries()) {
      out.push(`@${name.padEnd(maxNameLen)} = ${frets}`);
    }
  }

  const step = Math.max(1, Math.round(granularity));
  const defaultBeats = Math.max(1, Math.round(beatsPerMeasure));

  // 3. Emit formatted systems with vertically aligned '=', ':' beats, and '|' measure dividers
  for (const block of blocks) {
    out.push('');
    if (block.sectionLabel) {
      out.push(`[${block.sectionLabel}]`);
    }
    if (block.keyChange) {
      out.push(`key=${block.keyChange}`);
    }

    if (block.tracks.length === 0) continue;

    const maxKeyLen = Math.max(...block.tracks.map((t) => t.key.length));

    // Pre-extract vocal note timings per voice so paired lyrics land on the exact matching beat
    const vocal1NotesByMeasure = new Map<number, RawVocalItem[]>();
    const vocal2NotesByMeasure = new Map<number, RawVocalItem[]>();

    for (const track of block.tracks) {
      if (track.key === 'v' || track.key === 'v1') {
        track.value.split('|').forEach((m, idx) => {
          vocal1NotesByMeasure.set(idx, extractVocalItems(m));
        });
      } else if (track.key === 'v2') {
        track.value.split('|').forEach((m, idx) => {
          vocal2NotesByMeasure.set(idx, extractVocalItems(m));
        });
      }
    }

    // Represent every track's measures either as beat-bucket arrays (for g, v*, l*) or raw text (for t)
    interface StructuredRow {
      key: string;
      beatAligned: boolean;
      measureCount: number;
      /** For beatAligned rows: map of measureIdx -> array of beat strings. */
      measureBeats: (string[] | null)[];
      /** For non-beatAligned rows (e.g. `t=`): plain trimmed string per measure. */
      plainMeasures: string[];
    }

    const rows: StructuredRow[] = block.tracks.map((track) => {
      const rawMeasures = track.value.split('|');

      if (track.key === 'g') {
        return {
          key: track.key,
          beatAligned: true,
          measureCount: rawMeasures.length,
          measureBeats: rawMeasures.map((m) => splitGuitarMeasureIntoBeats(m, canonicalChords, step)),
          plainMeasures: [],
        };
      }

      if (track.key === 'v' || track.key === 'v1') {
        return {
          key: track.key,
          beatAligned: true,
          measureCount: rawMeasures.length,
          measureBeats: rawMeasures.map((_, mIdx) =>
            splitVocalItemsIntoBeats(vocal1NotesByMeasure.get(mIdx) ?? [], step)
          ),
          plainMeasures: [],
        };
      }

      if (track.key === 'v2') {
        return {
          key: track.key,
          beatAligned: true,
          measureCount: rawMeasures.length,
          measureBeats: rawMeasures.map((_, mIdx) =>
            splitVocalItemsIntoBeats(vocal2NotesByMeasure.get(mIdx) ?? [], step)
          ),
          plainMeasures: [],
        };
      }

      if (track.key === 'l' || track.key === 'l1') {
        return {
          key: track.key,
          beatAligned: true,
          measureCount: rawMeasures.length,
          measureBeats: rawMeasures.map((m, mIdx) =>
            splitLyricsIntoBeats(m, vocal1NotesByMeasure.get(mIdx) ?? [], step)
          ),
          plainMeasures: [],
        };
      }

      if (track.key === 'l2') {
        return {
          key: track.key,
          beatAligned: true,
          measureCount: rawMeasures.length,
          measureBeats: rawMeasures.map((m, mIdx) =>
            splitLyricsIntoBeats(m, vocal2NotesByMeasure.get(mIdx) ?? [], step)
          ),
          plainMeasures: [],
        };
      }

      return {
        key: track.key,
        beatAligned: false,
        measureCount: rawMeasures.length,
        measureBeats: [],
        plainMeasures: rawMeasures.map((m) => m.trim()),
      };
    });

    const maxMeasures = Math.max(...rows.map((r) => r.measureCount));

    // For each measure column, determine how many beats to show & max width per beat across tracks
    const measureBeatCount: number[] = new Array(maxMeasures).fill(0);
    const measureBeatWidths: number[][] = [];
    const measureTotalWidths: number[] = new Array(maxMeasures).fill(0);

    for (let m = 0; m < maxMeasures; m++) {
      let hasAnyBeatContent = false;
      let maxBeatIdx = -1;

      for (const row of rows) {
        if (!row.beatAligned || m >= row.measureCount) continue;
        const beats = row.measureBeats[m];
        if (!beats || beats.length === 0) continue;
        for (let b = 0; b < beats.length; b++) {
          if (beats[b]) {
            hasAnyBeatContent = true;
            if (b > maxBeatIdx) maxBeatIdx = b;
          }
        }
      }

      const numBeats = hasAnyBeatContent ? Math.max(defaultBeats, maxBeatIdx + 1) : 0;
      measureBeatCount[m] = numBeats;

      const widths = new Array<number>(numBeats).fill(0);
      for (const row of rows) {
        if (!row.beatAligned || m >= row.measureCount) continue;
        const beats = row.measureBeats[m];
        if (!beats) continue;
        for (let b = 0; b < numBeats; b++) {
          const text = beats[b] ?? '';
          if (text.length > widths[b]) widths[b] = text.length;
        }
      }
      measureBeatWidths.push(widths);

      // Compute full measure string width across both beat-aligned and plain (`t=`) rows
      const beatAlignedWidth =
        numBeats > 0 ? widths.reduce((sum, w) => sum + w, 0) + (numBeats - 1) * 3 : 0;
      let totalW = beatAlignedWidth;
      for (const row of rows) {
        if (!row.beatAligned && m < row.measureCount) {
          if (row.plainMeasures[m].length > totalW) {
            totalW = row.plainMeasures[m].length;
          }
        }
      }
      measureTotalWidths[m] = totalW;
    }

    // Assemble aligned rows
    for (const row of rows) {
      const cells: string[] = [];

      for (let m = 0; m < row.measureCount; m++) {
        const isLastMeasure = m === row.measureCount - 1;
        let cellStr = '';

        if (row.beatAligned) {
          const numBeats = measureBeatCount[m];
          const widths = measureBeatWidths[m];
          const beats = row.measureBeats[m] ?? [];
          const rowHasContentInMeasure = beats.some((b) => b.length > 0);

          if (numBeats > 0 && rowHasContentInMeasure) {
            const parts: string[] = [];
            for (let b = 0; b < numBeats; b++) {
              const rawB = beats[b] ?? '';
              const isLastBeatOfLine = isLastMeasure && b === numBeats - 1;
              parts.push(isLastBeatOfLine ? rawB : rawB.padEnd(widths[b]));
            }
            cellStr = parts.join(' : ');
          } else {
            cellStr = '';
          }
        } else {
          cellStr = row.plainMeasures[m] ?? '';
        }

        cells.push(isLastMeasure ? cellStr.trimEnd() : cellStr.padEnd(measureTotalWidths[m]));
      }

      const joined = cells.join(' | ').trimEnd();
      out.push(`${row.key.padEnd(maxKeyLen)} = ${joined}`);
    }
  }

  return out.join('\n').trimEnd() + '\n';
}

function splitGuitarMeasureIntoBeats(
  rawMeasure: string,
  canonicalChords: Map<string, string>,
  step: number
): string[] {
  const cleaned = rawMeasure.replace(/\s+/g, '');
  if (!cleaned) return [];

  // Parse into exact slot-indexed entries (supports both legacy dashes and existing ':' beat dividers)
  interface BeatEntry {
    localSlot: number;
    isGrace: boolean;
    text: string;
  }

  const byBeat = new Map<number, BeatEntry[]>();
  const beatChunks = cleaned.split(':');

  for (let chunkIdx = 0; chunkIdx < beatChunks.length; chunkIdx++) {
    const chunk = beatChunks[chunkIdx];
    if (!chunk) continue;

    let gridIndex = chunkIdx * step;
    const tokens = chunk.split('-');

    for (const rawTok of tokens) {
      const formatted = formatSingleGuitarToken(rawTok, canonicalChords);
      const isGrace = rawTok.startsWith('+') || (rawTok.includes(']+') && rawTok.startsWith('['));
      const pos = isGrace ? Math.max(0, gridIndex - 0.5) : gridIndex;

      if (formatted) {
        const beatIdx = Math.floor(pos / step);
        const localSlot = pos - beatIdx * step;
        let list = byBeat.get(beatIdx);
        if (!list) {
          list = [];
          byBeat.set(beatIdx, list);
        }
        list.push({ localSlot, isGrace, text: formatted });
      }

      if (!isGrace) {
        gridIndex += 1;
      }
    }
  }

  if (byBeat.size === 0) return [];
  const maxBeat = Math.max(...Array.from(byBeat.keys()));
  const result: string[] = [];

  for (let b = 0; b <= maxBeat; b++) {
    const entries = byBeat.get(b);
    if (!entries || entries.length === 0) {
      result.push('');
      continue;
    }

    // Reconstruct minimal dash-separated subdivision string inside beat b
    const maxLocalInt = Math.max(
      ...entries.map((e) => (e.isGrace ? Math.floor(e.localSlot) : Math.round(e.localSlot)))
    );
    const slotTexts = new Array<string>(maxLocalInt + 1).fill('');
    const graceAfter = new Map<number, string[]>();

    for (const entry of entries) {
      if (entry.isGrace) {
        const anchor = Math.floor(entry.localSlot);
        const arr = graceAfter.get(anchor) ?? [];
        arr.push(entry.text);
        graceAfter.set(anchor, arr);
      } else {
        slotTexts[Math.round(entry.localSlot)] = entry.text;
      }
    }

    const parts: string[] = [];
    for (let s = 0; s < slotTexts.length; s++) {
      parts.push(slotTexts[s]);
      const graces = graceAfter.get(s);
      if (graces) {
        for (const g of graces) parts.push(g);
      }
    }

    result.push(parts.join('-'));
  }

  return result;
}

function formatSingleGuitarToken(
  rawTok: string,
  canonicalChords: Map<string, string>
): string {
  if (!rawTok) return '';
  if (!rawTok.startsWith('[')) return rawTok;

  const close = rawTok.indexOf(']');
  if (close === -1) return rawTok;

  const inner = rawTok.slice(1, close);
  const rest = rawTok.slice(close + 1);

  let chordBracket = `[${inner}]`;
  if (inner.includes('(') && inner.includes(')')) {
    const openP = inner.indexOf('(');
    const closeP = inner.indexOf(')');
    const name = inner.slice(openP + 1, closeP).trim();
    const frets = inner.slice(closeP + 1);
    if (name && canonicalChords.get(name) === frets) {
      chordBracket = `[${name}]`;
    }
  }

  return rest ? `${chordBracket} ${rest}` : chordBracket;
}

function extractVocalItems(rawMeasure: string): RawVocalItem[] {
  const cleaned = rawMeasure.replace(/[:\s]+/g, '');
  if (!cleaned) return [];

  const byStart = new Map<number, RawVocalItem>();
  const parts = cleaned.split(')');

  for (const part of parts) {
    if (!part) continue;
    const openParen = part.indexOf('(');
    if (openParen === -1) continue;

    const rawTone = part.slice(0, openParen).trim();
    const posStr = part.slice(openParen + 1).trim();
    if (!rawTone || !posStr) continue;

    const startRaw = parseFloat(posStr.split(',')[0]);
    if (!Number.isFinite(startRaw)) continue;

    const startSlot = startRaw - 1;
    byStart.set(startSlot, {
      raw: `${rawTone}(${posStr})`,
      startSlot,
      isTie: rawTone === '-' || rawTone === '_',
    });
  }

  return Array.from(byStart.values()).sort((a, b) => a.startSlot - b.startSlot);
}

function splitVocalItemsIntoBeats(items: RawVocalItem[], step: number): string[] {
  if (items.length === 0) return [];
  const maxBeat = Math.max(...items.map((item) => Math.max(0, Math.floor(item.startSlot / step))));
  const buckets: string[][] = Array.from({ length: maxBeat + 1 }, () => []);

  for (const item of items) {
    const b = Math.max(0, Math.floor(item.startSlot / step));
    buckets[b].push(item.raw);
  }

  return buckets.map((list) => list.join(' '));
}

function splitLyricsIntoBeats(
  rawLyrics: string,
  vocalItems: RawVocalItem[],
  step: number
): string[] {
  const expanded = rawLyrics.replace(/:/g, ' ').split('-').join(' -').trim();
  if (!expanded) return [];

  const syllables = expanded.split(/\s+/).filter(Boolean);
  const nonTieNotes = vocalItems.filter((n) => !n.isTie);

  if (nonTieNotes.length === 0) {
    return [rawLyrics.replace(/:/g, ' ').trim()];
  }

  const maxBeat = Math.max(
    ...nonTieNotes.map((n) => Math.max(0, Math.floor(n.startSlot / step)))
  );
  const buckets: string[][] = Array.from({ length: maxBeat + 1 }, () => []);

  syllables.forEach((syl, idx) => {
    const note = nonTieNotes[idx];
    const b = note ? Math.max(0, Math.floor(note.startSlot / step)) : maxBeat;
    buckets[b].push(syl);
  });

  return buckets.map((list) => {
    let out = '';
    for (const syl of list) {
      if (!out) {
        out = syl;
      } else if (syl.startsWith('-')) {
        out += syl;
      } else {
        out += ' ' + syl;
      }
    }
    return out;
  });
}
