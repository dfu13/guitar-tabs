import './style.css';
import type { CatalogEntry, ParsedSheet, TrackKey, ViewMode } from './model/types';
import { formatKeyDisplay } from './model/keys';
import { parseSheet } from './parser/sheetParser';
import { formatSheetSource } from './parser/sheetFormatter';
import {
  extractMeasureTracks,
  getActiveChordBeforeMeasure,
  getAdjacentMeasure,
  getMeasureGlobalNumber,
  patchMeasureTracks,
  TRACK_META,
  TRACK_ORDER,
} from './parser/measureEditor';
import { getSlotX, renderSheetToSvgs, type RenderedSystem } from './renderer/svgEngraver';
import { TabAudioPlayer, type PlayheadPosition } from './audio/player';
import { renderSyntaxGuideContent } from './ui/syntaxGuide';

const NEW_SHEET_TEMPLATE = `n=4
g=2
c=0
key=G
bpm=96

# Chord definitions (Low E -> High e)
@G     = 320033
@Em7   = 022033
@Cadd9 = x32033
@D     = xx0232

[Intro]
g = [G] 145-4 : 5-6 : 145-4 : 5-6 | [Em7] 145-4 : 5-6 : 145-4 : 5-6 | [Cadd9] 245-4 : 5-6 : 245-4 : 5-6 | [D] 345-4 : 5-6 : 3>6

[Verse 1]
g = [G] 1>6 : -6>1    : x-1>6   : -6>1    | [Em7] 1>6 : -6>1    : x-1>6   : -6>1 | [Cadd9] 2>6 : -6>2    : x-2>6   : -6>2   | [D] 3>6 : -6>3 : x-3>6 : -6>3
v = b5(1,2) : d5(3,4) : e5(5,6) : d5(7,8) | -(1,2)    : b5(3,4) : a5(5,8) :      | c5(1,2)     : b5(3,4) : a5(5,6) : g(7,8) | a5(1,8) :      :       :
l = Write   : your    : own     : cus-tom |           : gui-tar : tab     :      | right       : here    : in      : the    | app     :      :       :
`;

type FilterType = 'all' | 'vocals' | 'tab' | 'duet';

interface EditingMeasureState {
  systemIndex: number;
  measureIndex: number;
  /** Snapshot of the raw text when this measure was opened, for single-measure revert. */
  snapshotRawText: string;
}

interface AppState {
  catalog: CatalogEntry[];
  filter: FilterType;
  searchQuery: string;
  activeCatalogId: string | null;
  originalRawText: string;
  currentRawText: string;
  currentTitle: string;
  currentArtist: string;
  parsedSheet: ParsedSheet | null;
  renderedSystems: RenderedSystem[];
  viewMode: ViewMode;
  zoom: number;
  showBeatGrid: boolean;
  editorOpen: boolean;
  editingMeasure: EditingMeasureState | null;
  sidebarOpen: boolean;
  theme: 'light' | 'dark';
  currentPage: number;
  totalPages: number;
  guitarAudioEnabled: boolean;
  vocalAudioEnabled: boolean;
}

const state: AppState = {
  catalog: [],
  filter: 'all',
  searchQuery: '',
  activeCatalogId: null,
  originalRawText: '',
  currentRawText: '',
  currentTitle: '',
  currentArtist: '',
  parsedSheet: null,
  renderedSystems: [],
  viewMode: 'scroll',
  zoom: 1,
  showBeatGrid: false,
  editorOpen: false,
  editingMeasure: null,
  sidebarOpen: window.innerWidth > 960,
  theme: (localStorage.getItem('tabs-theme') as 'light' | 'dark') || 'light',
  currentPage: 0,
  totalPages: 1,
  guitarAudioEnabled: true,
  vocalAudioEnabled: true,
};

// DOM References
const el = {
  sidebar: document.getElementById('librarySidebar') as HTMLElement,
  btnCollapseSidebar: document.getElementById('btnCollapseSidebar') as HTMLButtonElement,
  btnExpandSidebar: document.getElementById('btnExpandSidebar') as HTMLButtonElement,
  songSearchInput: document.getElementById('songSearchInput') as HTMLInputElement,
  songCountLabel: document.getElementById('songCountLabel') as HTMLElement,
  songList: document.getElementById('songList') as HTMLElement,
  filterPills: Array.from(document.querySelectorAll<HTMLButtonElement>('.filter-pill')),
  btnNewSheet: document.getElementById('btnNewSheet') as HTMLButtonElement,
  fileUploadInput: document.getElementById('fileUploadInput') as HTMLInputElement,

  btnPlayPause: document.getElementById('btnPlayPause') as HTMLButtonElement,
  iconPlay: document.getElementById('iconPlay') as HTMLElement,
  iconStop: document.getElementById('iconStop') as HTMLElement,
  labelPlayPause: document.getElementById('labelPlayPause') as HTMLElement,
  bpmInput: document.getElementById('bpmInput') as HTMLInputElement,
  btnMuteGuitar: document.getElementById('btnMuteGuitar') as HTMLButtonElement,
  btnMuteVocals: document.getElementById('btnMuteVocals') as HTMLButtonElement,

  btnModeScroll: document.getElementById('btnModeScroll') as HTMLButtonElement,
  btnModePages: document.getElementById('btnModePages') as HTMLButtonElement,
  btnToggleGrid: document.getElementById('btnToggleGrid') as HTMLButtonElement,
  btnZoomOut: document.getElementById('btnZoomOut') as HTMLButtonElement,
  btnZoomReset: document.getElementById('btnZoomReset') as HTMLButtonElement,
  btnZoomIn: document.getElementById('btnZoomIn') as HTMLButtonElement,
  btnToggleEditor: document.getElementById('btnToggleEditor') as HTMLButtonElement,
  btnSyntaxGuide: document.getElementById('btnSyntaxGuide') as HTMLButtonElement,
  btnPrint: document.getElementById('btnPrint') as HTMLButtonElement,
  btnTheme: document.getElementById('btnTheme') as HTMLButtonElement,
  iconMoon: document.getElementById('iconMoon') as HTMLElement,
  iconSun: document.getElementById('iconSun') as HTMLElement,

  scoreViewport: document.getElementById('scoreViewport') as HTMLElement,
  sheetContainer: document.getElementById('sheetContainer') as HTMLElement,
  sheetTitle: document.getElementById('sheetTitle') as HTMLElement,
  sheetArtist: document.getElementById('sheetArtist') as HTMLElement,
  sheetMetaBadges: document.getElementById('sheetMetaBadges') as HTMLElement,
  sectionJumpBar: document.getElementById('sectionJumpBar') as HTMLElement,
  sheetSystems: document.getElementById('sheetSystems') as HTMLElement,

  pageNavBar: document.getElementById('pageNavBar') as HTMLElement,
  btnPrevPage: document.getElementById('btnPrevPage') as HTMLButtonElement,
  btnNextPage: document.getElementById('btnNextPage') as HTMLButtonElement,
  pageIndicator: document.getElementById('pageIndicator') as HTMLElement,

  measureEditorBar: document.getElementById('measureEditorBar') as HTMLElement,
  measureEditorBadge: document.getElementById('measureEditorBadge') as HTMLElement,
  measureEditorSection: document.getElementById('measureEditorSection') as HTMLElement,
  measureEditorMeta: document.getElementById('measureEditorMeta') as HTMLElement,
  btnMeasurePrev: document.getElementById('btnMeasurePrev') as HTMLButtonElement,
  btnMeasureNext: document.getElementById('btnMeasureNext') as HTMLButtonElement,
  btnMeasurePlay: document.getElementById('btnMeasurePlay') as HTMLButtonElement,
  btnMeasureFormat: document.getElementById('btnMeasureFormat') as HTMLButtonElement,
  btnMeasureRevert: document.getElementById('btnMeasureRevert') as HTMLButtonElement,
  btnMeasureClose: document.getElementById('btnMeasureClose') as HTMLButtonElement,
  measureEditorRows: document.getElementById('measureEditorRows') as HTMLElement,
  measureEditorAddTracks: document.getElementById('measureEditorAddTracks') as HTMLElement,
  measureEditorWarnings: document.getElementById('measureEditorWarnings') as HTMLElement,

  editorPane: document.getElementById('editorPane') as HTMLElement,
  editorDirtyDot: document.getElementById('editorDirtyDot') as HTMLElement,
  editorTitleInput: document.getElementById('editorTitleInput') as HTMLInputElement,
  editorArtistInput: document.getElementById('editorArtistInput') as HTMLInputElement,
  tabSourceTextarea: document.getElementById('tabSourceTextarea') as HTMLTextAreaElement,
  editorDiagnostics: document.getElementById('editorDiagnostics') as HTMLElement,
  btnEditorFormat: document.getElementById('btnEditorFormat') as HTMLButtonElement,
  btnEditorCopy: document.getElementById('btnEditorCopy') as HTMLButtonElement,
  btnEditorDownload: document.getElementById('btnEditorDownload') as HTMLButtonElement,
  btnEditorReset: document.getElementById('btnEditorReset') as HTMLButtonElement,
  btnEditorClose: document.getElementById('btnEditorClose') as HTMLButtonElement,

  syntaxModalBackdrop: document.getElementById('syntaxModalBackdrop') as HTMLElement,
  syntaxModalBody: document.getElementById('syntaxModalBody') as HTMLElement,
  btnCloseSyntaxModal: document.getElementById('btnCloseSyntaxModal') as HTMLButtonElement,
};

let activePlayheadSystem = -1;
let activePlayheadMeasure = -1;

const player = new TabAudioPlayer({
  onStateChange: (playing) => {
    el.iconPlay.hidden = playing;
    el.iconStop.hidden = !playing;
    el.labelPlayPause.textContent = playing ? 'Stop' : 'Play';
  },
  onPlayhead: (pos) => updatePlayheadVisual(pos),
});

/* ============================================================================
 * INITIALIZATION
 * ========================================================================== */

const SHEETS_BASE = `${import.meta.env.BASE_URL}sheets/`;

async function init(): Promise<void> {
  applyTheme(state.theme);
  applySidebarVisibility(state.sidebarOpen);
  bindEvents();

  try {
    const res = await fetch(`${SHEETS_BASE}catalog.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.catalog = (await res.json()) as CatalogEntry[];
    renderSongList();

    // Load song from URL hash if specified, otherwise open Perfect - Ed Sheeran as rich default showcase
    const hashSong = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('song');
    const initial =
      state.catalog.find((s) => s.id === hashSong) ||
      state.catalog.find((s) => s.id === 'perfect-edsheeran') ||
      state.catalog[0];

    if (initial) {
      await loadCatalogSong(initial);
    }
  } catch (err) {
    console.error('Failed to load catalog:', err);
    loadCustomTab(NEW_SHEET_TEMPLATE, 'New Custom Tab', 'Custom Arrangement');
  }
}

/* ============================================================================
 * SONG LOADING & RENDERING
 * ========================================================================== */

async function loadCatalogSong(entry: CatalogEntry): Promise<void> {
  player.stop();
  closeMeasureEditor(false);
  state.currentPage = 0;

  try {
    const res = await fetch(`${SHEETS_BASE}${encodeURIComponent(entry.file)}`);
    if (!res.ok) {
      throw new Error(`Could not load ${entry.file} (HTTP ${res.status})`);
    }
    const text = await res.text();
    state.activeCatalogId = entry.id;
    updateActiveSongListItem();
    state.originalRawText = text;
    state.currentRawText = text;
    state.currentTitle = entry.title;
    state.currentArtist = entry.artist;

    window.history.replaceState(null, '', `#song=${encodeURIComponent(entry.id)}`);
    syncEditorFields();
    parseAndRenderSheet();
    el.scoreViewport.scrollTo({ top: 0, left: 0 });
  } catch (err) {
    console.error(err);
    el.sheetTitle.textContent = `Unable to load ${entry.title}`;
    el.sheetArtist.textContent = String(err instanceof Error ? err.message : err);
    el.sheetArtist.hidden = false;
  }
}

function loadCustomTab(rawText: string, title: string, artist: string): void {
  player.stop();
  closeMeasureEditor(false);
  state.currentPage = 0;
  state.activeCatalogId = null;
  state.originalRawText = rawText;
  state.currentRawText = rawText;
  state.currentTitle = title;
  state.currentArtist = artist;
  updateActiveSongListItem();
  syncEditorFields();
  parseAndRenderSheet();
  el.scoreViewport.scrollTo({ top: 0, left: 0 });
}

function parseAndRenderSheet(options?: { fromMeasureEditor?: boolean }): void {
  const prevScrollTop = el.scoreViewport.scrollTop;
  const prevScrollLeft = el.scoreViewport.scrollLeft;

  const parsed = parseSheet(state.currentRawText, state.currentTitle, state.currentArtist);
  state.parsedSheet = parsed;
  player.setSheet(parsed);

  document.title = `${parsed.title}${parsed.artist ? ` — ${parsed.artist}` : ''} | Tabs`;

  // Update Sheet Header
  el.sheetTitle.textContent = parsed.title;
  el.sheetArtist.textContent = parsed.artist ?? '';
  el.sheetArtist.hidden = !parsed.artist;

  const { beatsPerMeasure, granularity, capoRaw, bpm, keySignature } = parsed.metadata;
  if (bpm) {
    player.setBpm(bpm);
    el.bpmInput.value = String(player.getBpm());
  }

  const totalMeasures = parsed.lines.reduce((sum, l) => sum + l.measures.length, 0);
  const badges: string[] = [];

  if (keySignature) {
    const keyText = formatKeyDisplay(keySignature.name);
    const accSuffix = keySignature.count > 0 ? ` · ${keySignature.shortLabel}` : '';
    badges.push(
      `<span class="meta-badge">Key <strong>${escapeHtml(keyText)}</strong>${escapeHtml(accSuffix)}</span>`
    );
  }
  badges.push(
    `<span class="meta-badge capo">Capo <strong>${escapeHtml(capoRaw || '0')}</strong></span>`
  );
  badges.push(
    `<span class="meta-badge">Meter <strong>${beatsPerMeasure} beats</strong> · 1/${granularity} grid</span>`
  );
  badges.push(`<span class="meta-badge"><strong>${totalMeasures}</strong> bars</span>`);

  el.sheetMetaBadges.innerHTML = badges.join('');

  // Render SVG Systems
  state.renderedSystems = renderSheetToSvgs(parsed, {
    systemWidth: 940,
    showBeatGrid: state.showBeatGrid,
    showMeasureNumbers: true,
    onMeasurePlay: (systemIdx, measureIdx) => {
      if (
        player.getIsPlaying() &&
        activePlayheadSystem === systemIdx &&
        activePlayheadMeasure === measureIdx
      ) {
        player.stop();
      } else {
        player.play(systemIdx, measureIdx);
      }
    },
    onMeasureEdit: (systemIdx, measureIdx) => {
      openMeasureEditor(systemIdx, measureIdx);
    },
  });

  renderSectionJumpBar(parsed);
  mountSystemsInCurrentMode();
  el.scoreViewport.scrollTop = prevScrollTop;
  el.scoreViewport.scrollLeft = prevScrollLeft;

  renderDiagnostics(parsed);
  updateDirtyState();

  if (state.editingMeasure) {
    const { systemIndex, measureIndex } = state.editingMeasure;
    const stillValid = Boolean(parsed.lines[systemIndex]?.measures[measureIndex]);
    if (!stillValid) {
      closeMeasureEditor();
    } else {
      updateEditingMeasureHighlight();
      updateMeasureEditorMeta();
      if (!options?.fromMeasureEditor) {
        renderMeasureEditorInputs();
      }
    }
  }
}

function renderSectionJumpBar(sheet: ParsedSheet): void {
  const labeled = sheet.lines.filter((l) => Boolean(l.sectionLabel));
  if (labeled.length < 2) {
    el.sectionJumpBar.hidden = true;
    el.sectionJumpBar.innerHTML = '';
    return;
  }

  el.sectionJumpBar.hidden = false;
  el.sectionJumpBar.innerHTML = '';

  for (const sys of labeled) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'section-jump-pill';
    btn.textContent = sys.sectionLabel!;
    btn.addEventListener('click', () => {
      const targetSvg = state.renderedSystems[sys.index]?.svg;
      targetSvg?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    el.sectionJumpBar.appendChild(btn);
  }
}

function mountSystemsInCurrentMode(): void {
  el.sheetSystems.innerHTML = '';

  if (state.viewMode === 'scroll') {
    el.scoreViewport.classList.remove('mode-pages');
    el.scoreViewport.classList.add('mode-scroll');
    el.pageNavBar.hidden = true;

    const scaledWidth = Math.round(1020 * state.zoom);
    el.sheetContainer.style.width = `min(100%, ${scaledWidth}px)`;

    for (const sys of state.renderedSystems) {
      el.sheetSystems.appendChild(sys.svg);
    }
    state.totalPages = 1;
    state.currentPage = 0;
  } else {
    el.scoreViewport.classList.remove('mode-scroll');
    el.scoreViewport.classList.add('mode-pages');
    el.sheetContainer.style.width = '';

    const pageWidth = Math.round(920 * state.zoom);
    el.scoreViewport.style.setProperty('--page-width', `${pageWidth}px`);

    // Reserve viewport padding (84px) + page card padding (48px) + header (46px) + bottom breathing room (24px)
    const availableHeight = Math.max(360, el.scoreViewport.clientHeight - 202);
    const scaleFactor = (pageWidth - 56) / 940;

    const pages: RenderedSystem[][] = [];
    let currentBucket: RenderedSystem[] = [];
    let usedHeight = 0;

    for (const sys of state.renderedSystems) {
      const visualH = sys.height * scaleFactor + 18;
      if (currentBucket.length > 0 && usedHeight + visualH > availableHeight) {
        pages.push(currentBucket);
        currentBucket = [];
        usedHeight = 0;
      }
      currentBucket.push(sys);
      usedHeight += visualH;
    }
    if (currentBucket.length > 0) {
      pages.push(currentBucket);
    }
    if (pages.length === 0) {
      pages.push([]);
    }

    state.totalPages = pages.length;
    state.currentPage = Math.min(state.currentPage, pages.length - 1);

    pages.forEach((bucket, pageIdx) => {
      const pageEl = document.createElement('section');
      pageEl.className = 'book-page';

      const header = document.createElement('div');
      header.className = 'book-page-header';
      header.innerHTML = `
        <span class="book-page-title">${escapeHtml(state.currentTitle)}${state.currentArtist ? ` — ${escapeHtml(state.currentArtist)}` : ''}</span>
        <span class="book-page-meta">Capo ${escapeHtml(state.parsedSheet?.metadata.capoRaw ?? '0')} · Page ${pageIdx + 1}/${pages.length}</span>
      `;
      pageEl.appendChild(header);

      for (const sys of bucket) {
        pageEl.appendChild(sys.svg);
      }

      el.sheetSystems.appendChild(pageEl);
    });

    el.pageNavBar.hidden = pages.length <= 1;
    updatePageIndicator();
  }
}

/* ============================================================================
 * PLAYHEAD VISUALIZATION
 * ========================================================================== */

function updatePlayheadVisual(pos: PlayheadPosition | null): void {
  // Hide previous playhead if system changed or stopped
  if (
    activePlayheadSystem !== -1 &&
    (!pos || pos.systemIndex !== activePlayheadSystem)
  ) {
    const prevSys = state.renderedSystems[activePlayheadSystem];
    if (prevSys) {
      const line = prevSys.svg.querySelector('.playhead-cursor');
      line?.setAttribute('visibility', 'hidden');
    }
  }

  if (
    activePlayheadSystem !== -1 &&
    activePlayheadMeasure !== -1 &&
    (!pos || pos.systemIndex !== activePlayheadSystem || pos.measureIndex !== activePlayheadMeasure)
  ) {
    const prevSys = state.renderedSystems[activePlayheadSystem];
    const prevOverlay = prevSys?.svg.querySelector(
      `.measure-overlay[data-measure="${activePlayheadMeasure}"]`
    );
    prevOverlay?.classList.remove('playing-measure');
    const prevTitle = prevOverlay?.querySelector('.measure-hitbox title');
    if (prevTitle && state.parsedSheet) {
      const mNum = getMeasureGlobalNumber(
        state.parsedSheet,
        activePlayheadSystem,
        activePlayheadMeasure
      );
      prevTitle.textContent = `Click to play from measure ${mNum}`;
    }
  }

  if (!pos) {
    activePlayheadSystem = -1;
    activePlayheadMeasure = -1;
    return;
  }

  const sys = state.renderedSystems[pos.systemIndex];
  if (!sys) return;

  const mLayout = sys.measureLayouts[pos.measureIndex];
  if (!mLayout) return;

  const cursorX = getSlotX(mLayout.x, mLayout.width, pos.slot, mLayout.totalSlots);
  const line = sys.svg.querySelector('.playhead-cursor');
  if (line) {
    line.setAttribute('x1', cursorX.toFixed(1));
    line.setAttribute('x2', cursorX.toFixed(1));
    line.setAttribute('visibility', 'visible');
  }

  if (pos.systemIndex !== activePlayheadSystem || pos.measureIndex !== activePlayheadMeasure) {
    const activeOverlay = sys.svg.querySelector(
      `.measure-overlay[data-measure="${pos.measureIndex}"]`
    );
    activeOverlay?.classList.add('playing-measure');
    const activeTitle = activeOverlay?.querySelector('.measure-hitbox title');
    if (activeTitle) {
      activeTitle.textContent = 'Click to pause';
    }

    // Keep the currently playing system gently scrolled into view
    if (pos.systemIndex !== activePlayheadSystem && state.viewMode === 'scroll') {
      sys.svg.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  activePlayheadSystem = pos.systemIndex;
  activePlayheadMeasure = pos.measureIndex;
}

/* ============================================================================
 * SONG LIBRARY SIDEBAR
 * ========================================================================== */

function renderSongList(): void {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.catalog.filter((entry) => {
    if (state.filter === 'vocals' && !entry.hasVocals) return false;
    if (state.filter === 'tab' && entry.hasVocals) return false;
    if (state.filter === 'duet' && !entry.hasDuet) return false;
    if (q) {
      const hay = `${entry.title} ${entry.artist} ${entry.file}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  el.songCountLabel.textContent = `${filtered.length} of ${state.catalog.length} sheets`;
  el.songList.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.style.padding = '20px 12px';
    empty.style.color = 'var(--ink-muted)';
    empty.style.fontSize = '12.5px';
    empty.textContent = 'No matching sheets found.';
    el.songList.appendChild(empty);
    return;
  }

  for (const entry of filtered) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `song-item${entry.id === state.activeCatalogId ? ' active' : ''}`;
    btn.dataset.id = entry.id;

    const tags: string[] = [];
    if (entry.capo && entry.capo !== '0') {
      const capoMatch = entry.capo.match(/^(-?\d+|\?)/);
      const shortCapo = capoMatch ? capoMatch[1] : entry.capo.slice(0, 3);
      tags.push(
        `<span class="mini-tag" title="Capo ${escapeHtml(entry.capo)}">C${escapeHtml(shortCapo)}</span>`
      );
    }
    if (entry.hasDuet) {
      tags.push('<span class="mini-tag duet">Duet</span>');
    } else if (entry.hasVocals) {
      tags.push('<span class="mini-tag vocal">Vox</span>');
    } else {
      tags.push('<span class="mini-tag">Tab</span>');
    }

    btn.innerHTML = `
      <div class="song-item-top">
        <span class="song-item-title">${escapeHtml(entry.title)}</span>
      </div>
      <div class="song-item-meta">
        <span class="song-item-artist">${escapeHtml(entry.artist || 'Instrumental')}</span>
        <span class="song-item-tags">${tags.join('')}</span>
      </div>
    `;

    btn.addEventListener('click', () => {
      void loadCatalogSong(entry);
      if (window.innerWidth <= 960) {
        applySidebarVisibility(false);
      }
    });

    el.songList.appendChild(btn);
  }
}

function updateActiveSongListItem(): void {
  el.songList.querySelectorAll<HTMLButtonElement>('.song-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.id === state.activeCatalogId);
  });
}

/* ============================================================================
 * EDITOR & DIAGNOSTICS
 * ========================================================================== */

function syncEditorFields(): void {
  el.tabSourceTextarea.value = state.currentRawText;
  el.editorTitleInput.value = state.currentTitle;
  el.editorArtistInput.value = state.currentArtist;
  updateDirtyState();
}

function updateDirtyState(): void {
  const isDirty = state.currentRawText !== state.originalRawText;
  el.editorDirtyDot.hidden = !isDirty;
}

function renderDiagnostics(sheet: ParsedSheet): void {
  if (sheet.warnings.length === 0) {
    el.editorDiagnostics.hidden = true;
    el.editorDiagnostics.innerHTML = '';
    return;
  }
  el.editorDiagnostics.hidden = false;
  el.editorDiagnostics.innerHTML = sheet.warnings
    .slice(0, 8)
    .map((w) => `<div class="diag-item">Line ${w.line}: ${escapeHtml(w.message)}</div>`)
    .join('');
}

/* ============================================================================
 * SINGLE-MEASURE LIVE EDITOR
 * ========================================================================== */

let measureEditTimer: number | null = null;

function flushPendingMeasurePatch(): void {
  if (measureEditTimer !== null) {
    window.clearTimeout(measureEditTimer);
    measureEditTimer = null;
    applyMeasurePatch();
  }
}

function scheduleMeasurePatch(): void {
  if (measureEditTimer !== null) window.clearTimeout(measureEditTimer);
  measureEditTimer = window.setTimeout(() => {
    measureEditTimer = null;
    applyMeasurePatch();
  }, 90);
}

function collectMeasureInputUpdates(): Partial<Record<TrackKey, string>> {
  const updates: Partial<Record<TrackKey, string>> = {};
  el.measureEditorRows
    .querySelectorAll<HTMLInputElement>('.measure-track-input')
    .forEach((input) => {
      const key = input.dataset.track as TrackKey | undefined;
      if (key) {
        updates[key] = input.value;
      }
    });
  return updates;
}

function applyMeasurePatch(): void {
  const sheet = state.parsedSheet;
  const editing = state.editingMeasure;
  if (!sheet || !editing) return;
  const system = sheet.lines[editing.systemIndex];
  if (!system) return;

  const updates = collectMeasureInputUpdates();
  const nextRaw = patchMeasureTracks(state.currentRawText, system, editing.measureIndex, updates);
  if (nextRaw === state.currentRawText) return;

  state.currentRawText = nextRaw;
  el.tabSourceTextarea.value = nextRaw;
  parseAndRenderSheet({ fromMeasureEditor: true });
}

function openMeasureEditor(systemIndex: number, measureIndex: number): void {
  const sheet = state.parsedSheet;
  if (!sheet) return;
  const system = sheet.lines[systemIndex];
  if (!system || !system.measures[measureIndex]) return;

  flushPendingMeasurePatch();

  const sameMeasure =
    state.editingMeasure &&
    state.editingMeasure.systemIndex === systemIndex &&
    state.editingMeasure.measureIndex === measureIndex;

  if (sameMeasure && !el.measureEditorBar.hidden) {
    const firstInput = el.measureEditorRows.querySelector<HTMLInputElement>('.measure-track-input');
    firstInput?.focus();
    return;
  }

  const wasHidden = el.measureEditorBar.hidden;
  state.editingMeasure = {
    systemIndex,
    measureIndex,
    snapshotRawText: state.currentRawText,
  };
  el.measureEditorBar.hidden = false;

  updateMeasureEditorMeta();
  renderMeasureEditorInputs();
  updateEditingMeasureHighlight();

  if (wasHidden && state.viewMode === 'pages') {
    requestAnimationFrame(() => {
      mountSystemsInCurrentMode();
      updateEditingMeasureHighlight();
      scrollEditingMeasureIntoView();
    });
  } else {
    scrollEditingMeasureIntoView();
  }
}

function closeMeasureEditor(relayoutPages = true): void {
  flushPendingMeasurePatch();

  el.sheetSystems
    .querySelectorAll('.measure-hitbox.editing-measure')
    .forEach((node) => node.classList.remove('editing-measure'));

  const wasOpen = !el.measureEditorBar.hidden || state.editingMeasure !== null;
  state.editingMeasure = null;
  el.measureEditorBar.hidden = true;

  if (wasOpen && relayoutPages && state.viewMode === 'pages') {
    requestAnimationFrame(() => mountSystemsInCurrentMode());
  }
}

function scrollEditingMeasureIntoView(): void {
  const editing = state.editingMeasure;
  if (!editing) return;
  const renderedSys = state.renderedSystems[editing.systemIndex];
  if (!renderedSys) return;

  if (state.viewMode === 'scroll') {
    renderedSys.svg.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } else {
    const pages = Array.from(el.sheetSystems.querySelectorAll<HTMLElement>('.book-page'));
    const pageIdx = pages.findIndex((p) => p.contains(renderedSys.svg));
    if (pageIdx !== -1 && pageIdx !== state.currentPage) {
      scrollToPage(pageIdx);
    }
  }
}

function updateEditingMeasureHighlight(): void {
  el.sheetSystems
    .querySelectorAll('.measure-hitbox.editing-measure')
    .forEach((node) => node.classList.remove('editing-measure'));

  const editing = state.editingMeasure;
  if (!editing) return;
  const renderedSys = state.renderedSystems[editing.systemIndex];
  renderedSys?.svg
    .querySelector(`.measure-hitbox[data-measure="${editing.measureIndex}"]`)
    ?.classList.add('editing-measure');
}

function updateMeasureEditorMeta(): void {
  const sheet = state.parsedSheet;
  const editing = state.editingMeasure;
  if (!sheet || !editing) return;

  const system = sheet.lines[editing.systemIndex];
  const measure = system?.measures[editing.measureIndex];
  if (!system || !measure) return;

  const globalNum = getMeasureGlobalNumber(sheet, editing.systemIndex, editing.measureIndex);
  el.measureEditorBadge.textContent = `Measure #${globalNum}`;

  if (system.sectionLabel) {
    el.measureEditorSection.textContent = system.sectionLabel;
    el.measureEditorSection.hidden = false;
  } else {
    el.measureEditorSection.hidden = true;
  }

  const { beatsPerMeasure: beats, granularity: gran } = sheet.metadata;
  const activeChord = getActiveChordBeforeMeasure(sheet, editing.systemIndex, editing.measureIndex);
  const metaParts = [`${beats} beats`, `1/${gran} grid`];
  if (activeChord) {
    const fretsLabel = activeChord.frets.map((f) => (f === null ? 'x' : String(f))).join('');
    const chordLabel = activeChord.name ? `${activeChord.name} (${fretsLabel})` : fretsLabel;
    metaParts.push(`Carry chord: ${chordLabel}`);
  }
  el.measureEditorMeta.textContent = metaParts.join(' · ');

  el.btnMeasurePrev.disabled = !getAdjacentMeasure(
    sheet,
    editing.systemIndex,
    editing.measureIndex,
    -1
  );
  el.btnMeasureNext.disabled = !getAdjacentMeasure(
    sheet,
    editing.systemIndex,
    editing.measureIndex,
    1
  );
  el.btnMeasureRevert.hidden = state.currentRawText === editing.snapshotRawText;

  updateMeasureEditorWarnings();
}

function updateMeasureEditorWarnings(): void {
  const sheet = state.parsedSheet;
  const editing = state.editingMeasure;
  if (!sheet || !editing) return;

  const system = sheet.lines[editing.systemIndex];
  const trackedLines = new Set<number>(
    Object.values(system?.sourceLines ?? {})
      .filter((info): info is NonNullable<typeof info> => Boolean(info))
      .map((info) => info.lineNum)
  );

  const relevant = sheet.warnings.filter((w) => trackedLines.has(w.line));
  if (relevant.length === 0) {
    el.measureEditorWarnings.hidden = true;
    el.measureEditorWarnings.textContent = '';
    return;
  }

  el.measureEditorWarnings.hidden = false;
  el.measureEditorWarnings.textContent = relevant
    .slice(0, 2)
    .map((w) => `⚠ ${w.message}`)
    .join(' · ');
}

function renderMeasureEditorInputs(focusTrack?: TrackKey): void {
  const sheet = state.parsedSheet;
  const editing = state.editingMeasure;
  if (!sheet || !editing) return;

  const system = sheet.lines[editing.systemIndex];
  if (!system) return;

  const tracks = extractMeasureTracks(state.currentRawText, system, editing.measureIndex);
  const presentKeys = TRACK_ORDER.filter((k) => k in tracks);
  if (presentKeys.length === 0) {
    presentKeys.push('g');
  }

  el.measureEditorRows.innerHTML = '';

  let inputToFocus: HTMLInputElement | null = null;

  for (const key of presentKeys) {
    const meta = TRACK_META[key];
    const row = document.createElement('label');
    row.className = `measure-track-row ${meta.accentClass}`;

    const labelEl = document.createElement('span');
    labelEl.className = 'measure-track-label';
    labelEl.innerHTML = `
      <span>${escapeHtml(meta.label)}</span>
      <span class="measure-track-chip">${escapeHtml(meta.shortKey)}</span>
    `;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'measure-track-input';
    input.dataset.track = key;
    input.value = tracks[key] ?? '';
    input.placeholder = meta.placeholder;
    input.spellcheck = false;
    input.autocomplete = 'off';

    input.addEventListener('input', () => {
      scheduleMeasurePatch();
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        flushPendingMeasurePatch();
      }
    });

    row.appendChild(labelEl);
    row.appendChild(input);
    el.measureEditorRows.appendChild(row);

    if (focusTrack === key) {
      inputToFocus = input;
    }
  }

  // Render "+ Add <Track>" chips for tracks not yet in this system
  const sheetHasDuet = sheet.lines.some((l) => Boolean(l.sourceLines?.v2 || l.sourceLines?.l2));
  const candidateAddKeys: TrackKey[] = ['g', 'v', 'l', 't'];
  if (sheetHasDuet || presentKeys.includes('v')) {
    candidateAddKeys.push('v2');
  }
  if (sheetHasDuet || presentKeys.includes('v2')) {
    candidateAddKeys.push('l2');
  }

  const missingKeys = candidateAddKeys.filter((k) => !presentKeys.includes(k));
  el.measureEditorAddTracks.innerHTML = '';

  for (const key of missingKeys) {
    const meta = TRACK_META[key];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'measure-add-btn';
    btn.textContent = `+ ${meta.label} (${meta.shortKey})`;
    btn.addEventListener('click', () => addTrackToEditingMeasure(key));
    el.measureEditorAddTracks.appendChild(btn);
  }

  if (inputToFocus) {
    inputToFocus.focus();
  }
}

function addTrackToEditingMeasure(key: TrackKey): void {
  flushPendingMeasurePatch();
  const sheet = state.parsedSheet;
  const editing = state.editingMeasure;
  if (!sheet || !editing) return;
  const system = sheet.lines[editing.systemIndex];
  if (!system) return;

  const nextRaw = patchMeasureTracks(state.currentRawText, system, editing.measureIndex, {
    [key]: '',
  });
  state.currentRawText = nextRaw;
  el.tabSourceTextarea.value = nextRaw;
  parseAndRenderSheet({ fromMeasureEditor: true });
  renderMeasureEditorInputs(key);
}

function stepEditingMeasure(delta: -1 | 1): void {
  const sheet = state.parsedSheet;
  const editing = state.editingMeasure;
  if (!sheet || !editing) return;

  const adjacent = getAdjacentMeasure(sheet, editing.systemIndex, editing.measureIndex, delta);
  if (adjacent) {
    openMeasureEditor(adjacent.systemIndex, adjacent.measureIndex);
  }
}

function revertEditingMeasure(): void {
  const editing = state.editingMeasure;
  if (!editing) return;

  if (measureEditTimer !== null) {
    window.clearTimeout(measureEditTimer);
    measureEditTimer = null;
  }

  state.currentRawText = editing.snapshotRawText;
  el.tabSourceTextarea.value = editing.snapshotRawText;
  parseAndRenderSheet();
}

/* ============================================================================
 * UI CONTROLS & EVENT LISTENERS
 * ========================================================================== */

function applySidebarVisibility(open: boolean): void {
  state.sidebarOpen = open;
  el.sidebar.classList.toggle('collapsed', !open);
  el.btnExpandSidebar.hidden = open;
}

function applyEditorVisibility(open: boolean): void {
  state.editorOpen = open;
  el.editorPane.hidden = !open;
  el.btnToggleEditor.classList.toggle('active', open);
  el.btnToggleEditor.setAttribute('aria-pressed', String(open));
  if (state.viewMode === 'pages') {
    requestAnimationFrame(() => mountSystemsInCurrentMode());
  }
}

function applyTheme(theme: 'light' | 'dark'): void {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('tabs-theme', theme);
  el.iconMoon.hidden = theme === 'dark';
  el.iconSun.hidden = theme === 'light';
}

function setZoom(nextZoom: number): void {
  state.zoom = Math.max(0.7, Math.min(1.5, Math.round(nextZoom * 10) / 10));
  el.btnZoomReset.textContent = `${Math.round(state.zoom * 100)}%`;
  mountSystemsInCurrentMode();
}

function scrollToPage(pageIdx: number): void {
  const clamped = Math.max(0, Math.min(state.totalPages - 1, pageIdx));
  state.currentPage = clamped;
  const pages = el.sheetSystems.querySelectorAll<HTMLElement>('.book-page');
  const target = pages[clamped];
  if (target) {
    el.scoreViewport.scrollTo({ left: target.offsetLeft - 24, behavior: 'smooth' });
  }
  updatePageIndicator();
}

function updatePageIndicator(): void {
  el.pageIndicator.textContent = `Page ${state.currentPage + 1} of ${state.totalPages}`;
  el.btnPrevPage.disabled = state.currentPage <= 0;
  el.btnNextPage.disabled = state.currentPage >= state.totalPages - 1;
}

function bindEvents(): void {
  // Sidebar toggle & filters
  el.btnCollapseSidebar.addEventListener('click', () => applySidebarVisibility(false));
  el.btnExpandSidebar.addEventListener('click', () => applySidebarVisibility(true));

  el.songSearchInput.addEventListener('input', () => {
    state.searchQuery = el.songSearchInput.value;
    renderSongList();
  });

  el.filterPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      state.filter = (pill.dataset.filter as FilterType) || 'all';
      el.filterPills.forEach((p) => {
        const active = p === pill;
        p.classList.toggle('active', active);
        p.setAttribute('aria-selected', String(active));
      });
      renderSongList();
    });
  });

  // New tab & local file import
  el.btnNewSheet.addEventListener('click', () => {
    loadCustomTab(NEW_SHEET_TEMPLATE, 'Untitled Arrangement', '');
    applyEditorVisibility(true);
    el.tabSourceTextarea.focus();
  });

  el.fileUploadInput.addEventListener('change', () => {
    const file = el.fileUploadInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result ?? '');
      const baseName = file.name.replace(/\.txt$/i, '');
      const [t, a] = baseName.split('-');
      loadCustomTab(content, t || baseName, a || '');
    };
    reader.readAsText(file);
    el.fileUploadInput.value = '';
  });

  // Playback toolbar
  el.btnPlayPause.addEventListener('click', () => player.togglePlay());

  el.bpmInput.addEventListener('change', () => {
    const val = parseInt(el.bpmInput.value, 10);
    if (Number.isFinite(val)) {
      player.setBpm(val);
      el.bpmInput.value = String(player.getBpm());
    }
  });

  el.btnMuteGuitar.addEventListener('click', () => {
    state.guitarAudioEnabled = !state.guitarAudioEnabled;
    player.setMuteGuitar(!state.guitarAudioEnabled);
    el.btnMuteGuitar.classList.toggle('active', state.guitarAudioEnabled);
    el.btnMuteGuitar.setAttribute('aria-pressed', String(state.guitarAudioEnabled));
  });

  el.btnMuteVocals.addEventListener('click', () => {
    state.vocalAudioEnabled = !state.vocalAudioEnabled;
    player.setMuteVocals(!state.vocalAudioEnabled);
    el.btnMuteVocals.classList.toggle('active', state.vocalAudioEnabled);
    el.btnMuteVocals.setAttribute('aria-pressed', String(state.vocalAudioEnabled));
  });

  // View modes & engraving toggles
  el.btnModeScroll.addEventListener('click', () => {
    if (state.viewMode === 'scroll') return;
    state.viewMode = 'scroll';
    el.btnModeScroll.classList.add('active');
    el.btnModePages.classList.remove('active');
    mountSystemsInCurrentMode();
  });

  el.btnModePages.addEventListener('click', () => {
    if (state.viewMode === 'pages') return;
    state.viewMode = 'pages';
    el.btnModePages.classList.add('active');
    el.btnModeScroll.classList.remove('active');
    mountSystemsInCurrentMode();
  });

  el.btnToggleGrid.addEventListener('click', () => {
    state.showBeatGrid = !state.showBeatGrid;
    el.btnToggleGrid.classList.toggle('active', state.showBeatGrid);
    el.btnToggleGrid.setAttribute('aria-pressed', String(state.showBeatGrid));
    parseAndRenderSheet();
  });

  // Zoom controls
  el.btnZoomOut.addEventListener('click', () => setZoom(state.zoom - 0.1));
  el.btnZoomIn.addEventListener('click', () => setZoom(state.zoom + 0.1));
  el.btnZoomReset.addEventListener('click', () => setZoom(1));

  // Page mode mouse wheel & buttons
  el.btnPrevPage.addEventListener('click', () => scrollToPage(state.currentPage - 1));
  el.btnNextPage.addEventListener('click', () => scrollToPage(state.currentPage + 1));

  el.scoreViewport.addEventListener(
    'wheel',
    (e) => {
      if (state.viewMode !== 'pages') return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        scrollToPage(state.currentPage + (e.deltaY > 0 ? 1 : -1));
      }
    },
    { passive: false }
  );

  // Editor controls (debounced live engraving)
  let editTimer: number | null = null;
  const scheduleReRender = () => {
    if (editTimer !== null) window.clearTimeout(editTimer);
    editTimer = window.setTimeout(() => {
      state.currentRawText = el.tabSourceTextarea.value;
      state.currentTitle = el.editorTitleInput.value.trim() || 'Untitled Sheet';
      state.currentArtist = el.editorArtistInput.value.trim();
      parseAndRenderSheet();
    }, 120);
  };

  el.tabSourceTextarea.addEventListener('input', scheduleReRender);
  el.editorTitleInput.addEventListener('input', scheduleReRender);
  el.editorArtistInput.addEventListener('input', scheduleReRender);

  el.btnToggleEditor.addEventListener('click', () => applyEditorVisibility(!state.editorOpen));
  el.btnEditorClose.addEventListener('click', () => applyEditorVisibility(false));

  el.btnEditorFormat.addEventListener('click', () => {
    const formatted = formatSheetSource(el.tabSourceTextarea.value);
    state.currentRawText = formatted;
    el.tabSourceTextarea.value = formatted;
    parseAndRenderSheet();
    el.btnEditorFormat.textContent = 'Formatted!';
    setTimeout(() => {
      el.btnEditorFormat.textContent = 'Format';
    }, 1400);
  });

  el.btnEditorCopy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.currentRawText);
      el.btnEditorCopy.textContent = 'Copied!';
      setTimeout(() => {
        el.btnEditorCopy.textContent = 'Copy';
      }, 1400);
    } catch {
      el.tabSourceTextarea.select();
    }
  });

  el.btnEditorDownload.addEventListener('click', () => {
    const safeName = `${state.currentTitle}${state.currentArtist ? `-${state.currentArtist}` : ''}`
      .replace(/[^a-zA-Z0-9_-]+/g, '')
      .slice(0, 60) || 'GuitarTab';
    const blob = new Blob([state.currentRawText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  });

  el.btnEditorReset.addEventListener('click', () => {
    state.currentRawText = state.originalRawText;
    el.tabSourceTextarea.value = state.originalRawText;
    parseAndRenderSheet();
  });

  // Single-measure live editor controls
  el.btnMeasurePrev.addEventListener('click', () => stepEditingMeasure(-1));
  el.btnMeasureNext.addEventListener('click', () => stepEditingMeasure(1));
  el.btnMeasurePlay.addEventListener('click', () => {
    flushPendingMeasurePatch();
    if (!state.editingMeasure) return;
    player.play(state.editingMeasure.systemIndex, state.editingMeasure.measureIndex);
  });
  el.btnMeasureFormat.addEventListener('click', () => {
    flushPendingMeasurePatch();
    const formatted = formatSheetSource(state.currentRawText);
    state.currentRawText = formatted;
    el.tabSourceTextarea.value = formatted;
    parseAndRenderSheet();
    el.btnMeasureFormat.textContent = 'Formatted!';
    setTimeout(() => {
      el.btnMeasureFormat.textContent = 'Format';
    }, 1200);
  });
  el.btnMeasureRevert.addEventListener('click', () => revertEditingMeasure());
  el.btnMeasureClose.addEventListener('click', () => closeMeasureEditor());

  // Syntax guide modal
  let syntaxRendered = false;
  el.btnSyntaxGuide.addEventListener('click', () => {
    if (!syntaxRendered) {
      renderSyntaxGuideContent(el.syntaxModalBody);
      syntaxRendered = true;
    }
    el.syntaxModalBackdrop.hidden = false;
  });

  el.btnCloseSyntaxModal.addEventListener('click', () => {
    el.syntaxModalBackdrop.hidden = true;
  });

  el.syntaxModalBackdrop.addEventListener('click', (e) => {
    if (e.target === el.syntaxModalBackdrop) {
      el.syntaxModalBackdrop.hidden = true;
    }
  });

  // Print & Theme
  el.btnPrint.addEventListener('click', () => window.print());
  el.btnTheme.addEventListener('click', () => {
    applyTheme(state.theme === 'light' ? 'dark' : 'light');
  });

  // Responsive relayout in Pages mode
  let resizeTimer: number | null = null;
  window.addEventListener('resize', () => {
    if (state.viewMode !== 'pages') return;
    if (resizeTimer !== null) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => mountSystemsInCurrentMode(), 150);
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    const isTyping =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target?.isContentEditable;

    if (e.key === 'Escape') {
      if (!el.syntaxModalBackdrop.hidden) {
        el.syntaxModalBackdrop.hidden = true;
        return;
      }
      if (state.editingMeasure) {
        e.preventDefault();
        closeMeasureEditor();
        return;
      }
    }

    if (state.editingMeasure && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      stepEditingMeasure(e.key === 'ArrowRight' ? 1 : -1);
      return;
    }

    if (isTyping) return;

    if (e.code === 'Space') {
      e.preventDefault();
      player.togglePlay();
    } else if (e.key.toLowerCase() === 'e') {
      e.preventDefault();
      applyEditorVisibility(!state.editorOpen);
    } else if (e.key.toLowerCase() === 'b') {
      e.preventDefault();
      applySidebarVisibility(!state.sidebarOpen);
    } else if (state.viewMode === 'pages' && e.key === 'ArrowRight') {
      e.preventDefault();
      scrollToPage(state.currentPage + 1);
    } else if (state.viewMode === 'pages' && e.key === 'ArrowLeft') {
      e.preventDefault();
      scrollToPage(state.currentPage - 1);
    }
  });
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

void init();
