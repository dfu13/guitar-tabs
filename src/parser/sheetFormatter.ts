import { formatSectionLabel } from './sheetParser';

interface ParsedRawBlock {
  sectionLabel?: string;
  tracks: { key: string; value: string }[];
}

/**
 * Losslessly reformat any GuitarSheet .txt source into the modern readable format:
 *   - Extracts repeated inline chords `[(G)320033]` into aligned header `@G = 320033` definitions
 *   - Converts `_Section` markers into `[Section]` headings and separates systems with blank lines
 *   - Groups guitar beats with readable whitespace (`[G] 145-45 - 45-45 | [Em7] ...`)
 *   - Spaces vocal notes (`a5(1,6) c5(10) b5(11)`) and pads `|` measure bars
 *
 * Semantically lossless: `parseSheet(formatSheetSource(raw))` produces the exact same musical data.
 */
export function formatSheetSource(rawText: string): string {
  const normalized = rawText.replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');

  const headerFields: { key: string; value: string }[] = [];
  const existingChords = new Map<string, string>();
  let granularity = 2;

  const blocks: ParsedRawBlock[] = [];
  let currentBlock: ParsedRawBlock | null = null;
  let inHeader = true;

  const flushBlock = () => {
    if (currentBlock && (currentBlock.tracks.length > 0 || currentBlock.sectionLabel)) {
      blocks.push(currentBlock);
    }
    currentBlock = null;
  };

  const ensureBlock = (): ParsedRawBlock => {
    if (!currentBlock) currentBlock = { tracks: [] };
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
        tracks: [],
      };
      continue;
    }

    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (sectionMatch && !trimmed.includes('=')) {
      inHeader = false;
      flushBlock();
      currentBlock = {
        sectionLabel: formatSectionLabel(sectionMatch[1].trim()),
        tracks: [],
      };
      continue;
    }

    if (/^-{3,}$/.test(trimmed)) {
      inHeader = false;
      flushBlock();
      continue;
    }

    const eq = trimmed.indexOf('=');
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
        // Skip placeholder names like "?" or "??"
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

  // 3. Emit formatted systems with vertically aligned '=' prefixes and '|' measure dividers
  for (const block of blocks) {
    out.push('');
    if (block.sectionLabel) {
      out.push(`[${block.sectionLabel}]`);
    }

    if (block.tracks.length === 0) continue;

    const maxKeyLen = Math.max(...block.tracks.map((t) => t.key.length));
    const formattedRows = block.tracks.map((track) => {
      let cells: string[];
      if (track.key === 'g') {
        cells = track.value
          .split('|')
          .map((m) => formatGuitarMeasure(m, canonicalChords, granularity));
      } else if (track.key === 'v' || track.key === 'v1' || track.key === 'v2') {
        cells = track.value.split('|').map(formatVocalMeasure);
      } else if (track.key === 'l' || track.key === 'l1' || track.key === 'l2' || track.key === 't') {
        cells = track.value.split('|').map((m) => m.trim());
      } else {
        cells = [track.value];
      }
      return { key: track.key, cells };
    });

    // Determine max character width for each measure column across all tracks in this system
    const maxCols = Math.max(...formattedRows.map((r) => r.cells.length));
    const colWidths: number[] = new Array(maxCols).fill(0);
    for (const row of formattedRows) {
      row.cells.forEach((cell, colIdx) => {
        if (cell.length > colWidths[colIdx]) {
          colWidths[colIdx] = cell.length;
        }
      });
    }

    for (const row of formattedRows) {
      const paddedCells = row.cells.map((cell, colIdx) => {
        const isLastCell = colIdx === row.cells.length - 1;
        // Pad every cell that precedes a '|' divider so all '|' line up vertically; avoid trailing spaces at EOL
        return isLastCell ? cell : cell.padEnd(colWidths[colIdx]);
      });
      const joined = paddedCells.join(' | ').trimEnd();
      out.push(`${row.key.padEnd(maxKeyLen)} = ${joined}`);
    }
  }

  return out.join('\n').trimEnd() + '\n';
}

function formatGuitarMeasure(
  rawMeasure: string,
  canonicalChords: Map<string, string>,
  granularity: number
): string {
  const cleaned = rawMeasure.replace(/\s+/g, '');
  if (!cleaned) return '';

  const tokens = cleaned.split('-');
  const step = Math.max(1, Math.round(granularity));

  const formattedTokens = tokens.map((tok) => {
    if (!tok.startsWith('[')) return tok;
    const close = tok.indexOf(']');
    if (close === -1) return tok;

    const inner = tok.slice(1, close);
    const rest = tok.slice(close + 1);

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
  });

  // Group dashes gently by beat boundaries when granularity >= 2
  let result = '';
  let gridIndex = 0;

  for (let i = 0; i < formattedTokens.length; i++) {
    const tok = formattedTokens[i];
    const isGrace = tok.startsWith('+') || tok.includes('] +');

    if (i > 0) {
      const isBeatBoundary = step >= 2 && !isGrace && gridIndex > 0 && gridIndex % step === 0;
      result += isBeatBoundary ? ' - ' : '-';
    }

    result += tok;
    if (!isGrace) {
      gridIndex += 1;
    }
  }

  return result;
}

function formatVocalMeasure(rawMeasure: string): string {
  const cleaned = rawMeasure.replace(/\s+/g, '');
  if (!cleaned) return '';
  return cleaned.replace(/\)(?=.)/g, ') ');
}
