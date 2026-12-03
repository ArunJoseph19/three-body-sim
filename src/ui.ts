/**
 * Three-Body Observatory — Screensaver Pill, Music Sync Popover & Advanced Lab HUD
 *
 * Pure vanilla TypeScript DOM controller (zero UI frameworks).
 * Defaults to an uncluttered cosmic screensaver with an auto-fading bottom pill,
 * while expanding cleanly into the full astrophysics lab on demand.
 */

import {
  parseSpotifyEmbedUrl,
  type AudioFeatures,
  type MusicMotionMode,
} from './audio.ts';
import type { BodyState, EndState, Telemetry } from './physics.ts';
import type { PresetDefinition } from './presets.ts';
import type { TrailColorMode, ViewMode } from './renderer.ts';

export type AppMode = 'screensaver' | 'advanced';

export interface UICallbacks {
  onSetAppMode: (mode: AppMode) => void;
  onSetViewMode: (mode: ViewMode) => void;
  onSelectPovTarget: (index: 0 | 1 | 2) => void;
  onStepEternalOrbit: (delta: -1 | 1) => void;
  onAutoCycleToggle: (enabled: boolean) => void;
  onTogglePlay: () => void;
  onReset: (autoPlay?: boolean) => void;
  onResetAndEdit: () => void;
  onReturnToEternal: () => void;
  onClear: () => void;
  onSaveSnapshot: () => void;
  onSelectPreset: (presetId: string) => void;
  onGenerateTrisolaris: () => void;
  onMassChange: (index: number, newMass: number) => void;
  onSpeedChange: (speedMultiplier: number) => void;
  onGravityChange: (g: number) => void;
  onStarSizeChange: (scale: number) => void;
  onGlowIntensityChange: (intensity: number) => void;
  onZeroMomentumToggle: (enabled: boolean) => void;
  onPinBarycenter: () => void;
  onRadiusScaleChange: (mode: 'stellar' | 'compact') => void;
  onTrailLengthChange: (length: number) => void;
  onTrailModeChange: (mode: TrailColorMode) => void;
  onAutoTrackToggle: (enabled: boolean) => void;
  onFitCamera: () => void;
  onToggleGrid: (enabled: boolean) => void;
  onToggleBarycenter: (enabled: boolean) => void;
  onToggleVectors: (enabled: boolean) => void;
  onToggleHorizon: (enabled: boolean) => void;
  onContinueOverride: () => void;
  // Music & Spotify Sync
  onStartAudioTab: () => Promise<void>;
  onStartAudioMic: () => Promise<void>;
  onStartAudioFile: (file: File) => Promise<void>;
  onToggleFilePlayback: () => boolean;
  onStopAudio: () => void;
  onMusicModeChange: (mode: MusicMotionMode) => void;
  onMusicSensitivityChange: (sensitivity: number) => void;
}

const MIN_MASS = 0.1;
const MAX_MASS = 50.0;
const MIN_SPEED = 0.1;
const MAX_SPEED = 20.0;

function sliderToLog(val: number, min: number, max: number): number {
  const frac = Math.max(0, Math.min(1, val / 1000));
  return min * Math.pow(max / min, frac);
}

function logToSlider(phys: number, min: number, max: number): number {
  const clamped = Math.max(min, Math.min(max, phys));
  return Math.round((Math.log(clamped / min) / Math.log(max / min)) * 1000);
}

function mustEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required HUD element #${id}`);
  return el as T;
}

function formatSigned(n: number, digits = 3): string {
  const safe = Math.abs(n) < 5e-13 ? 0 : n;
  return `${safe >= 0 ? '+' : ''}${safe.toFixed(digits)}`;
}

interface MassRowRefs {
  slider: HTMLInputElement;
  numberInput: HTMLInputElement;
  velMini: HTMLSpanElement;
}

export class SimulationUI {
  private callbacks: UICallbacks;
  private presets: readonly PresetDefinition[];

  // Root app mode & screensaver pill
  private elApp = mustEl<HTMLDivElement>('app');
  private elSsPill = mustEl<HTMLElement>('screensaver-pill');
  private elSsPrev = mustEl<HTMLButtonElement>('btn-ss-prev');
  private elSsNext = mustEl<HTMLButtonElement>('btn-ss-next');
  private elSsOrbitBtn = mustEl<HTMLButtonElement>('btn-ss-orbit-name');
  private elSsOrbitText = mustEl<HTMLSpanElement>('ss-orbit-text');
  private elSsOrbitTag = mustEl<HTMLSpanElement>('ss-orbit-tag');
  private elSsAutoCycle = mustEl<HTMLButtonElement>('btn-ss-autocycle');
  private elSsPlay = mustEl<HTMLButtonElement>('btn-ss-play');
  private elSsReset = mustEl<HTMLButtonElement>('btn-ss-reset');
  private elSsPovBtn = mustEl<HTMLButtonElement>('btn-ss-pov');
  private elSsPovColors = mustEl<HTMLDivElement>('ss-pov-colors');
  private elPovBadge = mustEl<HTMLDivElement>('pov-badge');
  private elPovBadgeDot = mustEl<HTMLSpanElement>('pov-badge-dot');
  private elPovBadgeText = mustEl<HTMLSpanElement>('pov-badge-text');
  private elLabViewModeGroup = mustEl<HTMLDivElement>('lab-view-mode-group');
  private elLabPovTargetGroup = mustEl<HTMLDivElement>('lab-pov-target-group');
  private elSsMusic = mustEl<HTMLButtonElement>('btn-ss-music');
  private elSsMusicLabel = mustEl<HTMLSpanElement>('ss-music-label');
  private elSsEqBars = mustEl<HTMLSpanElement>('ss-eq-bars');
  private elOpenAdvanced = mustEl<HTMLButtonElement>('btn-open-advanced');
  private elCloseAdvanced = mustEl<HTMLButtonElement>('btn-close-advanced');
  private elSsFullscreen = mustEl<HTMLButtonElement>('btn-ss-fullscreen');

  // Music popover & Spotify embed
  private elMusicPopover = mustEl<HTMLElement>('music-popover');
  private elMusicDot = mustEl<HTMLSpanElement>('music-status-dot');
  private elCloseMusic = mustEl<HTMLButtonElement>('btn-close-music');
  private elAudioTabBtn = mustEl<HTMLButtonElement>('btn-audio-tab');
  private elAudioMicBtn = mustEl<HTMLButtonElement>('btn-audio-mic');
  private elAudioFileBtn = mustEl<HTMLButtonElement>('btn-audio-file');
  private elAudioFileInput = mustEl<HTMLInputElement>('input-audio-file');
  private elMusicLiveBar = mustEl<HTMLDivElement>('music-live-bar');
  private elMusicSourceName = mustEl<HTMLSpanElement>('music-source-name');
  private elFilePlayPause = mustEl<HTMLButtonElement>('btn-file-playpause');
  private elAudioStopBtn = mustEl<HTMLButtonElement>('btn-audio-stop');
  private elMeterBass = mustEl<HTMLDivElement>('meter-bass');
  private elMeterMid = mustEl<HTMLDivElement>('meter-mid');
  private elMeterTreble = mustEl<HTMLDivElement>('meter-treble');
  private elMusicFeedback = mustEl<HTMLParagraphElement>('music-feedback');
  private elMusicModeGroup = mustEl<HTMLDivElement>('music-mode-group');
  private elMusicStyleHint = mustEl<HTMLSpanElement>('music-style-hint');
  private elSymphonyLegend = mustEl<HTMLDivElement>('symphony-legend');
  private elMusicSensSlider = mustEl<HTMLInputElement>('music-sensitivity-slider');
  private elMusicSensReadout = mustEl<HTMLSpanElement>('music-sensitivity-readout');
  private elSpotifyInput = mustEl<HTMLInputElement>('input-spotify-url');
  private elLoadSpotifyBtn = mustEl<HTMLButtonElement>('btn-load-spotify');
  private elSpotifyDock = mustEl<HTMLDivElement>('spotify-embed-dock');
  private elSpotifyIframe = mustEl<HTMLIFrameElement>('spotify-iframe');
  private elCloseSpotifyDock = mustEl<HTMLButtonElement>('btn-close-spotify-embed');
  private elLabMusicBtn = mustEl<HTMLButtonElement>('btn-lab-music');
  private elLabMusicLabel = mustEl<HTMLSpanElement>('lab-music-label');
  private elDropOverlay = mustEl<HTMLDivElement>('audio-drop-overlay');

  // Telemetry refs (Advanced)
  private elEngineGBadge = mustEl<HTMLSpanElement>('engine-g-badge');
  private elStatusPill = mustEl<HTMLDivElement>('status-pill');
  private elTime = mustEl<HTMLSpanElement>('tel-time');
  private elEnergy = mustEl<HTMLSpanElement>('tel-energy');
  private elDrift = mustEl<HTMLSpanElement>('tel-drift');
  private elAngMom = mustEl<HTMLSpanElement>('tel-angmom');
  private elBarycenter = mustEl<HTMLSpanElement>('tel-barycenter');
  private elStep = mustEl<HTMLSpanElement>('tel-step');

  // Playback & snapshot (Advanced)
  private elPlayBtn = mustEl<HTMLButtonElement>('btn-play-pause');
  private elPlayIcon = mustEl<HTMLSpanElement>('play-icon');
  private elPlayLabel = mustEl<HTMLSpanElement>('play-label');
  private elResetBtn = mustEl<HTMLButtonElement>('btn-reset');
  private elClearBtn = mustEl<HTMLButtonElement>('btn-clear');
  private elSnapshotStatus = mustEl<HTMLSpanElement>('snapshot-status');
  private elSaveSnapshotBtn = mustEl<HTMLButtonElement>('btn-save-snapshot');

  // Presets
  private elPresetSelect = mustEl<HTMLSelectElement>('preset-select');
  private elPresetBadge = mustEl<HTMLSpanElement>('preset-badge');
  private elPresetDesc = mustEl<HTMLParagraphElement>('preset-description');
  private elTrisolarisBtn = mustEl<HTMLButtonElement>('btn-trisolaris');

  // Masses
  private elMassContainer = mustEl<HTMLDivElement>('mass-controls');
  private massRows: MassRowRefs[] = [];

  // Speed, Gravity & Physics
  private elSpeedSlider = mustEl<HTMLInputElement>('speed-slider');
  private elSpeedReadout = mustEl<HTMLSpanElement>('speed-readout');
  private elSpeedChips = mustEl<HTMLDivElement>('speed-chips');
  private elGravitySlider = mustEl<HTMLInputElement>('gravity-slider');
  private elGravityReadout = mustEl<HTMLSpanElement>('gravity-readout');
  private elZeroMomentumToggle = mustEl<HTMLInputElement>('toggle-zero-momentum');
  private elPinBarycenterBtn = mustEl<HTMLButtonElement>('btn-pin-barycenter');
  private elRadiusScaleGroup = mustEl<HTMLDivElement>('radius-scale-group');

  // Visuals & Camera
  private elTrailSlider = mustEl<HTMLInputElement>('trail-slider');
  private elTrailReadout = mustEl<HTMLSpanElement>('trail-readout');
  private elStarSizeSlider = mustEl<HTMLInputElement>('star-size-slider');
  private elStarSizeReadout = mustEl<HTMLSpanElement>('star-size-readout');
  private elGlowSlider = mustEl<HTMLInputElement>('glow-slider');
  private elGlowReadout = mustEl<HTMLSpanElement>('glow-readout');
  private elTrailModeGroup = mustEl<HTMLDivElement>('trail-mode-group');
  private elAutoTrackToggle = mustEl<HTMLInputElement>('toggle-auto-track');
  private elFitCameraBtn = mustEl<HTMLButtonElement>('btn-fit-camera');
  private elToggleGrid = mustEl<HTMLButtonElement>('toggle-grid');
  private elToggleBarycenter = mustEl<HTMLButtonElement>('toggle-barycenter');
  private elToggleVectors = mustEl<HTMLButtonElement>('toggle-vectors');
  private elToggleHorizon = mustEl<HTMLButtonElement>('toggle-horizon');

  // End-State Overlay Banner
  private elEndBanner = mustEl<HTMLElement>('endstate-banner');
  private elEndTag = mustEl<HTMLSpanElement>('endstate-tag');
  private elEndTime = mustEl<HTMLSpanElement>('endstate-time');
  private elEndTitle = mustEl<HTMLHeadingElement>('endstate-title');
  private elEndSubtitle = mustEl<HTMLParagraphElement>('endstate-subtitle');
  private elEndStats = mustEl<HTMLDivElement>('endstate-stats');
  private elEndReplayBtn = mustEl<HTMLButtonElement>('btn-end-replay');
  private elEndEditBtn = mustEl<HTMLButtonElement>('btn-end-edit');
  private elEndEternalBtn = mustEl<HTMLButtonElement>('btn-end-eternal');
  private elEndContinueBtn = mustEl<HTMLButtonElement>('btn-end-continue');

  // Hint bar
  private elCanvasHint = mustEl<HTMLElement>('canvas-hint');

  private idleTimerId: number | null = null;
  private isMusicPopoverOpen = false;
  private currentMode: AppMode = 'screensaver';

  constructor(
    presets: readonly PresetDefinition[],
    initialBodies: readonly BodyState[],
    callbacks: UICallbacks
  ) {
    this.presets = presets;
    this.callbacks = callbacks;

    this.populatePresets();
    this.buildMassCards(initialBodies);
    this.bindEvents();
    this.setupIdleFade();
  }

  private populatePresets(): void {
    this.elPresetSelect.replaceChildren();

    const eternalGroup = document.createElement('optgroup');
    eternalGroup.label = '✦ Eternal Choreographies (Screensaver)';
    for (const preset of this.presets.filter((p) => p.eternal)) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.name;
      eternalGroup.appendChild(opt);
    }

    const chaoticGroup = document.createElement('optgroup');
    chaoticGroup.label = '⚡ Chaotic & Slingshot Lab';
    for (const preset of this.presets.filter((p) => !p.eternal)) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.name;
      chaoticGroup.appendChild(opt);
    }

    const customOpt = document.createElement('option');
    customOpt.value = '__custom__';
    customOpt.textContent = 'Custom / Chaotic Sandbox';

    this.elPresetSelect.append(eternalGroup, chaoticGroup, customOpt);
  }

  private buildMassCards(bodies: readonly BodyState[]): void {
    this.elMassContainer.replaceChildren();
    this.massRows = [];

    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];

      const card = document.createElement('div');
      card.className = 'mass-card';

      const top = document.createElement('div');
      top.className = 'mass-card-top';

      const starId = document.createElement('div');
      starId.className = 'star-id';

      const orb = document.createElement('span');
      orb.className = 'star-orb';
      orb.style.background = b.color;
      orb.style.boxShadow = `0 0 9px ${b.color}`;

      const nameSpan = document.createElement('span');
      nameSpan.textContent = `Star ${b.symbol} · ${b.name}`;

      starId.append(orb, nameSpan);

      const velMini = document.createElement('span');
      velMini.className = 'star-vel-mini';
      velMini.textContent = `|v| ${b.speed.toFixed(2)}`;

      top.append(starId, velMini);

      const row = document.createElement('div');
      row.className = 'mass-input-row';

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.className = 'range-input';
      slider.min = '0';
      slider.max = '1000';
      slider.value = String(logToSlider(b.mass, MIN_MASS, MAX_MASS));
      slider.style.setProperty('--slider-accent', b.color);

      const numInput = document.createElement('input');
      numInput.type = 'number';
      numInput.className = 'num-input';
      numInput.min = String(MIN_MASS);
      numInput.max = String(MAX_MASS);
      numInput.step = '0.1';
      numInput.value = b.mass.toFixed(2).replace(/\.00$/, '.0');

      const bodyIndex = i;
      slider.addEventListener('input', () => {
        const raw = sliderToLog(Number(slider.value), MIN_MASS, MAX_MASS);
        const rounded =
          raw < 2 ? Math.round(raw * 20) / 20 : Math.round(raw * 10) / 10;
        const clamped = Math.max(MIN_MASS, Math.min(MAX_MASS, rounded));
        numInput.value = clamped.toFixed(clamped < 2 ? 2 : 1);
        this.callbacks.onMassChange(bodyIndex, clamped);
      });

      numInput.addEventListener('change', () => {
        const parsed = parseFloat(numInput.value);
        if (!Number.isFinite(parsed)) return;
        const clamped = Math.max(MIN_MASS, Math.min(MAX_MASS, parsed));
        numInput.value = clamped.toFixed(clamped < 2 ? 2 : 1);
        slider.value = String(logToSlider(clamped, MIN_MASS, MAX_MASS));
        this.callbacks.onMassChange(bodyIndex, clamped);
      });

      row.append(slider, numInput);
      card.append(top, row);
      this.elMassContainer.appendChild(card);

      this.massRows.push({ slider, numberInput: numInput, velMini });
    }
  }

  private setupIdleFade(): void {
    const bumpActivity = () => {
      this.elSsPill.classList.remove('is-idle');
      this.elPovBadge.classList.remove('is-idle');
      if (this.idleTimerId !== null) {
        window.clearTimeout(this.idleTimerId);
      }
      this.idleTimerId = window.setTimeout(() => {
        if (this.currentMode === 'screensaver' && !this.isMusicPopoverOpen) {
          this.elSsPill.classList.add('is-idle');
          this.elPovBadge.classList.add('is-idle');
        }
      }, 4200);
    };

    window.addEventListener('pointermove', bumpActivity, { passive: true });
    window.addEventListener('pointerdown', bumpActivity, { passive: true });
    window.addEventListener('keydown', bumpActivity, { passive: true });
    bumpActivity();
  }

  private bindEvents(): void {
    // Screensaver pill controls
    this.elSsPrev.addEventListener('click', () =>
      this.callbacks.onStepEternalOrbit(-1)
    );
    this.elSsNext.addEventListener('click', () =>
      this.callbacks.onStepEternalOrbit(1)
    );
    this.elSsOrbitBtn.addEventListener('click', () =>
      this.callbacks.onStepEternalOrbit(1)
    );

    this.elSsAutoCycle.addEventListener('click', () => {
      const next = !this.elSsAutoCycle.classList.contains('active');
      this.setAutoCycleActive(next);
      this.callbacks.onAutoCycleToggle(next);
    });

    this.elSsPlay.addEventListener('click', () => this.callbacks.onTogglePlay());
    this.elSsReset.addEventListener('click', () => this.callbacks.onReset(true));

    // 3D Star-Rider POV toggle & star-color follower buttons (Screensaver + Lab)
    this.elSsPovBtn.addEventListener('click', () => {
      const next: ViewMode = this.elSsPovBtn.classList.contains('is-pov-active')
        ? '2d'
        : 'pov3d';
      this.callbacks.onSetViewMode(next);
    });

    this.elSsPovColors
      .querySelectorAll<HTMLButtonElement>('.pov-dot')
      .forEach((dot) => {
        dot.addEventListener('click', () => {
          const idx = Number(dot.dataset.povIndex ?? '0') as 0 | 1 | 2;
          this.callbacks.onSelectPovTarget(idx);
        });
      });

    this.elLabViewModeGroup
      .querySelectorAll<HTMLButtonElement>('.seg-btn')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode: ViewMode = btn.dataset.view === 'pov3d' ? 'pov3d' : '2d';
          this.callbacks.onSetViewMode(mode);
        });
      });

    this.elLabPovTargetGroup
      .querySelectorAll<HTMLButtonElement>('.pov-star-pill')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.povIndex ?? '0') as 0 | 1 | 2;
          this.callbacks.onSelectPovTarget(idx);
        });
      });

    this.elOpenAdvanced.addEventListener('click', () =>
      this.callbacks.onSetAppMode('advanced')
    );
    this.elCloseAdvanced.addEventListener('click', () =>
      this.callbacks.onSetAppMode('screensaver')
    );

    this.elSsFullscreen.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        void document.documentElement.requestFullscreen?.();
      } else {
        void document.exitFullscreen?.();
      }
    });

    // Music popover toggle & controls
    this.elSsMusic.addEventListener('click', () => this.toggleMusicPopover());
    this.elLabMusicBtn.addEventListener('click', () => this.toggleMusicPopover());
    this.elCloseMusic.addEventListener('click', () => this.setMusicPopoverOpen(false));

    const runAudioConnect = async (fn: () => Promise<void>) => {
      this.setMusicFeedback('Connecting audio stream…', false);
      try {
        await fn();
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Could not start audio capture. Check browser permissions.';
        this.setMusicFeedback(msg, true);
      }
    };

    this.elAudioTabBtn.addEventListener('click', () => {
      void runAudioConnect(() => this.callbacks.onStartAudioTab());
    });

    this.elAudioMicBtn.addEventListener('click', () => {
      void runAudioConnect(() => this.callbacks.onStartAudioMic());
    });

    this.elAudioFileBtn.addEventListener('click', () => {
      this.elAudioFileInput.click();
    });

    this.elAudioFileInput.addEventListener('change', () => {
      const file = this.elAudioFileInput.files?.[0];
      if (!file) return;
      this.elAudioFileInput.value = '';
      void runAudioConnect(() => this.callbacks.onStartAudioFile(file));
    });

    this.elFilePlayPause.addEventListener('click', () => {
      const playing = this.callbacks.onToggleFilePlayback();
      this.elFilePlayPause.textContent = playing ? 'Pause' : 'Play';
    });

    this.elAudioStopBtn.addEventListener('click', () => {
      this.callbacks.onStopAudio();
    });

    this.elMusicModeGroup
      .querySelectorAll<HTMLButtonElement>('.seg-btn')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const raw = btn.dataset.musicMode;
          const mode: MusicMotionMode =
            raw === 'groove' ? 'groove' : raw === 'pulse' ? 'pulse' : 'symphony';
          this.setMusicMode(mode);
          this.callbacks.onMusicModeChange(mode);
        });
      });

    this.elMusicSensSlider.addEventListener('input', () => {
      const val = parseFloat(this.elMusicSensSlider.value);
      this.elMusicSensReadout.textContent = `${val.toFixed(2).replace(/0$/, '')}×`;
      this.callbacks.onMusicSensitivityChange(val);
    });

    // Optional Spotify link embed loader
    const loadSpotify = () => {
      const embedUrl = parseSpotifyEmbedUrl(this.elSpotifyInput.value);
      if (!embedUrl) {
        this.setMusicFeedback(
          'Paste a valid open.spotify.com track, playlist, album, or artist link.',
          true
        );
        return;
      }
      this.elSpotifyIframe.src = embedUrl;
      this.elSpotifyDock.classList.remove('hidden');
      this.setMusicFeedback(
        'Spotify mini-player loaded! Click "Spotify / Tab" and share this tab’s audio (or use Mic) to sync beats.',
        false
      );
    };

    this.elLoadSpotifyBtn.addEventListener('click', loadSpotify);
    this.elSpotifyInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') loadSpotify();
    });

    this.elCloseSpotifyDock.addEventListener('click', () => {
      this.elSpotifyDock.classList.add('hidden');
      this.elSpotifyIframe.src = 'about:blank';
    });

    // Drag & drop audio files anywhere on window
    let dragDepth = 0;
    window.addEventListener('dragenter', (ev) => {
      if (ev.dataTransfer?.types.includes('Files')) {
        dragDepth++;
        this.elDropOverlay.classList.remove('hidden');
      }
    });
    window.addEventListener('dragover', (ev) => {
      if (ev.dataTransfer?.types.includes('Files')) {
        ev.preventDefault();
      }
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        this.elDropOverlay.classList.add('hidden');
      }
    });
    window.addEventListener('drop', (ev) => {
      dragDepth = 0;
      this.elDropOverlay.classList.add('hidden');
      const file = ev.dataTransfer?.files?.[0];
      if (file && (file.type.startsWith('audio/') || /\.(mp3|wav|ogg|flac|m4a|aac)$/i.test(file.name))) {
        ev.preventDefault();
        this.setMusicPopoverOpen(true);
        void runAudioConnect(() => this.callbacks.onStartAudioFile(file));
      }
    });

    // Advanced Lab Playback & snapshots
    this.elPlayBtn.addEventListener('click', () => this.callbacks.onTogglePlay());
    this.elResetBtn.addEventListener('click', () => this.callbacks.onReset(false));
    this.elClearBtn.addEventListener('click', () => this.callbacks.onClear());
    this.elSaveSnapshotBtn.addEventListener('click', () =>
      this.callbacks.onSaveSnapshot()
    );

    // Presets
    this.elPresetSelect.addEventListener('change', () => {
      const id = this.elPresetSelect.value;
      if (id !== '__custom__') {
        this.callbacks.onSelectPreset(id);
      }
    });
    this.elTrisolarisBtn.addEventListener('click', () =>
      this.callbacks.onGenerateTrisolaris()
    );

    // Speed slider & quick chips
    this.elSpeedSlider.addEventListener('input', () => {
      const raw = sliderToLog(Number(this.elSpeedSlider.value), MIN_SPEED, MAX_SPEED);
      const rounded =
        raw < 1 ? Math.round(raw * 20) / 20 : Math.round(raw * 10) / 10;
      const clamped = Math.max(MIN_SPEED, Math.min(MAX_SPEED, rounded));
      this.setSpeedDisplay(clamped, false);
      this.callbacks.onSpeedChange(clamped);
    });

    this.elSpeedChips.querySelectorAll<HTMLButtonElement>('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const val = parseFloat(chip.dataset.speed ?? '1');
        if (!Number.isFinite(val)) return;
        this.setSpeedDisplay(val, true);
        this.callbacks.onSpeedChange(val);
      });
    });

    // Gravity G slider
    this.elGravitySlider.addEventListener('input', () => {
      const g = parseFloat(this.elGravitySlider.value);
      this.setGravityDisplay(g, false);
      this.callbacks.onGravityChange(g);
    });

    // Star Size & Glow sliders
    this.elStarSizeSlider.addEventListener('input', () => {
      const s = parseFloat(this.elStarSizeSlider.value);
      this.elStarSizeReadout.textContent = `${s.toFixed(2).replace(/0$/, '')}×`;
      this.callbacks.onStarSizeChange(s);
    });

    this.elGlowSlider.addEventListener('input', () => {
      const g = parseFloat(this.elGlowSlider.value);
      this.elGlowReadout.textContent = `${g.toFixed(2).replace(/0$/, '')}×`;
      this.callbacks.onGlowIntensityChange(g);
    });

    // Zero momentum toggle & Pin CM button
    this.elZeroMomentumToggle.addEventListener('change', () => {
      this.callbacks.onZeroMomentumToggle(this.elZeroMomentumToggle.checked);
    });
    this.elPinBarycenterBtn.addEventListener('click', () => {
      this.callbacks.onPinBarycenter();
    });

    // Collision radius scale segmented control
    this.elRadiusScaleGroup
      .querySelectorAll<HTMLButtonElement>('.seg-btn')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.scale === 'compact' ? 'compact' : 'stellar';
          this.setRadiusScaleMode(mode);
          this.callbacks.onRadiusScaleChange(mode);
        });
      });

    // Trail slider & palette
    this.elTrailSlider.addEventListener('input', () => {
      const len = Number(this.elTrailSlider.value);
      this.elTrailReadout.textContent = len === 0 ? 'Off' : `${len} pts`;
      this.callbacks.onTrailLengthChange(len);
    });

    this.elTrailModeGroup
      .querySelectorAll<HTMLButtonElement>('.seg-btn')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode: TrailColorMode =
            btn.dataset.mode === 'velocity' ? 'velocity' : 'body';
          this.setTrailMode(mode);
          this.callbacks.onTrailModeChange(mode);
        });
      });

    // Camera controls
    this.elAutoTrackToggle.addEventListener('change', () => {
      this.callbacks.onAutoTrackToggle(this.elAutoTrackToggle.checked);
    });
    this.elFitCameraBtn.addEventListener('click', () => this.callbacks.onFitCamera());

    // Visual toggles
    const bindPill = (btn: HTMLButtonElement, cb: (active: boolean) => void) => {
      btn.addEventListener('click', () => {
        const active = btn.classList.toggle('active');
        cb(active);
      });
    };
    bindPill(this.elToggleGrid, this.callbacks.onToggleGrid);
    bindPill(this.elToggleBarycenter, this.callbacks.onToggleBarycenter);
    bindPill(this.elToggleVectors, this.callbacks.onToggleVectors);
    bindPill(this.elToggleHorizon, this.callbacks.onToggleHorizon);

    // End-state overlay buttons
    this.elEndReplayBtn.addEventListener('click', () => this.callbacks.onReset(true));
    this.elEndEditBtn.addEventListener('click', () => this.callbacks.onResetAndEdit());
    this.elEndEternalBtn.addEventListener('click', () =>
      this.callbacks.onReturnToEternal()
    );
    this.elEndContinueBtn.addEventListener('click', () =>
      this.callbacks.onContinueOverride()
    );
  }

  public setAppMode(mode: AppMode): void {
    this.currentMode = mode;
    this.elApp.classList.toggle('mode-screensaver', mode === 'screensaver');
    this.elApp.classList.toggle('mode-advanced', mode === 'advanced');
    if (mode === 'screensaver') {
      this.elSsPill.classList.remove('is-idle');
    }
  }

  public updatePovUI(viewMode: ViewMode, targetIndex: 0 | 1 | 2): void {
    const isPov = viewMode === 'pov3d';
    const meta = [
      { label: 'α CYAN', color: '#38bdf8' },
      { label: 'β GOLD', color: '#fbbf24' },
      { label: 'γ ROSE', color: '#fb7185' },
    ][targetIndex];

    this.elSsPovBtn.classList.toggle('is-pov-active', isPov);
    this.elPovBadge.classList.toggle('hidden', !isPov);
    this.elPovBadgeText.textContent = `3D POV · FOLLOWING ${meta.label}`;
    this.elPovBadgeDot.style.background = meta.color;
    this.elPovBadgeDot.style.boxShadow = `0 0 10px ${meta.color}`;

    this.elSsPovColors
      .querySelectorAll<HTMLButtonElement>('.pov-dot')
      .forEach((dot) => {
        const idx = Number(dot.dataset.povIndex ?? '-1');
        dot.classList.toggle('active', isPov && idx === targetIndex);
      });

    this.elLabViewModeGroup
      .querySelectorAll<HTMLButtonElement>('.seg-btn')
      .forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.view === viewMode);
      });

    this.elLabPovTargetGroup
      .querySelectorAll<HTMLButtonElement>('.pov-star-pill')
      .forEach((btn) => {
        const idx = Number(btn.dataset.povIndex ?? '-1');
        btn.classList.toggle('active', idx === targetIndex);
      });
  }

  public toggleMusicPopover(): void {
    this.setMusicPopoverOpen(!this.isMusicPopoverOpen);
  }

  public setMusicPopoverOpen(open: boolean): void {
    this.isMusicPopoverOpen = open;
    this.elMusicPopover.classList.toggle('hidden', !open);
    if (open) {
      this.elSsPill.classList.remove('is-idle');
    }
  }

  public isMusicOpen(): boolean {
    return this.isMusicPopoverOpen;
  }

  public setAutoCycleActive(active: boolean): void {
    this.elSsAutoCycle.classList.toggle('active', active);
    this.elSsAutoCycle.setAttribute('aria-pressed', String(active));
  }

  public setMusicMode(mode: MusicMotionMode): void {
    this.elMusicModeGroup
      .querySelectorAll<HTMLButtonElement>('.seg-btn')
      .forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.musicMode === mode);
      });
    this.elSymphonyLegend.classList.toggle('hidden', mode !== 'symphony');
    this.elMusicStyleHint.textContent =
      mode === 'symphony'
        ? 'Free 3-Star Motion'
        : mode === 'pulse'
          ? 'Preset Tempo + Glow'
          : 'Audio-Bent Gravity';
  }

  public setScreensaverSymphonyBadge(active: boolean): void {
    if (active) {
      this.elSsOrbitText.textContent = '3-Band Live';
      this.elSsOrbitTag.textContent = 'MUSIC';
      this.elSsOrbitTag.classList.remove('is-custom');
      this.elSsOrbitTag.classList.add('is-music');
    } else {
      this.elSsOrbitTag.classList.remove('is-music');
    }
  }

  public setMusicFeedback(message: string, isError = false): void {
    this.elMusicFeedback.textContent = message;
    this.elMusicFeedback.classList.toggle('is-error', isError);
  }

  public updateMusicConnectionUI(
    active: boolean,
    sourceKind: 'none' | 'tab' | 'mic' | 'file',
    sourceLabel: string
  ): void {
    this.elMusicDot.classList.toggle('active', active);
    this.elMusicLiveBar.classList.toggle('hidden', !active);
    this.elSsMusic.classList.toggle('is-music-active', active);
    this.elLabMusicBtn.classList.toggle('is-music-active', active);

    this.elAudioTabBtn.classList.toggle('active', sourceKind === 'tab');
    this.elAudioMicBtn.classList.toggle('active', sourceKind === 'mic');
    this.elAudioFileBtn.classList.toggle('active', sourceKind === 'file');

    if (active) {
      this.elMusicSourceName.textContent = sourceLabel;
      this.elSsMusicLabel.textContent = 'Synced';
      this.elLabMusicLabel.textContent = `Music Sync: ${sourceLabel}`;
      this.elFilePlayPause.classList.toggle('hidden', sourceKind !== 'file');
      this.elFilePlayPause.textContent = 'Pause';
      this.setMusicFeedback(
        sourceKind === 'tab'
          ? 'Live stereo audio synced! Play or switch tracks in your shared Spotify tab anytime.'
          : sourceKind === 'mic'
            ? 'Listening via microphone—planets are reacting live to the room audio.'
            : 'Playing local audio file in sync with the stars.',
        false
      );
    } else {
      this.elSsMusicLabel.textContent = 'Music';
      this.elLabMusicLabel.textContent = 'Music & Spotify Sync (Off)';
      this.elMeterBass.style.width = '0%';
      this.elMeterMid.style.width = '0%';
      this.elMeterTreble.style.width = '0%';
      const bars = this.elSsEqBars.querySelectorAll('i');
      if (bars.length === 3) {
        bars[0].style.height = '4px';
        bars[1].style.height = '8px';
        bars[2].style.height = '5px';
      }
    }
  }

  /** Update 60fps equalizer & 3-band meters when audio is streaming */
  public updateMusicMeters(audio: AudioFeatures): void {
    if (!audio.active) return;

    const bars = this.elSsEqBars.querySelectorAll('i');
    if (bars.length === 3) {
      bars[0].style.height = `${Math.round(3 + audio.bass * 9)}px`;
      bars[1].style.height = `${Math.round(3 + audio.mid * 9)}px`;
      bars[2].style.height = `${Math.round(3 + audio.treble * 9)}px`;
    }

    if (this.isMusicPopoverOpen) {
      this.elMeterBass.style.width = `${Math.round(audio.bass * 100)}%`;
      this.elMeterMid.style.width = `${Math.round(audio.mid * 100)}%`;
      this.elMeterTreble.style.width = `${Math.round(audio.treble * 100)}%`;
    }
  }

  public syncMassControls(bodies: readonly BodyState[]): void {
    for (let i = 0; i < bodies.length && i < this.massRows.length; i++) {
      const m = bodies[i].mass;
      const row = this.massRows[i];
      row.slider.value = String(logToSlider(m, MIN_MASS, MAX_MASS));
      if (document.activeElement !== row.numberInput) {
        row.numberInput.value = m.toFixed(m < 2 ? 2 : 1);
      }
      row.velMini.textContent = `|v| ${bodies[i].speed.toFixed(2)}`;
    }
  }

  public setPresetMetadata(
    presetId: string | '__custom__',
    customTitle?: string,
    customDescription?: string
  ): void {
    this.elPresetSelect.value = presetId;
    if (presetId === '__custom__') {
      const title = customTitle ?? 'Custom Setup';
      this.elPresetBadge.textContent = title;
      this.elPresetDesc.textContent =
        customDescription ??
        'Custom configuration. Close Advanced anytime to watch it full-screen; press R to restore your saved start.';
      this.elSsOrbitText.textContent = title;
      this.elSsOrbitTag.textContent = 'CUSTOM';
      this.elSsOrbitTag.classList.remove('is-music');
      this.elSsOrbitTag.classList.add('is-custom');
      return;
    }

    const found = this.presets.find((p) => p.id === presetId);
    if (found) {
      this.elPresetBadge.textContent = found.category;
      this.elPresetDesc.textContent = found.description;
      this.elSsOrbitText.textContent = found.shortName;
      this.elSsOrbitTag.textContent = found.eternal ? 'ETERNAL' : 'CHAOTIC';
      this.elSsOrbitTag.classList.remove('is-music');
      this.elSsOrbitTag.classList.toggle('is-custom', !found.eternal);
    }
  }

  public setSpeedDisplay(speed: number, updateSlider = true): void {
    const label = speed < 1 ? `${speed.toFixed(2)}×` : `${speed.toFixed(1)}×`;
    this.elSpeedReadout.textContent = label;
    if (updateSlider) {
      this.elSpeedSlider.value = String(logToSlider(speed, MIN_SPEED, MAX_SPEED));
    }
    this.elSpeedChips.querySelectorAll<HTMLButtonElement>('.chip').forEach((chip) => {
      const v = parseFloat(chip.dataset.speed ?? '-1');
      chip.classList.toggle('active', Math.abs(v - speed) < 0.06);
    });
  }

  public setGravityDisplay(g: number, updateSlider = true): void {
    this.elGravityReadout.textContent = g.toFixed(2);
    this.elEngineGBadge.textContent = `RKF45 · G=${g.toFixed(2)}`;
    if (updateSlider) {
      this.elGravitySlider.value = String(g);
    }
  }

  public setTrailLengthDisplay(length: number): void {
    this.elTrailSlider.value = String(length);
    this.elTrailReadout.textContent = length === 0 ? 'Off' : `${length} pts`;
  }

  public setTrailMode(mode: TrailColorMode): void {
    this.elTrailModeGroup
      .querySelectorAll<HTMLButtonElement>('.seg-btn')
      .forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
      });
  }

  public setRadiusScaleMode(mode: 'stellar' | 'compact'): void {
    this.elRadiusScaleGroup
      .querySelectorAll<HTMLButtonElement>('.seg-btn')
      .forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.scale === mode);
      });
  }

  public setAutoTrackChecked(checked: boolean): void {
    this.elAutoTrackToggle.checked = checked;
  }

  public setSnapshotDirty(midRunEdited: boolean, customSaved: boolean): void {
    if (midRunEdited) {
      this.elSnapshotStatus.textContent = 'Edited mid-flight · R restores prior start';
      this.elSaveSnapshotBtn.classList.remove('hidden');
    } else if (customSaved) {
      this.elSnapshotStatus.textContent = 'Custom starting state saved (R restores)';
      this.elSaveSnapshotBtn.classList.add('hidden');
    } else {
      this.elSnapshotStatus.textContent = 'Start state saved (Press R to restore)';
      this.elSaveSnapshotBtn.classList.add('hidden');
    }
  }

  public updatePlaybackState(isRunning: boolean, endState: EndState): void {
    this.elPlayBtn.classList.toggle('is-running', isRunning);
    this.elSsPlay.textContent = isRunning ? '⏸' : '▶';

    if (isRunning) {
      this.elPlayIcon.textContent = '⏸';
      this.elPlayLabel.textContent = 'Pause';
      this.elStatusPill.className = 'status-pill status-running';
      this.elStatusPill.textContent = 'SIMULATING · LIVE';
      this.elCanvasHint.textContent =
        'Space: Pause & Edit · R: Reset · Esc: Back to Screensaver · Wheel: Zoom';
    } else if (endState !== null) {
      this.elPlayIcon.textContent = '▶';
      this.elPlayLabel.textContent = 'Halted';
      this.elStatusPill.className = 'status-pill status-ended';
      this.elStatusPill.textContent =
        endState.type === 'escape' ? 'EJECTION · HALTED' : 'COLLISION · HALTED';
      this.elCanvasHint.textContent =
        'Simulation auto-terminated · Press R to replay your starting state or click Reset & Edit';
    } else {
      this.elPlayIcon.textContent = '▶';
      this.elPlayLabel.textContent = 'Launch';
      this.elStatusPill.className = 'status-pill status-paused';
      this.elStatusPill.textContent = 'PAUSED · EDITABLE';
      this.elCanvasHint.textContent =
        'Drag stars to reposition · Drag arrowheads for velocity · Close Advanced to watch full-screen';
    }
  }

  public updateTelemetry(telemetry: Telemetry, bodies: readonly BodyState[]): void {
    this.elTime.textContent = telemetry.time.toFixed(3);
    this.elEnergy.textContent = formatSigned(telemetry.totalEnergy, 6);

    const drift = telemetry.energyDrift;
    this.elDrift.textContent = drift === 0 ? '0.00e+0' : drift.toExponential(2);
    this.elDrift.className =
      'metric-value ' +
      (drift < 1e-7 ? 'drift-good' : drift < 1e-4 ? 'drift-warn' : 'drift-bad');

    this.elAngMom.textContent = formatSigned(telemetry.angularMomentum, 6);
    this.elBarycenter.textContent = `(${formatSigned(telemetry.barycenter.x, 2)}, ${formatSigned(telemetry.barycenter.y, 2)})`;
    this.elStep.textContent = telemetry.stepSize.toExponential(2);

    for (let i = 0; i < bodies.length && i < this.massRows.length; i++) {
      this.massRows[i].velMini.textContent = `|v| ${bodies[i].speed.toFixed(2)}`;
    }
  }

  public updateEndStateBanner(endState: EndState, bodies: readonly BodyState[]): void {
    if (endState === null) {
      this.elEndBanner.classList.add('hidden');
      this.elEndBanner.classList.remove('is-collision');
      return;
    }

    this.elEndBanner.classList.remove('hidden');
    this.elEndTime.textContent = `t = ${endState.time.toFixed(3)}`;
    this.elEndStats.replaceChildren();

    const addStat = (label: string, value: string, accent?: string) => {
      const box = document.createElement('div');
      box.className = 'endstate-stat';
      const l = document.createElement('span');
      l.className = 'endstate-stat-label';
      l.textContent = label;
      const v = document.createElement('span');
      v.className = 'endstate-stat-val';
      v.textContent = value;
      if (accent) v.style.color = accent;
      box.append(l, v);
      this.elEndStats.appendChild(box);
    };

    if (endState.type === 'escape') {
      this.elEndBanner.classList.remove('is-collision');
      this.elEndContinueBtn.classList.remove('hidden');

      const esc = bodies[endState.escapedIndex];
      const [j, k] = endState.binaryIndices;
      const bj = bodies[j];
      const bk = bodies[k];

      this.elEndTag.textContent = 'HYPERBOLIC EJECTION';
      this.elEndTitle.textContent = `Star ${esc.symbol} (${esc.name}) Escaped the System`;
      this.elEndSubtitle.textContent = endState.binaryBound
        ? `Slingshotted past R > 18 with positive escape energy while Stars ${bj.symbol} & ${bk.symbol} recoiled into a surviving bound binary.`
        : `Slingshotted past R > 18 on an unbound hyperbolic trajectory relative to Stars ${bj.symbol} & ${bk.symbol}.`;

      addStat('ESCAPED STAR', `${esc.symbol} · m=${esc.mass.toFixed(1)}`, esc.color);
      addStat('SPECIFIC ENERGY', `+${endState.specificEnergy.toFixed(3)}`, '#fb7185');
      addStat(
        'SURVIVING PAIR',
        `${bj.symbol}+${bk.symbol} (${endState.binaryBound ? 'Bound' : 'Unbound'})`,
        endState.binaryBound ? '#34d399' : '#94a3b8'
      );
    } else {
      this.elEndBanner.classList.add('is-collision');
      this.elEndContinueBtn.classList.add('hidden');

      const [aIdx, bIdx] = endState.pair;
      const ba = bodies[aIdx];
      const bb = bodies[bIdx];

      this.elEndTag.textContent = 'STELLAR COLLISION · SINGULARITY';
      this.elEndTitle.textContent = `Impact: Star ${ba.symbol} collided with Star ${bb.symbol}`;
      this.elEndSubtitle.textContent = `Physical stellar envelopes intersected (d ≤ r₁ + r₂) at (${endState.impactPoint.x.toFixed(2)}, ${endState.impactPoint.y.toFixed(2)}), halting integration cleanly.`;

      addStat('COLLIDING PAIR', `${ba.symbol} + ${bb.symbol}`, '#fbbf24');
      addStat('IMPACT SPEED', `${endState.impactSpeed.toFixed(2)} u/t`, '#fb7185');
      addStat('SEPARATION', `${endState.distance.toFixed(4)}`, '#e2e8f0');
    }
  }
}
