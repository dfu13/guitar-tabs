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

interface ScheduledVocalEvent {
  measureTimelineIdx: number;
  startBeat: number;
  durationBeats: number;
  midi: number;
  gainLevel: number;
  wave: OscillatorType;
}

/**
 * Lightweight Web Audio synthesizer and lookahead scheduler for GuitarSheet tabs.
 * Synthesizes plucked acoustic guitar strings (respecting active chord voicings & capo),
 * arpeggiated strums, percussive slaps/body taps, and soft vocal guide lines with
 * seamless cross-barline tie sustains.
 */
export class TabAudioPlayer {
  private ctx: AudioContext | null = null;
  private sessionGain: GainNode | null = null;
  private activeSources: Set<AudioScheduledSourceNode> = new Set();
  private sheet: ParsedSheet | null = null;
  private bpm = 96;
  private muteGuitar = false;
  private muteVocals = false;

  private isPlaying = false;
  private timerId: number | null = null;
  private rafId: number | null = null;

  private timeline: ScheduledMeasure[] = [];
  private vocalsByMeasureIdx: Map<number, ScheduledVocalEvent[]> = new Map();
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
    const clamped = Math.max(40, Math.min(260, bpm));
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

    // Immediately silence any previously playing or pre-scheduled audio to prevent overlap
    this.stopTimers();
    this.killActiveAudio();
    this.createSessionBus();

    const startIdx = Math.max(
      0,
      this.timeline.findIndex((m) => m.systemIndex === fromSystem && m.measureIndex === fromMeasure)
    );

    this.nextMeasureIdx = startIdx;
    this.startBeatOffset = this.timeline[startIdx]?.startTimeBeat ?? 0;
    this.startAudioTime = this.ctx.currentTime + 0.04;
    this.isPlaying = true;
    this.callbacks.onStateChange?.(true);

    const startEntry = this.timeline[startIdx];
    if (startEntry) {
      this.callbacks.onPlayhead?.({
        systemIndex: startEntry.systemIndex,
        measureIndex: startEntry.measureIndex,
        slot: 0,
        totalSlots: startEntry.totalSlots,
      });
    }

    this.scheduleAhead();
    this.timerId = window.setInterval(() => this.scheduleAhead(), 60);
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
    this.killActiveAudio();
    if (this.isPlaying) {
      this.isPlaying = false;
      this.callbacks.onStateChange?.(false);
    }
    this.callbacks.onPlayhead?.(null);
  }

  private createSessionBus(): void {
    if (!this.ctx) return;
    const bus = this.ctx.createGain();
    bus.gain.setValueAtTime(1, this.ctx.currentTime);
    bus.connect(this.ctx.destination);
    this.sessionGain = bus;
  }

  private killActiveAudio(): void {
    const oldBus = this.sessionGain;
    this.sessionGain = null;

    if (oldBus && this.ctx) {
      const now = this.ctx.currentTime;
      try {
        oldBus.gain.cancelScheduledValues(now);
        oldBus.gain.setValueAtTime(Math.max(0.0001, oldBus.gain.value), now);
        oldBus.gain.exponentialRampToValueAtTime(0.0001, now + 0.015);
      } catch {
        // Ignore ramp errors on closed context
      }
      window.setTimeout(() => {
        try {
          oldBus.disconnect();
        } catch {
          // Already disconnected
        }
      }, 30);
    }

    const stopTime = this.ctx ? this.ctx.currentTime + 0.018 : 0;
    for (const node of this.activeSources) {
      try {
        node.stop(stopTime);
      } catch {
        // Already stopped
      }
    }
    this.activeSources.clear();
  }

  private trackSource(node: AudioScheduledSourceNode): void {
    this.activeSources.add(node);
    node.onended = () => {
      this.activeSources.delete(node);
    };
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
    this.vocalsByMeasureIdx.clear();
    this.activeChordsByMeasure.clear();
    if (!this.sheet) return;

    const { beatsPerMeasure, granularity } = this.sheet.metadata;
    const baseSlots = beatsPerMeasure * granularity;
    let beatCursor = 0;

    // Running fretboard state across measures (0 = open string, null = muted 'X')
    let runningFrets: (number | null)[] = [0, 0, 0, 0, 0, 0];

    // Track last non-tie vocal event per voice so ties ('-') extend duration across barlines
    let lastVocal1: ScheduledVocalEvent | null = null;
    let lastVocal2: ScheduledVocalEvent | null = null;

    const pushVoiceNotes = (
      notes: VocalNote[] | undefined,
      measureTimelineIdx: number,
      measureStartBeat: number,
      keySig: import('../model/keys').KeySignature | undefined,
      vocalCapoOffset: number,
      gainLevel: number,
      wave: OscillatorType,
      prevEvent: ScheduledVocalEvent | null
    ): ScheduledVocalEvent | null => {
      if (!notes || notes.length === 0) return prevEvent;
      let latest = prevEvent;
      let bucket = this.vocalsByMeasureIdx.get(measureTimelineIdx);
      if (!bucket) {
        bucket = [];
        this.vocalsByMeasureIdx.set(measureTimelineIdx, bucket);
      }

      for (const note of notes) {
        const noteStartBeat = measureStartBeat + note.startSlot / granularity;
        const noteDurBeats = note.durationSlots / granularity;

        if (note.isTie) {
          if (latest) {
            const extendedEnd = Math.max(
              latest.startBeat + latest.durationBeats,
              noteStartBeat + noteDurBeats
            );
            latest.durationBeats = extendedEnd - latest.startBeat;
          }
          continue;
        }

        if (note.pitch === null) continue;
        const ev: ScheduledVocalEvent = {
          measureTimelineIdx,
          startBeat: noteStartBeat,
          durationBeats: noteDurBeats,
          midi: vocalPitchToMidi(note.pitch, keySig, note.accidental, vocalCapoOffset),
          gainLevel,
          wave,
        };
        bucket.push(ev);
        latest = ev;
      }

      return latest;
    };

    for (const system of this.sheet.lines) {
      const vocalCapoOffset = this.computeVocalCapoOffset(system.keySignature);
      for (const measure of system.measures) {
        const measureTimelineIdx = this.timeline.length;
        const key = `${system.index}:${measure.index}`;
        this.activeChordsByMeasure.set(key, [...runningFrets]);

        if (measure.guitar) {
          for (const slot of measure.guitar) {
            if (slot.chord) {
              runningFrets = applyChordFrets(runningFrets, slot.chord.frets);
            }
          }
        }

        lastVocal1 = pushVoiceNotes(
          measure.vocals1,
          measureTimelineIdx,
          beatCursor,
          system.keySignature,
          vocalCapoOffset,
          0.145,
          'triangle',
          lastVocal1
        );
        lastVocal2 = pushVoiceNotes(
          measure.vocals2,
          measureTimelineIdx,
          beatCursor,
          system.keySignature,
          vocalCapoOffset,
          0.115,
          'sine',
          lastVocal2
        );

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
      const measureTimelineIdx = this.nextMeasureIdx;
      const entry = this.timeline[measureTimelineIdx];
      this.scheduleMeasure(entry, measureTimelineIdx);
      this.nextMeasureIdx++;
    }

    if (this.getCurrentBeat() > this.totalBeats + 0.5) {
      this.stop();
    }
  }

  private scheduleMeasure(entry: ScheduledMeasure, measureTimelineIdx: number): void {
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
      const subdivisionSec = secPerBeat / entry.slotsPerBeat;

      for (const slot of measure.guitar) {
        if (slot.chord) {
          currentFrets = applyChordFrets(currentFrets, slot.chord.frets);
        }
        const slotBeat = entry.startTimeBeat + slot.position / entry.slotsPerBeat;
        const when = this.beatToAudioTime(slotBeat);
        if (when < this.ctx.currentTime - 0.05) continue;

        for (const ev of slot.events) {
          this.triggerGuitarEvent(ev, currentFrets, capo, when, subdivisionSec);
        }
      }
    }

    // Schedule Vocal 1 & Vocal 2 tracks (with cross-barline ties already merged)
    if (!this.muteVocals) {
      const vocalEvents = this.vocalsByMeasureIdx.get(measureTimelineIdx);
      if (vocalEvents) {
        for (const ev of vocalEvents) {
          const when = this.beatToAudioTime(ev.startBeat);
          if (when < this.ctx.currentTime - 0.05) continue;
          const durSec = Math.max(0.07, ev.durationBeats * secPerBeat * 0.94);
          this.playVocalTone(midiToFreq(ev.midi), when, durSec, ev.gainLevel, ev.wave);
        }
      }
    }
  }

  /**
   * Determine whether vocal notes are already written in concert pitch (guitar shape + capo)
   * or in capo-relative guitar shape pitch, so audio playback always harmonizes in tune.
   */
  private computeVocalCapoOffset(keySig: import('../model/keys').KeySignature | undefined): number {
    if (!this.sheet) return 0;
    const capo = this.sheet.metadata.capoFret ?? 0;
    if (capo === 0 || !keySig) return capo;

    const guitarWrittenTonic = inferGuitarWrittenTonic(this.sheet);
    if (guitarWrittenTonic === null) return 0;

    const soundingGuitarTonic = ((guitarWrittenTonic + capo) % 12 + 12) % 12;
    if (keySig.majorTonicSemitone === soundingGuitarTonic) {
      return 0;
    }
    if (keySig.majorTonicSemitone === guitarWrittenTonic) {
      return capo;
    }
    return 0;
  }

  private triggerGuitarEvent(
    ev: GuitarEvent,
    frets: (number | null)[],
    capo: number,
    when: number,
    subdivisionSec: number
  ): void {
    switch (ev.kind) {
      case 'pluck': {
        const idx = ev.string - 1;
        const fret = frets[idx];
        if (fret === null || fret === undefined) return;
        const midi = OPEN_STRING_MIDI[idx] + fret + capo;
        this.playPluckedString(midiToFreq(midi), when, 0.09);
        break;
      }
      case 'fret': {
        const idx = ev.string - 1;
        const fretNum = parseInt(ev.fret, 10);
        if (!Number.isFinite(fretNum)) return;
        const midi = OPEN_STRING_MIDI[idx] + fretNum + capo;
        this.playPluckedString(midiToFreq(midi), when, 0.1);
        break;
      }
      case 'strum': {
        const strumPass = (fromStr: number, toStr: number, startTime: number, gainScale: number) => {
          const step = fromStr <= toStr ? 1 : -1;
          const strumDelay = 0.011;
          let offset = 0;
          for (let s = fromStr; step > 0 ? s <= toStr : s >= toStr; s += step) {
            const idx = s - 1;
            const fret = frets[idx];
            if (fret !== null && fret !== undefined) {
              const midi = OPEN_STRING_MIDI[idx] + fret + capo;
              this.playPluckedString(midiToFreq(midi), startTime + offset, gainScale);
              offset += strumDelay;
            }
          }
        };

        if (ev.style === 'normal') {
          strumPass(ev.fromString, ev.toString, when, 0.052);
        } else {
          // '<' = downstroke immediately followed half a subdivision later by return upstroke
          strumPass(ev.fromString, ev.toString, when, 0.052);
          strumPass(ev.toString, ev.fromString, when + subdivisionSec * 0.5, 0.042);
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
    if (!this.ctx || !this.sessionGain) return;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc1.type = 'triangle';
    osc2.type = 'sawtooth';
    osc1.frequency.setValueAtTime(freq, when);
    osc2.frequency.setValueAtTime(freq * 1.001, when);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(3800, freq * 5.8), when);
    filter.frequency.exponentialRampToValueAtTime(Math.max(300, freq * 1.35), when + 0.65);
    filter.Q.value = 1.1;

    const osc2Gain = this.ctx.createGain();
    osc2Gain.gain.value = 0.22;

    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(volume, when + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0006, when + 1.1);

    osc1.connect(filter);
    osc2.connect(osc2Gain);
    osc2Gain.connect(filter);
    filter.connect(gain);
    gain.connect(this.sessionGain);

    this.trackSource(osc1);
    this.trackSource(osc2);
    osc1.start(when);
    osc2.start(when);
    osc1.stop(when + 1.15);
    osc2.stop(when + 1.15);
  }

  private playPercussionSlap(when: number): void {
    if (!this.ctx || !this.sessionGain) return;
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
    gain.gain.setValueAtTime(0.095, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.045);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sessionGain);
    this.trackSource(noise);
    noise.start(when);
  }

  private playBodyTap(when: number): void {
    if (!this.ctx || !this.sessionGain) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, when);
    osc.frequency.exponentialRampToValueAtTime(58, when + 0.09);

    gain.gain.setValueAtTime(0.13, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.1);

    osc.connect(gain);
    gain.connect(this.sessionGain);
    this.trackSource(osc);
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
    if (!this.ctx || !this.sessionGain) return;
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = wave;
    osc.frequency.setValueAtTime(freq, when);

    filter.type = 'lowpass';
    filter.frequency.value = 1650;

    const attackEnd = when + 0.012;
    const releaseStart = when + Math.max(0.02, durSec - 0.035);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(volume, attackEnd);
    gain.gain.linearRampToValueAtTime(volume * 0.82, releaseStart);
    gain.gain.exponentialRampToValueAtTime(0.0008, when + durSec + 0.035);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sessionGain);

    this.trackSource(osc);
    osc.start(when);
    osc.stop(when + durSec + 0.045);
  }

  private startPlayheadLoop(): void {
    const tick = () => {
      if (!this.isPlaying || !this.sheet) return;
      const beat = Math.max(this.startBeatOffset, this.getCurrentBeat());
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

const DIATONIC_LETTERS = ['c', 'd', 'e', 'f', 'g', 'a', 'b'];

function vocalPitchToMidi(
  staffPitch: number,
  keySig: import('../model/keys').KeySignature | undefined,
  inlineAcc: import('../model/keys').AccidentalKind | undefined,
  capoOffset: number
): number {
  const diatonicStep = Math.round(staffPitch * 2);
  const octave = Math.floor(diatonicStep / 7);
  const degree = ((diatonicStep % 7) + 7) % 7;
  const letter = DIATONIC_LETTERS[degree];

  let accidentalShift = 0;
  if (inlineAcc === 'sharp') accidentalShift = 1;
  else if (inlineAcc === 'flat') accidentalShift = -1;
  else if (inlineAcc === 'natural') accidentalShift = 0;
  else if (keySig) accidentalShift = keySig.accidentals[letter] ?? 0;

  return 60 + octave * 12 + C_MAJOR_SEMITONES[degree] + accidentalShift + capoOffset;
}

const MAJOR_CHORD_PROFILES: { tonic: number; roots: string[] }[] = [
  { tonic: 0, roots: ['C', 'F', 'G', 'Am', 'Dm', 'Em'] },
  { tonic: 7, roots: ['G', 'C', 'D', 'Em', 'Am', 'Bm'] },
  { tonic: 2, roots: ['D', 'G', 'A', 'Bm', 'Em', 'F#m'] },
  { tonic: 9, roots: ['A', 'D', 'E', 'F#m', 'Bm', 'C#m'] },
  { tonic: 4, roots: ['E', 'A', 'B', 'C#m', 'F#m', 'G#m'] },
  { tonic: 11, roots: ['B', 'E', 'F#', 'G#m', 'C#m', 'D#m'] },
  { tonic: 5, roots: ['F', 'Bb', 'C', 'Dm', 'Gm', 'Am'] },
];

function inferGuitarWrittenTonic(sheet: ParsedSheet): number | null {
  const counts = new Map<string, number>();
  for (const sys of sheet.lines) {
    for (const m of sys.measures) {
      if (!m.guitar) continue;
      for (const slot of m.guitar) {
        const name = slot.chord?.name;
        if (!name) continue;
        const match = name.match(/^([A-G][#b]?m?)/);
        if (match) {
          counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
        }
      }
    }
  }
  if (counts.size === 0) return null;

  let bestTonic: number | null = null;
  let bestScore = 0;
  for (const profile of MAJOR_CHORD_PROFILES) {
    let score = 0;
    for (const r of profile.roots) {
      score += counts.get(r) ?? 0;
    }
    if (score > bestScore) {
      bestScore = score;
      bestTonic = profile.tonic;
    }
  }
  return bestTonic;
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}
