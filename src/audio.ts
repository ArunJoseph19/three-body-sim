/**
 * Real-Time Web Audio & Spotify Sync Engine
 *
 * Captures live 60fps FFT spectrum (Bass, Mid, Treble + Beat Onsets) from:
 *  - Browser Tab Audio (Spotify Web Player, YouTube, Apple Music, etc.)
 *  - Microphone / Room Audio (Spotify Desktop app, speakers, mobile)
 *  - Local Audio Files (MP3 / WAV / OGG / FLAC via picker or drag-and-drop)
 *
 * Also safely parses Spotify share links into compact dark embed URLs.
 */

export type AudioSourceKind = 'none' | 'tab' | 'mic' | 'file';
export type MusicMotionMode = 'symphony' | 'pulse' | 'groove';

export interface AudioFeatures {
  active: boolean;
  source: AudioSourceKind;
  sourceLabel: string;
  /** 0..1 smoothed sub-bass & kick energy (24 - 155 Hz) */
  bass: number;
  /** 0..1 smoothed melody & vocal energy (155 - 2200 Hz) */
  mid: number;
  /** 0..1 smoothed hi-hat & sparkle energy (2200 - 12000 Hz) */
  treble: number;
  /** 0..1 positive attack flux per band for punchy directional impulses */
  bassFlux: number;
  midFlux: number;
  trebleFlux: number;
  /** -1..+1 relative pitch centroid within the melodic mid band (low vs high notes) */
  midCentroid: number;
  /** 0..1 overall weighted musical energy */
  energy: number;
  /** 0..1 sharp decaying beat-onset envelope */
  beat: number;
  /** True on the exact animation frame a beat drop triggers */
  beatTriggered: boolean;
}

const IDLE_FEATURES: AudioFeatures = {
  active: false,
  source: 'none',
  sourceLabel: 'Off',
  bass: 0,
  mid: 0,
  treble: 0,
  bassFlux: 0,
  midFlux: 0,
  trebleFlux: 0,
  midCentroid: 0,
  energy: 0,
  beat: 0,
  beatTriggered: false,
};

/**
 * Safely parse any Spotify track / playlist / album / artist URL or URI
 * into an official dark-theme Spotify iframe embed URL.
 */
export function parseSpotifyEmbedUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Match https://open.spotify.com/(intl-xx/)?(track|playlist|album|artist)/<id>
  const urlMatch = trimmed.match(
    /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|playlist|album|artist)\/([A-Za-z0-9]{10,40})/i
  );
  if (urlMatch) {
    const kind = urlMatch[1].toLowerCase();
    const id = urlMatch[2];
    return `https://open.spotify.com/embed/${kind}/${id}?utm_source=generator&theme=0`;
  }

  // Match spotify:track:<id>
  const uriMatch = trimmed.match(
    /^spotify:(track|playlist|album|artist):([A-Za-z0-9]{10,40})$/i
  );
  if (uriMatch) {
    const kind = uriMatch[1].toLowerCase();
    const id = uriMatch[2];
    return `https://open.spotify.com/embed/${kind}/${id}?utm_source=generator&theme=0`;
  }

  return null;
}

export class MusicSyncEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private sourceNode: AudioNode | null = null;
  private stream: MediaStream | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private objectUrl: string | null = null;

  private freqData: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(512));
  private sourceKind: AudioSourceKind = 'none';
  private sourceLabel = 'Off';

  // Smoothed band values & adaptive auto-gain state
  private smoothBass = 0;
  private smoothMid = 0;
  private smoothTreble = 0;
  private smoothBassFlux = 0;
  private smoothMidFlux = 0;
  private smoothTrebleFlux = 0;
  private smoothMidCentroid = 0;
  private smoothEnergy = 0;
  private beatEnvelope = 0;

  private rollingBassAvg = 0.18;
  private rollingPeak = 0.45;
  private prevRawBass = 0;
  private prevRawMid = 0;
  private prevRawTreble = 0;
  private lastBeatMs = 0;

  private onEndedCallback: (() => void) | null = null;

  public setOnEnded(cb: () => void): void {
    this.onEndedCallback = cb;
  }

  public isActive(): boolean {
    return this.sourceKind !== 'none' && this.analyser !== null;
  }

  public getSourceKind(): AudioSourceKind {
    return this.sourceKind;
  }

  public getSourceLabel(): string {
    return this.sourceLabel;
  }

  public isFilePaused(): boolean {
    return this.audioEl ? this.audioEl.paused : true;
  }

  public toggleFilePlayback(): boolean {
    if (!this.audioEl) return false;
    if (this.audioEl.paused) {
      void this.audioEl.play();
      return true;
    }
    this.audioEl.pause();
    return false;
  }

  private ensureAudioContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtxCtor();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (!this.analyser) {
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.72;
      this.freqData = new Uint8Array(
        new ArrayBuffer(this.analyser.frequencyBinCount)
      );
    }
    return this.ctx;
  }

  private resetFilters(): void {
    this.smoothBass = 0;
    this.smoothMid = 0;
    this.smoothTreble = 0;
    this.smoothBassFlux = 0;
    this.smoothMidFlux = 0;
    this.smoothTrebleFlux = 0;
    this.smoothMidCentroid = 0;
    this.smoothEnergy = 0;
    this.beatEnvelope = 0;
    this.rollingBassAvg = 0.16;
    this.rollingPeak = 0.4;
    this.prevRawBass = 0;
    this.prevRawMid = 0;
    this.prevRawTreble = 0;
    this.lastBeatMs = 0;
  }

  /** Stop any active audio stream or file cleanly */
  public stop(): void {
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore already-disconnected node
      }
      this.sourceNode = null;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.stream = null;
    }

    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.src = '';
      this.audioEl = null;
    }

    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }

    this.sourceKind = 'none';
    this.sourceLabel = 'Off';
    this.resetFilters();
  }

  /**
   * Capture stereo audio directly from another browser tab (e.g. open.spotify.com,
   * YouTube, SoundCloud, Apple Music). Discards video track immediately.
   */
  public async startTabCapture(): Promise<void> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error(
        'Tab audio capture is not supported in this browser. Try Mic / Speakers or drop an audio file.'
      );
    }

    this.stop();

    const constraints: DisplayMediaStreamOptions = {
      video: true,
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      } as MediaTrackConstraints,
    };

    const stream = await navigator.mediaDevices.getDisplayMedia(constraints);

    // Immediately drop video tracks—we only need the clean stereo audio stream
    for (const vTrack of stream.getVideoTracks()) {
      vTrack.stop();
      stream.removeTrack(vTrack);
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      for (const t of stream.getTracks()) t.stop();
      throw new Error(
        'No audio track was shared. Pick your Spotify tab and enable "Also share tab audio".'
      );
    }

    const ctx = this.ensureAudioContext();
    const audioOnlyStream = new MediaStream(audioTracks);
    const node = ctx.createMediaStreamSource(audioOnlyStream);
    node.connect(this.analyser!);

    this.stream = audioOnlyStream;
    this.sourceNode = node;
    this.sourceKind = 'tab';
    const rawLabel = audioTracks[0].label || 'Browser Tab Audio';
    this.sourceLabel =
      rawLabel.length > 28 ? `${rawLabel.slice(0, 26)}…` : rawLabel;
    this.resetFilters();

    audioTracks[0].onended = () => {
      this.stop();
      this.onEndedCallback?.();
    };
  }

  /**
   * Capture room / speaker audio via microphone (works with Spotify Desktop app,
   * phones, Safari, and external speakers).
   */
  public async startMicCapture(): Promise<void> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone access is unavailable in this browser.');
    }

    this.stop();

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    const ctx = this.ensureAudioContext();
    const node = ctx.createMediaStreamSource(stream);
    node.connect(this.analyser!);

    this.stream = stream;
    this.sourceNode = node;
    this.sourceKind = 'mic';
    this.sourceLabel = 'Mic / Room Audio';
    this.resetFilters();

    const track = stream.getAudioTracks()[0];
    if (track) {
      track.onended = () => {
        this.stop();
        this.onEndedCallback?.();
      };
    }
  }

  /** Play and analyze a local audio file (MP3, WAV, OGG, FLAC, M4A) */
  public async startAudioFile(file: File): Promise<void> {
    this.stop();

    const ctx = this.ensureAudioContext();
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    audio.src = url;
    audio.loop = true;
    audio.crossOrigin = 'anonymous';

    const node = ctx.createMediaElementSource(audio);
    node.connect(this.analyser!);
    this.analyser!.connect(ctx.destination);

    this.audioEl = audio;
    this.objectUrl = url;
    this.sourceNode = node;
    this.sourceKind = 'file';
    const cleanName = file.name.replace(/\.[^.]+$/, '');
    this.sourceLabel =
      cleanName.length > 26 ? `${cleanName.slice(0, 24)}…` : cleanName;
    this.resetFilters();

    await audio.play();
  }

  /** Sample real-time FFT spectrum and beat transients every animation frame */
  public sample(frameDtSec: number, sensitivity = 1.0): AudioFeatures {
    if (!this.isActive() || !this.analyser || !this.ctx) {
      return IDLE_FEATURES;
    }

    this.analyser.getByteFrequencyData(this.freqData);

    const nyquist = this.ctx.sampleRate * 0.5;
    const binCount = this.freqData.length;
    const hzToBin = (hz: number) =>
      Math.max(0, Math.min(binCount - 1, Math.round((hz / nyquist) * binCount)));

    const b0 = hzToBin(24);
    const b1 = Math.max(b0 + 1, hzToBin(155));
    const m1 = Math.max(b1 + 1, hzToBin(2200));
    const t1 = Math.max(m1 + 1, hzToBin(12000));

    const bandAvg = (start: number, end: number): number => {
      let sum = 0;
      const count = Math.max(1, end - start);
      for (let i = start; i < end; i++) {
        sum += this.freqData[i];
      }
      return sum / (count * 255);
    };

    const rawBass = bandAvg(b0, b1);
    const rawMid = bandAvg(b1, m1);
    const rawTreble = bandAvg(m1, t1);
    const rawEnergy = rawBass * 0.52 + rawMid * 0.34 + rawTreble * 0.14;

    // Spectral pitch centroid inside melodic mid-band (-1 = low vocals/chords, +1 = bright high melody)
    let midWeightSum = 0;
    let midWeightedPos = 0;
    const midSpan = Math.max(1, m1 - b1);
    for (let i = b1; i < m1; i++) {
      const val = this.freqData[i];
      if (val > 8) {
        const logPos = Math.log1p(i - b1) / Math.log1p(midSpan);
        midWeightSum += val;
        midWeightedPos += val * logPos;
      }
    }
    const rawCentroid =
      midWeightSum > 30 ? (midWeightedPos / midWeightSum) * 2 - 1 : 0;

    // Adaptive automatic gain control so quiet and loud tracks both look rich
    const peakDecay = 1 - Math.exp(-0.22 * frameDtSec);
    if (rawEnergy > this.rollingPeak) {
      this.rollingPeak = this.rollingPeak * 0.8 + rawEnergy * 0.2;
    } else {
      this.rollingPeak += (Math.max(0.22, rawEnergy) - this.rollingPeak) * peakDecay;
    }

    const gain = (0.72 / Math.max(this.rollingPeak, 0.18)) * sensitivity;
    const normBass = Math.min(1, rawBass * gain * 1.15);
    const normMid = Math.min(1, rawMid * gain * 1.25);
    const normTreble = Math.min(1, rawTreble * gain * 1.55);
    const normEnergy = Math.min(1, rawEnergy * gain * 1.15);

    // Fast attack, silky release smoothing
    const attack = 1 - Math.exp(-26 * frameDtSec);
    const release = 1 - Math.exp(-7.5 * frameDtSec);

    this.smoothBass +=
      (normBass - this.smoothBass) * (normBass > this.smoothBass ? attack : release);
    this.smoothMid +=
      (normMid - this.smoothMid) * (normMid > this.smoothMid ? attack : release);
    this.smoothTreble +=
      (normTreble - this.smoothTreble) *
      (normTreble > this.smoothTreble ? attack : release);
    this.smoothEnergy +=
      (normEnergy - this.smoothEnergy) *
      (normEnergy > this.smoothEnergy ? attack : release);
    this.smoothMidCentroid +=
      (rawCentroid - this.smoothMidCentroid) * (1 - Math.exp(-6.5 * frameDtSec));

    // Per-band positive onset flux (captures drums, vocal phrases, hi-hat hits)
    const bassFlux = Math.max(0, rawBass - this.prevRawBass);
    const midFlux = Math.max(0, rawMid - this.prevRawMid);
    const trebleFlux = Math.max(0, rawTreble - this.prevRawTreble);
    this.prevRawBass = rawBass;
    this.prevRawMid = rawMid;
    this.prevRawTreble = rawTreble;

    const fluxDecay = Math.exp(-9.0 * frameDtSec);
    this.smoothBassFlux = Math.min(1, Math.max(this.smoothBassFlux * fluxDecay, bassFlux * gain * 4.5));
    this.smoothMidFlux = Math.min(1, Math.max(this.smoothMidFlux * fluxDecay, midFlux * gain * 5.0));
    this.smoothTrebleFlux = Math.min(1, Math.max(this.smoothTrebleFlux * fluxDecay, trebleFlux * gain * 6.0));

    const avgRate = 1 - Math.exp(-1.8 * frameDtSec);
    this.rollingBassAvg += (rawBass - this.rollingBassAvg) * avgRate;

    const nowMs = performance.now();
    let beatTriggered = false;
    const threshold = Math.max(0.14, this.rollingBassAvg * (1.36 / Math.max(0.55, Math.sqrt(sensitivity))));

    if (
      rawBass > threshold &&
      bassFlux > 0.035 / Math.max(0.5, sensitivity) &&
      nowMs - this.lastBeatMs > 190
    ) {
      this.lastBeatMs = nowMs;
      this.beatEnvelope = 1.0;
      beatTriggered = true;
    } else {
      this.beatEnvelope *= Math.exp(-6.5 * frameDtSec);
    }

    return {
      active: true,
      source: this.sourceKind,
      sourceLabel: this.sourceLabel,
      bass: this.smoothBass,
      mid: this.smoothMid,
      treble: this.smoothTreble,
      bassFlux: this.smoothBassFlux,
      midFlux: this.smoothMidFlux,
      trebleFlux: this.smoothTrebleFlux,
      midCentroid: this.smoothMidCentroid,
      energy: this.smoothEnergy,
      beat: this.beatEnvelope,
      beatTriggered,
    };
  }
}
