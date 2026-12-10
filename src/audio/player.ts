import type { GuitarEvent, ParsedSheet, VocalNote } from '../model/types';

// Standard tuning E2, A2, D3, G3, B3, E4 (string 1 = index 0, string 6 = index 5)
const OPEN_STRING_MIDI = [40, 45, 50, 55, 59, 64];
const C_MAJOR_SEMITONES = [0, 2, 4, 5, 7, 9, 11];

export interface PlayheadPosition {
  systemIndex: number;
  measureIndex: number;
  slot: number;
  totalSlots: number;
}

export interface PlayerCallbacks {
  onPlayhead?: (pos: PlayheadPosition | null) => void;
  onStateChange?: (playing: boolean) => void;
}

interface ScheduledMeasure {
  systemIndex: number;
  measureIndex: number;
  startTimeBeat: number;
  totalSlots: number;
  slotsPerBeat: number;
}

/**
 * Lightweight Web Audio synthesizer and lookahead scheduler for GuitarSheet tabs.
 * Synthesizes plucked acoustic guitar strings (respecting active chord voicings & capo),
 * arpeggiated strums, percussive slaps/body taps, and soft vocal guide lines.
 */
export class TabAudioPlayer {
  private ctx: AudioContext | null = null;
  private sheet: ParsedSheet | null = null;
  private bpm = 96;
  private muteGuitar = false;
  private muteVocals = false;

  private isPlaying = false;
  private timerId: number | null = null;
  private rafId: number | null = null;

  private timeline: ScheduledMeasure[] = [];
  private activeChordsByMeasure: Map<string, (number | null)[]> = new Map();
  private startAudioTime = 0;
  private startBeatOffset = 0;
  private nextMeasureIdx = 0;
  private totalBeats = 0;

  private callbacks: PlayerCallbacks;

  constructor(callbacks: PlayerCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public setSheet(sheet: ParsedSheet): void {
    const wasPlaying = this.isPlaying;
    this.stop();
    this.sheet = sheet;
    this.buildTimeline();
    if (wasPlaying) {
      this.play();
    }
  }

  public setBpm(bpm: number): void {
    const clamped = Math.max(40, Math.min(200, bpm));
    if (this.isPlaying && this.ctx) {
      const currentBeat = this.getCurrentBeat();
      this.bpm = clamped;
      this.startBeatOffset = currentBeat;
      this.startAudioTime = this.ctx.currentTime;
    } else {
      this.bpm = clamped;
    }
  }

  public getBpm(): number {
    return this.bpm;
  }

  public setMuteGuitar(muted: boolean): void {
    this.muteGuitar = muted;
  }

  public setMuteVocals(muted: boolean): void {
    this.muteVocals = muted;
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public play(fromSystem = 0, fromMeasure = 0): void {
    if (!this.sheet || this.timeline.length === 0) return;

    this.ensureAudioContext();
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    this.stopTimers();

    const startIdx = Math.max(
      0,
      this.timeline.findIndex((m) => m.systemIndex === fromSystem && m.measureIndex === fromMeasure)
    );

    this.nextMeasureIdx = startIdx;
    this.startBeatOffset = this.timeline[startIdx]?.startTimeBeat ?? 0;
    this.startAudioTime = this.ctx.currentTime + 0.05;
    this.isPlaying = true;
    this.callbacks.onStateChange?.(true);

    this.scheduleAhead();
    this.timerId = window.setInterval(() => this.scheduleAhead(), 80);
    this.startPlayheadLoop();
  }

  public togglePlay(): void {
    if (this.isPlaying) {
      this.stop();
    } else {
      this.play();
    }
  }

  public stop(): void {
    this.stopTimers();
    if (this.isPlaying) {
      this.isPlaying = false;
      this.callbacks.onStateChange?.(false);
    }
    this.callbacks.onPlayhead?.(null);
  }

  private stopTimers(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private ensureAudioContext(): void {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
  }

  private buildTimeline(): void {
    this.timeline = [];
    this.activeChordsByMeasure.clear();
    if (!this.sheet) return;

    const { beatsPerMeasure, granularity } = this.sheet.metadata;
    const baseSlots = beatsPerMeasure * granularity;
    let beatCursor = 0;

    // Running fretboard state across measures (0 = open string, null = muted 'X')
    let runningFrets: (number | null)[] = [0, 0, 0, 0, 0, 0];

    for (const system of this.sheet.lines) {
      for (const measure of system.measures) {
        const key = `${system.index}:${measure.index}`;
        this.activeChordsByMeasure.set(key, [...runningFrets]);

        if (measure.guitar) {
          for (const slot of measure.guitar) {
            if (slot.chord) {
              runningFrets = applyChordFrets(runningFrets, slot.chord.frets);
            }
          }
        }

        this.timeline.push({
          systemIndex: system.index,
          measureIndex: measure.index,
          startTimeBeat: beatCursor,
          totalSlots: baseSlots,
          slotsPerBeat: granularity,
        });

        beatCursor += beatsPerMeasure;
      }
    }

    this.totalBeats = beatCursor;
  }

  private getCurrentBeat(): number {
    if (!this.ctx) return this.startBeatOffset;
    const elapsedSec = this.ctx.currentTime - this.startAudioTime;
    return this.startBeatOffset + (elapsedSec * this.bpm) / 60;
  }

  private beatToAudioTime(beat: number): number {
    return this.startAudioTime + ((beat - this.startBeatOffset) * 60) / this.bpm;
  }

  private scheduleAhead(): void {
    if (!this.isPlaying || !this.ctx || !this.sheet) return;
    const lookaheadBeats = (0.35 * this.bpm) / 60;
    const horizonBeat = this.getCurrentBeat() + lookaheadBeats;

    while (
      this.nextMeasureIdx < this.timeline.length &&
      this.timeline[this.nextMeasureIdx].startTimeBeat <= horizonBeat
    ) {
      const entry = this.timeline[this.nextMeasureIdx];
      this.scheduleMeasure(entry);
      this.nextMeasureIdx++;
    }

    if (this.getCurrentBeat() > this.totalBeats + 0.5) {
      this.stop();
    }
  }

  private scheduleMeasure(entry: ScheduledMeasure): void {
    if (!this.sheet || !this.ctx) return;
    const system = this.sheet.lines[entry.systemIndex];
    const measure = system?.measures[entry.measureIndex];
    if (!measure) return;

    const capo = this.sheet.metadata.capoFret ?? 0;
    const secPerBeat = 60 / this.bpm;

    // Schedule Guitar track
    if (!this.muteGuitar && measure.guitar) {
      const key = `${entry.systemIndex}:${entry.measureIndex}`;
      let currentFrets = [...(this.activeChordsByMeasure.get(key) ?? [0, 0, 0, 0, 0, 0])];

      for (const slot of measure.guitar) {
        if (slot.chord) {
          currentFrets = applyChordFrets(currentFrets, slot.chord.frets);
        }
        const slotBeat = entry.startTimeBeat + slot.position / entry.slotsPerBeat;
        const when = this.beatToAudioTime(slotBeat);
        if (when < this.ctx.currentTime - 0.05) continue;

        for (const ev of slot.events) {
          this.triggerGuitarEvent(ev, currentFrets, capo, when);
        }
      }
    }

    // Schedule Vocal 1 & Vocal 2 tracks
    if (!this.muteVocals) {
      if (measure.vocals1) {
        this.scheduleVocalNotes(measure.vocals1, entry, capo, secPerBeat, 0.11, 'triangle');
      }
      if (measure.vocals2) {
        this.scheduleVocalNotes(measure.vocals2, entry, capo, secPerBeat, 0.09, 'sine');
      }
    }
  }

  private scheduleVocalNotes(
    notes: VocalNote[],
    entry: ScheduledMeasure,
    capo: number,
    secPerBeat: number,
    gainLevel: number,
    wave: OscillatorType
  ): void {
    if (!this.ctx) return;
    for (const note of notes) {
      if (note.isTie || note.pitch === null) continue;
      const slotBeat = entry.startTimeBeat + note.startSlot / entry.slotsPerBeat;
      const when = this.beatToAudioTime(slotBeat);
      if (when < this.ctx.currentTime - 0.05) continue;

      const durSec = Math.max(0.08, (note.durationSlots / entry.slotsPerBeat) * secPerBeat * 0.92);
      const midi = vocalPitchToMidi(note.pitch, capo);
      this.playVocalTone(midiToFreq(midi), when, durSec, gainLevel, wave);
    }
  }

  private triggerGuitarEvent(
    ev: GuitarEvent,
    frets: (number | null)[],
    capo: number,
    when: number
  ): void {
    switch (ev.kind) {
      case 'pluck': {
        const idx = ev.string - 1;
        const fret = frets[idx];
        if (fret === null || fret === undefined) return;
        const midi = OPEN_STRING_MIDI[idx] + fret + capo;
        this.playPluckedString(midiToFreq(midi), when, 0.16);
        break;
      }
      case 'fret': {
        const idx = ev.string - 1;
        const fretNum = parseInt(ev.fret, 10);
        if (!Number.isFinite(fretNum)) return;
        const midi = OPEN_STRING_MIDI[idx] + fretNum + capo;
        this.playPluckedString(midiToFreq(midi), when, 0.18);
        break;
      }
      case 'strum': {
        const step = ev.fromString <= ev.toString ? 1 : -1;
        const strumDelay = ev.style === 'soft' ? 0.018 : 0.013;
        const gainScale = ev.style === 'soft' ? 0.075 : 0.11;
        let offset = 0;
        for (let s = ev.fromString; step > 0 ? s <= ev.toString : s >= ev.toString; s += step) {
          const idx = s - 1;
          const fret = frets[idx];
          if (fret !== null && fret !== undefined) {
            const midi = OPEN_STRING_MIDI[idx] + fret + capo;
            this.playPluckedString(midiToFreq(midi), when + offset, gainScale);
            offset += strumDelay;
          }
        }
        break;
      }
      case 'mute':
        this.playPercussionSlap(when);
        break;
      case 'tap':
        this.playBodyTap(when);
        break;
    }
  }

  /**
   * Warm acoustic guitar pluck synthesis (filtered saw/triangle pair with fast woody decay).
   */
  private playPluckedString(freq: number, when: number, volume: number): void {
    if (!this.ctx) return;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc1.type = 'triangle';
    osc2.type = 'sawtooth';
    osc1.frequency.setValueAtTime(freq, when);
    osc2.frequency.setValueAtTime(freq * 1.001, when);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(4200, freq * 6.5), when);
    filter.frequency.exponentialRampToValueAtTime(Math.max(320, freq * 1.4), when + 0.65);
    filter.Q.value = 1.2;

    const osc2Gain = this.ctx.createGain();
    osc2Gain.gain.value = 0.25;

    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(volume, when + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0008, when + 1.15);

    osc1.connect(filter);
    osc2.connect(osc2Gain);
    osc2Gain.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);

    osc1.start(when);
    osc2.start(when);
    osc1.stop(when + 1.2);
    osc2.stop(when + 1.2);
  }

  private playPercussionSlap(when: number): void {
    if (!this.ctx) return;
    const bufferSize = Math.floor(this.ctx.sampleRate * 0.045);
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.25));
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800;
    filter.Q.value = 1.4;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.18, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.045);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    noise.start(when);
  }

  private playBodyTap(when: number): void {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, when);
    osc.frequency.exponentialRampToValueAtTime(58, when + 0.09);

    gain.gain.setValueAtTime(0.24, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.1);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(when);
    osc.stop(when + 0.11);
  }

  private playVocalTone(
    freq: number,
    when: number,
    durSec: number,
    volume: number,
    wave: OscillatorType
  ): void {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = wave;
    osc.frequency.setValueAtTime(freq, when);

    filter.type = 'lowpass';
    filter.frequency.value = 1600;

    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(volume, when + 0.025);
    gain.gain.setValueAtTime(volume * 0.85, when + Math.max(0.03, durSec - 0.04));
    gain.gain.exponentialRampToValueAtTime(0.0008, when + durSec + 0.04);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);

    osc.start(when);
    osc.stop(when + durSec + 0.05);
  }

  private startPlayheadLoop(): void {
    const tick = () => {
      if (!this.isPlaying || !this.sheet) return;
      const beat = this.getCurrentBeat();
      if (beat >= 0 && beat < this.totalBeats) {
        const entry = this.findMeasureAtBeat(beat);
        if (entry) {
          const localBeat = beat - entry.startTimeBeat;
          const slot = localBeat * entry.slotsPerBeat;
          this.callbacks.onPlayhead?.({
            systemIndex: entry.systemIndex,
            measureIndex: entry.measureIndex,
            slot,
            totalSlots: entry.totalSlots,
          });
        }
      }
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private findMeasureAtBeat(beat: number): ScheduledMeasure | null {
    // Binary search for current measure
    let lo = 0;
    let hi = this.timeline.length - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.timeline[mid].startTimeBeat <= beat) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return this.timeline[best] ?? null;
  }
}

function applyChordFrets(prev: (number | null)[], chordFrets: (string | null)[]): (number | null)[] {
  return prev.map((existing, i) => {
    const token = chordFrets[i];
    if (token === null || token === undefined) return existing;
    if (token.toUpperCase() === 'X') return null;
    const parsed = parseInt(token, 10);
    return Number.isFinite(parsed) ? parsed : existing;
  });
}

function vocalPitchToMidi(staffPitch: number, capo: number): number {
  const diatonicStep = Math.round(staffPitch * 2);
  const octave = Math.floor(diatonicStep / 7);
  const degree = ((diatonicStep % 7) + 7) % 7;
  return 60 + octave * 12 + C_MAJOR_SEMITONES[degree] + capo;
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}
