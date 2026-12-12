import type { AccidentalKind, KeySignature } from '../model/keys';
import { formatKeyDisplay } from '../model/keys';
import type {
  ChordVoicing,
  GuitarEvent,
  Measure,
  ParsedSheet,
  SongMetadata,
  SystemLine,
  ToneRange,
  VocalNote,
} from '../model/types';
import { FIRST_GUITAR_STRING, FIRST_VOCAL_LINE, LAST_GUITAR_STRING, LAST_VOCAL_LINE } from '../parser/sheetParser';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface RenderOptions {
  /** Logical SVG width of a system. */
  systemWidth?: number;
  /** Show subtle beat tick marks along the guitar staff. */
  showBeatGrid?: boolean;
  /** Show measure numbers at the start of each system. */
  showMeasureNumbers?: boolean;
  /** Callback when user clicks the hover play button on a measure. */
  onMeasurePlay?: (systemIndex: number, measureIndex: number) => void;
  /** Callback when user clicks a measure body outside its play button. */
  onMeasureEdit?: (systemIndex: number, measureIndex: number) => void;
  /** Legacy click callback fallback. */
  onMeasureClick?: (systemIndex: number, measureIndex: number) => void;
}

export interface RenderedSystem {
  systemIndex: number;
  svg: SVGSVGElement;
  height: number;
  width: number;
  /** Measure bounding geometry for audio playhead synchronization. */
  measureLayouts: MeasureLayout[];
}

export interface MeasureLayout {
  systemIndex: number;
  measureIndex: number;
  x: number;
  width: number;
  topY: number;
  bottomY: number;
  totalSlots: number;
}

interface VoiceTieState {
  prevPitch: number | null;
  prevX: number | null;
  prevSystemIndex: number;
}

const DEFAULT_SYSTEM_WIDTH = 940;
const BASE_LEFT_MARGIN = 36;
const KEY_SIG_GLYPH_STEP = 7.2;
const RIGHT_MARGIN = 14;

const SECTION_HEADER_HEIGHT = 32;
const TEXT_TRACK_HEIGHT = 22;

const GUITAR_STRING_GAP = 12;
const GUITAR_TOP_PAD = 12;
const GUITAR_CHORD_ROW = 26;
const GUITAR_STAFF_SPAN = (LAST_GUITAR_STRING - FIRST_GUITAR_STRING) * GUITAR_STRING_GAP; // 60px
const GUITAR_TRACK_HEIGHT = GUITAR_TOP_PAD + GUITAR_STAFF_SPAN + GUITAR_CHORD_ROW; // 98px

const VOCAL_LINE_GAP = 8; // 8px between adjacent treble staff lines (4px per diatonic step)
const VOCAL_TOP_PAD = 24; // headroom for upward stems & high notes
const VOCAL_LYRIC_ROW = 24;
const TRACK_SPACING = 10;

const STRING_LABELS = ['e', 'B', 'G', 'D', 'A', 'E']; // top (string 6) to bottom (string 1)

// Standard musical durations in beats, descending, for clean rhythmic decomposition
const STANDARD_DURATIONS = [4, 3, 2, 1.5, 1, 0.75, 0.5, 0.375, 0.25, 0.125];

/**
 * Render an entire ParsedSheet into an array of vector-crisp SVG system elements.
 */
export function renderSheetToSvgs(
  sheet: ParsedSheet,
  options: RenderOptions = {}
): RenderedSystem[] {
  const systemWidth = options.systemWidth ?? DEFAULT_SYSTEM_WIDTH;
  const voice1State: VoiceTieState = { prevPitch: null, prevX: null, prevSystemIndex: -1 };
  const voice2State: VoiceTieState = { prevPitch: null, prevX: null, prevSystemIndex: -1 };

  // Reserve uniform left margin across all systems when vocal tracks display a key signature
  let maxKeyAcc = 0;
  for (const sys of sheet.lines) {
    if ((sys.hasVocals1 || sys.hasVocals2) && sys.keySignature) {
      if (sys.keySignature.count > maxKeyAcc) maxKeyAcc = sys.keySignature.count;
    }
  }
  const leftMargin = BASE_LEFT_MARGIN + (maxKeyAcc > 0 ? Math.ceil(maxKeyAcc * KEY_SIG_GLYPH_STEP + 10) : 0);

  let runningMeasureNumber = 1;
  const results: RenderedSystem[] = [];

  for (const system of sheet.lines) {
    const rendered = renderSystemSvg(
      system,
      sheet.metadata,
      runningMeasureNumber,
      systemWidth,
      leftMargin,
      voice1State,
      voice2State,
      options
    );
    results.push(rendered);
    runningMeasureNumber += Math.max(1, system.measures.length);
  }

  return results;
}

/**
 * Compute slot X coordinate for a given beat slot inside a measure.
 */
export function getSlotX(measureX: number, measureWidth: number, slot: number, totalSlots: number): number {
  const noteWidth = measureWidth / (totalSlots + 0.5);
  return measureX + slot * noteWidth + noteWidth * 0.75;
}

function getChordX(measureX: number, measureWidth: number, slot: number, totalSlots: number): number {
  const noteWidth = measureWidth / (totalSlots + 0.5);
  return measureX + slot * noteWidth + noteWidth * 0.25;
}

function vocalTrackHeight(range: ToneRange): number {
  return VOCAL_TOP_PAD + (range.max - range.min) * VOCAL_LINE_GAP + VOCAL_LYRIC_ROW;
}

function renderSystemSvg(
  system: SystemLine,
  metadata: SongMetadata,
  startMeasureNumber: number,
  systemWidth: number,
  leftMargin: number,
  voice1State: VoiceTieState,
  voice2State: VoiceTieState,
  options: RenderOptions
): RenderedSystem {
  const contentX = leftMargin;
  const contentWidth = systemWidth - leftMargin - RIGHT_MARGIN;
  const numMeasures = Math.max(1, system.measures.length);
  const measureWidth = contentWidth / numMeasures;

  // Compute top-down vertical band positions for all active tracks in this system.
  let cursorY = 4;

  const headerLabel =
    system.sectionLabel ??
    (system.isKeyChange && system.keySignature
      ? `Key Change · ${formatKeyDisplay(system.keySignature.name)}`
      : undefined);

  const sectionY = headerLabel ? cursorY : null;
  if (headerLabel) cursorY += SECTION_HEADER_HEIGHT;

  const textY = system.hasText ? cursorY : null;
  if (system.hasText) cursorY += TEXT_TRACK_HEIGHT + 4;

  const vocal2Y = system.hasVocals2 && system.vocal2Range ? cursorY : null;
  if (system.hasVocals2 && system.vocal2Range) {
    cursorY += vocalTrackHeight(system.vocal2Range) + TRACK_SPACING;
  }

  const vocal1Y = system.hasVocals1 && system.vocal1Range ? cursorY : null;
  if (system.hasVocals1 && system.vocal1Range) {
    cursorY += vocalTrackHeight(system.vocal1Range) + TRACK_SPACING;
  }

  const guitarY = system.hasGuitar ? cursorY : null;
  if (system.hasGuitar) {
    cursorY += GUITAR_TRACK_HEIGHT;
  }

  const totalHeight = Math.max(44, Math.ceil(cursorY + 6));
  const svg = createSvgEl('svg', {
    class: 'score-system-svg',
    viewBox: `0 0 ${systemWidth} ${totalHeight}`,
    width: String(systemWidth),
    height: String(totalHeight),
    role: 'img',
    'aria-label': system.sectionLabel
      ? `System ${system.index + 1}: ${system.sectionLabel}`
      : `System ${system.index + 1}`,
  });

  // 1. Section Rehearsal Mark (e.g., [Intro], [Verse 1], [Chorus], [Solo], or Key Change)
  if (headerLabel && sectionY !== null) {
    const badgeG = createSvgEl('g', { class: 'section-mark' });
    const labelStr = headerLabel;
    const pillW = Math.max(54, Math.round(labelStr.length * 7.8 + 18));
    const pillH = 21;
    const pillY = sectionY + 2;

    // Subtle full-width divider rule anchored to the right of the rehearsal badge
    const rule = createSvgEl('line', {
      x1: String(contentX + pillW + 10),
      y1: String(pillY + pillH / 2),
      x2: String(contentX + contentWidth),
      y2: String(pillY + pillH / 2),
      class: 'section-label-rule',
    });
    badgeG.appendChild(rule);

    // Crisp music-engraving framed rehearsal box
    const pillRect = createSvgEl('rect', {
      x: String(contentX),
      y: String(pillY),
      width: String(pillW),
      height: String(pillH),
      rx: '4',
      class: 'section-label-box',
    });
    badgeG.appendChild(pillRect);

    const labelText = createSvgEl('text', {
      x: String(contentX + pillW / 2),
      y: String(pillY + 14.5),
      'text-anchor': 'middle',
      class: 'section-label-text',
    });
    labelText.textContent = labelStr;
    badgeG.appendChild(labelText);

    svg.appendChild(badgeG);
  }

  // Track vertical bounds of all staves for system bracket & click hitboxes
  const staffTopY =
    vocal2Y !== null
      ? vocal2Y + VOCAL_TOP_PAD
      : vocal1Y !== null
      ? vocal1Y + VOCAL_TOP_PAD
      : guitarY !== null
      ? guitarY + GUITAR_TOP_PAD
      : 6;
  const staffBottomY =
    guitarY !== null
      ? guitarY + GUITAR_TOP_PAD + GUITAR_STAFF_SPAN
      : vocal1Y !== null && system.vocal1Range
      ? vocal1Y + VOCAL_TOP_PAD + (system.vocal1Range.max - FIRST_VOCAL_LINE) * VOCAL_LINE_GAP
      : vocal2Y !== null && system.vocal2Range
      ? vocal2Y + VOCAL_TOP_PAD + (system.vocal2Range.max - FIRST_VOCAL_LINE) * VOCAL_LINE_GAP
      : totalHeight - 8;

  // Measure number indicator at top-left of system (placed clear of treble clef and high G♯ key signatures)
  if (options.showMeasureNumbers !== false && system.measures.length > 0) {
    const hasVocalKeySig =
      (system.hasVocals1 || system.hasVocals2) && (system.keySignature?.count ?? 0) > 0;
    const mNumX = hasVocalKeySig
      ? Math.max(6, contentX - (system.keySignature!.count * KEY_SIG_GLYPH_STEP + 26))
      : contentX - 6;
    const mNum = createSvgEl('text', {
      x: String(mNumX),
      y: String(Math.max(11, staffTopY - 8)),
      'text-anchor': hasVocalKeySig ? 'start' : 'end',
      class: 'measure-number-text',
    });
    mNum.textContent = String(startMeasureNumber);
    svg.appendChild(mNum);
  }

  // Left-margin staff prefixes (Treble clefs + Key Signatures & guitar string names e B G D A E)
  if (vocal2Y !== null && system.vocal2Range) {
    drawTrebleClefAndKeyMargin(svg, contentX, vocal2Y, system.vocal2Range, system.keySignature, 'vocal2');
  }
  if (vocal1Y !== null && system.vocal1Range) {
    drawTrebleClefAndKeyMargin(svg, contentX, vocal1Y, system.vocal1Range, system.keySignature, 'vocal1');
  }
  if (guitarY !== null) {
    drawGuitarStringMargin(svg, contentX - 10, guitarY + GUITAR_TOP_PAD);
  }

  // System outer left/right connecting barlines across all staves
  if (system.measures.length > 0) {
    svg.appendChild(
      createSvgEl('line', {
        x1: String(contentX),
        y1: String(staffTopY),
        x2: String(contentX),
        y2: String(staffBottomY),
        class: 'system-outer-bar',
      })
    );
    svg.appendChild(
      createSvgEl('line', {
        x1: String(contentX + contentWidth),
        y1: String(staffTopY),
        x2: String(contentX + contentWidth),
        y2: String(staffBottomY),
        class: 'system-outer-bar',
      })
    );
  }

  const measureLayouts: MeasureLayout[] = [];
  const baseSlots = metadata.beatsPerMeasure * metadata.granularity;

  // 2. Render each measure across active tracks
  system.measures.forEach((measure, mIdx) => {
    const mx = contentX + mIdx * measureWidth;
    const totalSlots = computeEffectiveSlots(measure, baseSlots);

    measureLayouts.push({
      systemIndex: system.index,
      measureIndex: mIdx,
      x: mx,
      width: measureWidth,
      topY: Math.max(0, staffTopY - 8),
      bottomY: Math.min(totalHeight, staffBottomY + 18),
      totalSlots,
    });

    if (textY !== null && measure.text) {
      const tEl = createSvgEl('text', {
        x: String(mx + 6),
        y: String(textY + 15),
        class: 'measure-annotation-text',
      });
      tEl.textContent = measure.text;
      svg.appendChild(tEl);
    }

    if (vocal2Y !== null && system.vocal2Range) {
      renderVocalMeasure(
        svg,
        measure.vocals2 ?? [],
        system.vocal2Range,
        mx,
        vocal2Y,
        measureWidth,
        metadata,
        totalSlots,
        'vocal2',
        system.index,
        voice2State
      );
    }

    if (vocal1Y !== null && system.vocal1Range) {
      renderVocalMeasure(
        svg,
        measure.vocals1 ?? [],
        system.vocal1Range,
        mx,
        vocal1Y,
        measureWidth,
        metadata,
        totalSlots,
        'vocal1',
        system.index,
        voice1State
      );
    }

    if (guitarY !== null) {
      renderGuitarMeasure(
        svg,
        measure,
        mx,
        guitarY + GUITAR_TOP_PAD,
        measureWidth,
        metadata,
        totalSlots,
        Boolean(options.showBeatGrid)
      );
    }
  });

  // Playhead cursor element (hidden until playback starts)
  const playhead = createSvgEl('line', {
    x1: '0',
    y1: String(Math.max(2, staffTopY - 10)),
    x2: '0',
    y2: String(Math.min(totalHeight - 2, staffBottomY + 22)),
    class: 'playhead-cursor',
    visibility: 'hidden',
  });
  svg.appendChild(playhead);

  // 3. Top interactive overlay layer per measure (hover tint, click-to-edit, tiny top-left hover play button)
  const hasInteractiveCallbacks = Boolean(
    options.onMeasurePlay || options.onMeasureEdit || options.onMeasureClick
  );
  if (hasInteractiveCallbacks && system.measures.length > 0) {
    const overlayLayer = createSvgEl('g', { class: 'measure-overlay-layer' });
    const hitY = Math.max(0, staffTopY - 8);
    const hitBottom = Math.min(totalHeight - 1, staffBottomY + 27);
    const hitH = Math.max(20, hitBottom - hitY);

    system.measures.forEach((_measure, mIdx) => {
      const mx = contentX + mIdx * measureWidth;
      const measureNumber = startMeasureNumber + mIdx;

      const overlayG = createSvgEl('g', {
        class: 'measure-overlay',
        'data-system': String(system.index),
        'data-measure': String(mIdx),
      });

      const hitRect = createSvgEl('rect', {
        x: String(mx),
        y: String(hitY),
        width: String(measureWidth),
        height: String(hitH),
        rx: '4',
        class: 'measure-hitbox',
        'data-system': String(system.index),
        'data-measure': String(mIdx),
      });
      const hitTitle = createSvgEl('title', {});
      hitTitle.textContent = options.onMeasurePlay
        ? `Click to play from measure ${measureNumber}`
        : `Measure ${measureNumber}`;
      hitRect.appendChild(hitTitle);

      hitRect.addEventListener('click', () => {
        if (options.onMeasurePlay) {
          options.onMeasurePlay(system.index, mIdx);
        } else {
          options.onMeasureClick?.(system.index, mIdx);
        }
      });
      overlayG.appendChild(hitRect);

      if (options.onMeasurePlay) {
        const statusIcon = createSvgEl('g', {
          class: 'measure-status-icon',
          'aria-hidden': 'true',
          transform: `translate(${(mx + 4).toFixed(1)}, ${(hitY + 3).toFixed(1)})`,
        });

        const iconBg = createSvgEl('rect', {
          x: '0',
          y: '0',
          width: '18',
          height: '18',
          rx: '5',
          class: 'measure-status-bg',
        });
        statusIcon.appendChild(iconBg);

        const playTri = createSvgEl('polygon', {
          points: '6.8,4.9 13.6,9 6.8,13.1',
          class: 'measure-icon-play',
        });
        statusIcon.appendChild(playTri);

        const pauseGroup = createSvgEl('g', { class: 'measure-icon-pause' });
        pauseGroup.appendChild(
          createSvgEl('rect', { x: '5.7', y: '5.1', width: '2.4', height: '7.8', rx: '0.7' })
        );
        pauseGroup.appendChild(
          createSvgEl('rect', { x: '9.9', y: '5.1', width: '2.4', height: '7.8', rx: '0.7' })
        );
        statusIcon.appendChild(pauseGroup);

        overlayG.appendChild(statusIcon);
      }

      if (options.onMeasureEdit) {
        const editX = Math.max(mx + 25, mx + measureWidth - 22);
        const editBtn = createSvgEl('g', {
          class: 'measure-edit-btn',
          role: 'button',
          tabindex: '0',
          'aria-label': `Edit measure ${measureNumber}`,
          transform: `translate(${editX.toFixed(1)}, ${(hitY + 3).toFixed(1)})`,
        });

        const editTitle = createSvgEl('title', {});
        editTitle.textContent = `Edit measure ${measureNumber}`;
        editBtn.appendChild(editTitle);

        const editBg = createSvgEl('rect', {
          x: '0',
          y: '0',
          width: '18',
          height: '18',
          rx: '5',
          class: 'measure-edit-bg',
        });
        editBtn.appendChild(editBg);

        const pencilPath = createSvgEl('path', {
          d: 'M11.6 4.4l2 2-6.4 6.4-2.4.4.4-2.4 6.4-6.4z',
          class: 'measure-edit-icon',
        });
        editBtn.appendChild(pencilPath);

        editBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          options.onMeasureEdit?.(system.index, mIdx);
        });
        editBtn.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            options.onMeasureEdit?.(system.index, mIdx);
          }
        });

        overlayG.appendChild(editBtn);
      }

      overlayLayer.appendChild(overlayG);
    });

    svg.appendChild(overlayLayer);
  }

  return {
    systemIndex: system.index,
    svg,
    height: totalHeight,
    width: systemWidth,
    measureLayouts,
  };
}

function computeEffectiveSlots(measure: Measure, baseSlots: number): number {
  let maxSlot = baseSlots;
  if (measure.guitar) {
    for (const s of measure.guitar) {
      if (s.position + 0.5 > maxSlot) maxSlot = Math.ceil(s.position + 0.5);
    }
  }
  if (measure.vocals1) {
    for (const n of measure.vocals1) {
      const endPos = n.startSlot + Math.min(1, n.durationSlots);
      if (endPos > maxSlot) maxSlot = Math.ceil(endPos);
    }
  }
  if (measure.vocals2) {
    for (const n of measure.vocals2) {
      const endPos = n.startSlot + Math.min(1, n.durationSlots);
      if (endPos > maxSlot) maxSlot = Math.ceil(endPos);
    }
  }
  return maxSlot;
}

function drawGuitarStringMargin(svg: SVGSVGElement, x: number, topY: number): void {
  const g = createSvgEl('g', { class: 'guitar-string-labels' });
  STRING_LABELS.forEach((label, idx) => {
    const t = createSvgEl('text', {
      x: String(x),
      y: String(topY + idx * GUITAR_STRING_GAP + 3.5),
      'text-anchor': 'end',
      class: 'string-label-text',
    });
    t.textContent = label;
    g.appendChild(t);
  });
  svg.appendChild(g);
}

function drawTrebleClefAndKeyMargin(
  svg: SVGSVGElement,
  contentX: number,
  trackTopY: number,
  range: ToneRange,
  keySig: KeySignature | undefined,
  voiceClass: 'vocal1' | 'vocal2'
): void {
  const g = createSvgEl('g', { class: `vocal-prefix ${voiceClass}` });
  const accCount = keySig?.count ?? 0;

  // Extend the 5 treble staff lines cleanly through the key signature & clef zone
  if (accCount > 0) {
    const prefixStartX = Math.max(6, contentX - accCount * KEY_SIG_GLYPH_STEP - 26);
    for (let line = FIRST_VOCAL_LINE; line <= LAST_VOCAL_LINE; line++) {
      const ly = vocalPitchToY(line, trackTopY, range);
      g.appendChild(
        createSvgEl('line', {
          x1: String(prefixStartX),
          y1: String(ly),
          x2: String(contentX),
          y2: String(ly),
          class: 'vocal-staff-line',
        })
      );
    }
    const topY = vocalPitchToY(LAST_VOCAL_LINE, trackTopY, range);
    const botY = vocalPitchToY(FIRST_VOCAL_LINE, trackTopY, range);
    g.appendChild(
      createSvgEl('line', {
        x1: String(prefixStartX),
        y1: String(topY),
        x2: String(prefixStartX),
        y2: String(botY),
        class: 'vocal-barline',
      })
    );
  }

  const clefX = accCount > 0 ? Math.max(15, contentX - accCount * KEY_SIG_GLYPH_STEP - 16) : contentX - 16;
  const gLineY = vocalPitchToY(2, trackTopY, range); // G4 line (line 2)
  const clef = createSvgEl('text', {
    x: String(clefX),
    y: String(gLineY + 11),
    'text-anchor': 'middle',
    class: `treble-clef-glyph ${voiceClass}-ink`,
  });
  clef.textContent = '𝄞';
  g.appendChild(clef);

  // Render sharp (♯) or flat (♭) key signature glyphs on their exact treble staff positions
  if (keySig && keySig.count > 0) {
    const glyph = keySig.type === 'sharp' ? '♯' : '♭';
    const startX = contentX - keySig.count * KEY_SIG_GLYPH_STEP - 2;
    keySig.staffPositions.forEach((pos, idx) => {
      const ay = vocalPitchToY(pos, trackTopY, range) + (keySig.type === 'flat' ? 3.5 : 4.2);
      const ax = startX + idx * KEY_SIG_GLYPH_STEP;
      const accEl = createSvgEl('text', {
        x: ax.toFixed(1),
        y: ay.toFixed(1),
        'text-anchor': 'middle',
        class: `key-sig-glyph ${voiceClass}-ink`,
      });
      accEl.textContent = glyph;
      g.appendChild(accEl);
    });
  }

  svg.appendChild(g);
}

/* ============================================================================
 * GUITAR TABLATURE RENDERER
 * ========================================================================== */

function guitarStringToY(stringNum: number, topY: number): number {
  // String 6 (high e) at topY; String 1 (low E) at topY + 5 * GUITAR_STRING_GAP
  return topY + (LAST_GUITAR_STRING - stringNum) * GUITAR_STRING_GAP;
}

function renderGuitarMeasure(
  svg: SVGSVGElement,
  measure: Measure,
  x: number,
  topY: number,
  width: number,
  metadata: SongMetadata,
  totalSlots: number,
  showBeatGrid: boolean
): void {
  const g = createSvgEl('g', { class: 'guitar-measure' });

  // 1. Six horizontal guitar string lines
  for (let s = FIRST_GUITAR_STRING; s <= LAST_GUITAR_STRING; s++) {
    const sy = guitarStringToY(s, topY);
    g.appendChild(
      createSvgEl('line', {
        x1: String(x),
        y1: String(sy),
        x2: String(x + width),
        y2: String(sy),
        class: s <= 3 ? 'guitar-string-line bass-string' : 'guitar-string-line',
      })
    );
  }

  // 2. Measure barlines (left & right)
  const bottomY = guitarStringToY(FIRST_GUITAR_STRING, topY);
  g.appendChild(
    createSvgEl('line', {
      x1: String(x),
      y1: String(topY),
      x2: String(x),
      y2: String(bottomY),
      class: 'staff-barline',
    })
  );
  g.appendChild(
    createSvgEl('line', {
      x1: String(x + width),
      y1: String(topY),
      x2: String(x + width),
      y2: String(bottomY),
      class: 'staff-barline',
    })
  );

  // 3. Optional faint beat guide ticks
  if (showBeatGrid) {
    for (let beat = 0; beat < metadata.beatsPerMeasure; beat++) {
      const bx = getSlotX(x, width, beat * metadata.granularity, totalSlots);
      g.appendChild(
        createSvgEl('line', {
          x1: String(bx),
          y1: String(topY - 3),
          x2: String(bx),
          y2: String(bottomY + 3),
          class: 'beat-grid-line',
        })
      );
    }
  }

  if (!measure.guitar || measure.guitar.length === 0) {
    svg.appendChild(g);
    return;
  }

  // 4. Inline Chord Voicing Diagrams
  for (const slot of measure.guitar) {
    if (slot.chord) {
      const cx = getChordX(x, width, slot.position, totalSlots);
      drawChordVoicing(g, slot.chord, cx, topY, bottomY);
    }
  }

  // 5. Guitar Events (Plucks, Circled Frets, Strums, Mutes, Body Taps)
  for (const slot of measure.guitar) {
    const nx = getSlotX(x, width, slot.position, totalSlots);
    for (const ev of slot.events) {
      drawGuitarEvent(g, ev, nx, topY);
    }
  }

  svg.appendChild(g);
}

function drawChordVoicing(
  parent: SVGGElement,
  chord: ChordVoicing,
  cx: number,
  topY: number,
  bottomY: number
): void {
  const cg = createSvgEl('g', { class: 'chord-voicing' });

  // Clean paper-colored knockout mask behind fret digits so string lines stay crisp & readable
  const hasAnyFret = chord.frets.some((f) => f !== null);
  if (hasAnyFret) {
    cg.appendChild(
      createSvgEl('rect', {
        x: String(cx - 5.5),
        y: String(topY - 5),
        width: '11',
        height: String(bottomY - topY + 10),
        rx: '2',
        class: 'chord-fret-mask',
      })
    );
  }

  // Draw frets on strings 1..6
  chord.frets.forEach((fret, idx) => {
    if (fret === null) return;
    const stringNum = idx + 1;
    const fy = guitarStringToY(stringNum, topY);
    const fretText = createSvgEl('text', {
      x: String(cx),
      y: String(fy + 3.6),
      'text-anchor': 'middle',
      class: fret === 'X' ? 'chord-fret-text muted-fret' : fret.length > 1 ? 'chord-fret-text two-digit' : 'chord-fret-text',
    });
    fretText.textContent = fret;
    cg.appendChild(fretText);
  });

  // Chord symbol name underneath the 6-string tab staff
  if (chord.name) {
    const nameEl = createSvgEl('text', {
      x: String(cx),
      y: String(bottomY + 21),
      'text-anchor': 'middle',
      class: 'chord-name-text',
    });
    nameEl.textContent = chord.name;
    cg.appendChild(nameEl);
  }

  parent.appendChild(cg);
}

function drawGuitarEvent(parent: SVGGElement, ev: GuitarEvent, x: number, topY: number): void {
  switch (ev.kind) {
    case 'pluck': {
      const y = guitarStringToY(ev.string, topY);
      parent.appendChild(
        createSvgEl('circle', {
          cx: String(x),
          cy: String(y),
          r: '4.1',
          class: 'guitar-pluck-dot',
        })
      );
      break;
    }
    case 'fret': {
      const y = guitarStringToY(ev.string, topY);
      const r = ev.fret.length > 1 ? 6.2 : 5.4;
      parent.appendChild(
        createSvgEl('circle', {
          cx: String(x),
          cy: String(y),
          r: String(r),
          class: 'guitar-circled-fret-bg',
        })
      );
      const t = createSvgEl('text', {
        x: String(x),
        y: String(y + 3.1),
        'text-anchor': 'middle',
        class: ev.fret.length > 1 ? 'guitar-circled-fret-text two-digit' : 'guitar-circled-fret-text',
      });
      t.textContent = ev.fret;
      parent.appendChild(t);
      break;
    }
    case 'strum': {
      const y1 = guitarStringToY(ev.fromString, topY);
      const y2 = guitarStringToY(ev.toString, topY);
      const r = 4.2;
      if (ev.style === 'normal') {
        const isUp = y1 > y2;
        const startY = isUp ? y1 + r : y1 - r;
        const tipY = isUp ? y2 - r : y2 + r;
        const headBaseY = y2;
        const d = `M ${x} ${startY} L ${x} ${tipY} M ${x - r} ${headBaseY} L ${x} ${tipY} L ${x + r} ${headBaseY}`;
        parent.appendChild(createSvgEl('path', { d, class: 'guitar-strum-arrow' }));
      } else {
        // Paired down-up (or up-down) double strum ('<'): first stroke y1->y2 on left, immediate return y2->y1 on right
        const isUpFirst = y1 > y2;
        const hr = 3.1;
        const dx = 3.2;
        const xLeft = x - dx;
        const xRight = x + dx;

        const firstStart = isUpFirst ? y1 + hr : y1 - hr;
        const firstTip = isUpFirst ? y2 - hr : y2 + hr;
        const firstHeadBase = y2;

        const retStart = isUpFirst ? y2 - hr : y2 + hr;
        const retTip = isUpFirst ? y1 + hr : y1 - hr;
        const retHeadBase = y1;

        const d = [
          `M ${xLeft} ${firstStart} L ${xLeft} ${firstTip}`,
          `M ${xLeft - hr} ${firstHeadBase} L ${xLeft} ${firstTip} L ${xLeft + hr} ${firstHeadBase}`,
          `M ${xRight} ${retStart} L ${xRight} ${retTip}`,
          `M ${xRight - hr} ${retHeadBase} L ${xRight} ${retTip} L ${xRight + hr} ${retHeadBase}`,
        ].join(' ');
        parent.appendChild(createSvgEl('path', { d, class: 'guitar-strum-arrow double-strum' }));
      }
      break;
    }
    case 'mute': {
      const y = guitarStringToY(ev.string, topY);
      const r = 4.2;
      const d = `M ${x - r} ${y - r} L ${x + r} ${y + r} M ${x - r} ${y + r} L ${x + r} ${y - r}`;
      parent.appendChild(createSvgEl('path', { d, class: 'guitar-perc-mark' }));
      break;
    }
    case 'tap': {
      const y = guitarStringToY(ev.string, topY);
      const r = 4.2;
      parent.appendChild(
        createSvgEl('rect', {
          x: String(x - r),
          y: String(y - r),
          width: String(r * 2),
          height: String(r * 2),
          rx: '1',
          class: 'guitar-tap-box',
        })
      );
      break;
    }
  }
}

/* ============================================================================
 * VOCAL MELODY & LYRICS RENDERER
 * ========================================================================== */

function vocalPitchToY(pitch: number, trackTopY: number, range: ToneRange): number {
  // Higher pitch = smaller Y (higher on the staff)
  return trackTopY + VOCAL_TOP_PAD + (range.max - pitch) * VOCAL_LINE_GAP;
}

function renderVocalMeasure(
  svg: SVGSVGElement,
  notes: VocalNote[],
  range: ToneRange,
  x: number,
  trackTopY: number,
  width: number,
  metadata: SongMetadata,
  totalSlots: number,
  voiceClass: 'vocal1' | 'vocal2',
  systemIndex: number,
  tieState: VoiceTieState
): void {
  const g = createSvgEl('g', { class: `vocal-measure ${voiceClass}` });

  // 1. Five horizontal treble staff lines (1..5)
  for (let line = FIRST_VOCAL_LINE; line <= LAST_VOCAL_LINE; line++) {
    const ly = vocalPitchToY(line, trackTopY, range);
    g.appendChild(
      createSvgEl('line', {
        x1: String(x),
        y1: String(ly),
        x2: String(x + width),
        y2: String(ly),
        class: 'vocal-staff-line',
      })
    );
  }

  // 2. Measure barlines (spanning the 5 treble lines)
  const topStaffY = vocalPitchToY(LAST_VOCAL_LINE, trackTopY, range);
  const bottomStaffY = vocalPitchToY(FIRST_VOCAL_LINE, trackTopY, range);
  g.appendChild(
    createSvgEl('line', {
      x1: String(x),
      y1: String(topStaffY),
      x2: String(x),
      y2: String(bottomStaffY),
      class: 'vocal-barline',
    })
  );
  g.appendChild(
    createSvgEl('line', {
      x1: String(x + width),
      y1: String(topStaffY),
      x2: String(x + width),
      y2: String(bottomStaffY),
      class: 'vocal-barline',
    })
  );

  const lyricBaselineY = trackTopY + VOCAL_TOP_PAD + (range.max - range.min) * VOCAL_LINE_GAP + 18;

  // 3. Render notes with proper rhythmic splitting, ledger lines (upper & lower), and ties
  for (const note of notes) {
    const resolvedPitch = note.isTie ? tieState.prevPitch : note.pitch;
    if (resolvedPitch === null) continue;

    const noteY = vocalPitchToY(resolvedPitch, trackTopY, range);
    const totalBeats = note.durationSlots / metadata.granularity;
    const chunks = splitDurationIntoBeats(totalBeats);

    let chunkSlotOffset = 0;

    chunks.forEach((chunkBeats, chunkIdx) => {
      const slotPos = note.startSlot + chunkSlotOffset;
      const nx = getSlotX(x, width, slotPos, totalSlots);
      const isTiedContinuation = (note.isTie && chunkIdx === 0) || chunkIdx > 0;

      // Ledger lines BELOW treble staff (C4 = 0, A3 = -1, ...)
      if (resolvedPitch < FIRST_VOCAL_LINE) {
        for (let l = FIRST_VOCAL_LINE - 1; l >= resolvedPitch; l -= 1) {
          const ly = vocalPitchToY(l, trackTopY, range);
          g.appendChild(
            createSvgEl('line', {
              x1: String(nx - 7.5),
              y1: String(ly),
              x2: String(nx + 7.5),
              y2: String(ly),
              class: 'vocal-ledger-line',
            })
          );
        }
      }

      // Ledger lines ABOVE treble staff (A5 = 6, C6 = 7, ...)
      if (resolvedPitch > LAST_VOCAL_LINE) {
        for (let l = LAST_VOCAL_LINE + 1; l <= resolvedPitch; l += 1) {
          const ly = vocalPitchToY(l, trackTopY, range);
          g.appendChild(
            createSvgEl('line', {
              x1: String(nx - 7.5),
              y1: String(ly),
              x2: String(nx + 7.5),
              y2: String(ly),
              class: 'vocal-ledger-line',
            })
          );
        }
      }

      // Draw tie slur from previous notehead
      if (isTiedContinuation) {
        if (tieState.prevSystemIndex === systemIndex && tieState.prevX !== null) {
          drawTieArc(g, tieState.prevX, nx, noteY);
        } else {
          // Cross-system tie: short graceful incoming tie arc from measure barline
          drawTieArc(g, Math.max(x + 2, nx - 16), nx, noteY);
        }
      }

      if (chunkIdx === 0 && note.accidental) {
        drawInlineAccidental(g, nx - 8.5, noteY, note.accidental, `${voiceClass}-ink`);
      }

      drawMusicalNote(g, nx, noteY, chunkBeats, isTiedContinuation ? 'tie-ink' : `${voiceClass}-ink`);

      tieState.prevPitch = resolvedPitch;
      tieState.prevX = nx;
      tieState.prevSystemIndex = systemIndex;

      chunkSlotOffset += chunkBeats * metadata.granularity;
    });

    // Note rendered; collect lyric for collision-aware pass below
  }

  // 4. Collision-aware aligned lyric syllables
  const lyricItems = notes
    .filter((n) => Boolean(n.lyric))
    .map((n) => ({
      text: n.lyric!,
      idealX: getSlotX(x, width, n.startSlot, totalSlots),
    }));

  if (lyricItems.length > 0) {
    // Check density in this measure to pick comfortable font size (12px normal, 10.5px compact, 9.5px dense)
    const totalChars = lyricItems.reduce((sum, item) => sum + item.text.length, 0);
    const estWidthAt12 = totalChars * 6.5 + Math.max(0, lyricItems.length - 1) * 5;
    let fontSize = 12;
    let charWidth = 6.4;
    if (estWidthAt12 > width * 0.96) {
      fontSize = 9.5;
      charWidth = 5.1;
    } else if (estWidthAt12 > width * 0.78) {
      fontSize = 10.5;
      charWidth = 5.7;
    }

    const minGap = 4.5;
    let prevRightEdge = x + 2;

    for (const item of lyricItems) {
      const halfW = (item.text.length * charWidth) / 2;
      let cx = item.idealX;
      if (cx - halfW < prevRightEdge) {
        cx = prevRightEdge + halfW;
      }
      // Keep inside right measure boundary if possible
      const maxCenter = x + width - halfW - 2;
      if (cx > maxCenter && maxCenter >= prevRightEdge + halfW * 0.5) {
        cx = maxCenter;
      }

      const lyricEl = createSvgEl('text', {
        x: cx.toFixed(1),
        y: String(lyricBaselineY),
        'text-anchor': 'middle',
        class: `vocal-lyric-text ${voiceClass}-lyric`,
        style: fontSize !== 12 ? `font-size: ${fontSize}px` : '',
      });
      lyricEl.textContent = item.text;
      g.appendChild(lyricEl);

      prevRightEdge = cx + halfW + minGap;
    }
  }

  svg.appendChild(g);
}

function splitDurationIntoBeats(beats: number): number[] {
  const result: number[] = [];
  let remaining = Math.max(0.125, Math.round(beats * 8) / 8);
  let guard = 0;

  while (remaining >= 0.124 && guard < 4) {
    const found = STANDARD_DURATIONS.find((d) => d <= remaining + 0.001);
    if (!found) break;
    result.push(found);
    remaining = Math.round((remaining - found) * 8) / 8;
    guard++;
  }

  return result.length > 0 ? result : [0.5];
}

function drawTieArc(parent: SVGGElement, x1: number, x2: number, y: number): void {
  const span = Math.max(8, x2 - x1);
  const sag = Math.min(9, Math.max(4.5, span * 0.18));
  const midX = (x1 + x2) / 2;
  const startX = x1 + 3;
  const endX = x2 - 3;
  const d = `M ${startX} ${y + 4.5} Q ${midX} ${y + 4.5 + sag} ${endX} ${y + 4.5}`;
  parent.appendChild(createSvgEl('path', { d, class: 'vocal-tie-arc' }));
}

function drawMusicalNote(
  parent: SVGGElement,
  x: number,
  y: number,
  beats: number,
  colorClass: string
): void {
  const rx = 4.2;
  const ry = 3.1;
  const stemHeight = 20;

  const isWhole = beats >= 3.9;
  const isHollow = beats >= 1.9;
  const isDotted = Math.abs(beats - 3) < 0.01 || Math.abs(beats - 1.5) < 0.01 || Math.abs(beats - 0.75) < 0.01 || Math.abs(beats - 0.375) < 0.01;

  // Slightly tilted authentic music-engraving notehead
  const head = createSvgEl('ellipse', {
    cx: String(x),
    cy: String(y),
    rx: String(isWhole ? rx + 0.8 : rx),
    ry: String(ry),
    transform: isWhole ? '' : `rotate(-18 ${x} ${y})`,
    class: isHollow ? `notehead-hollow ${colorClass}` : `notehead-solid ${colorClass}`,
  });
  parent.appendChild(head);

  // Stem (all notes shorter than whole note)
  if (!isWhole) {
    const stemX = x + rx - 0.5;
    const stemTopY = y - stemHeight;
    parent.appendChild(
      createSvgEl('line', {
        x1: String(stemX),
        y1: String(y - 0.5),
        x2: String(stemX),
        y2: String(stemTopY),
        class: `note-stem ${colorClass}`,
      })
    );

    // Flags for 8th (1 flag), 16th (2 flags), 32nd (3 flags)
    const baseBeat = isDotted ? beats / 1.5 : beats;
    let flagCount = 0;
    if (baseBeat <= 0.13) flagCount = 3;
    else if (baseBeat <= 0.26) flagCount = 2;
    else if (baseBeat <= 0.51) flagCount = 1;

    for (let f = 0; f < flagCount; f++) {
      const fy = stemTopY + f * 4.5;
      const d = `M ${stemX} ${fy} C ${stemX + 5.5} ${fy + 2}, ${stemX + 6.5} ${fy + 7.5}, ${stemX + 3.2} ${fy + 10.5}`;
      parent.appendChild(createSvgEl('path', { d, class: `note-flag ${colorClass}` }));
    }
  }

  // Augmentation dot
  if (isDotted) {
    parent.appendChild(
      createSvgEl('circle', {
        cx: String(x + rx + 3.5),
        cy: String(y - 1.5),
        r: '1.35',
        class: `note-dot ${colorClass}`,
      })
    );
  }
}

function drawInlineAccidental(
  parent: SVGGElement,
  x: number,
  y: number,
  kind: AccidentalKind,
  colorClass: string
): void {
  const symbol = kind === 'sharp' ? '♯' : kind === 'flat' ? '♭' : '♮';
  const el = createSvgEl('text', {
    x: x.toFixed(1),
    y: (y + (kind === 'flat' ? 3.2 : 3.8)).toFixed(1),
    'text-anchor': 'middle',
    class: `inline-accidental ${colorClass}`,
  });
  el.textContent = symbol;
  parent.appendChild(el);
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== '') el.setAttribute(k, v);
  }
  return el;
}
