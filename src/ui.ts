/**
 * Dark-Space Telemetry HUD & Simulation Controls Controller
 *
 * Pure vanilla TypeScript DOM controller (zero UI framework overhead).
 * Bridges user controls to the physics engine & renderer while keeping
 * telemetry updates smooth and non-blocking at 60fps.
 */

import type { BodyState, EndState, Telemetry } from './physics.ts';
import type { PresetDefinition } from './presets.ts';
import type { TrailColorMode } from './renderer.ts';

export interface UICallbacks {
  onTogglePlay: () => void;
  onReset: (autoPlay?: boolean) => void;
  onClear: () => void;
  onSaveSnapshot: () => void;
  onSelectPreset: (presetId: string) => void;
  onGenerateTrisolaris: () => void;
  onMassChange: (index: number, newMass: number) => void;
  onSpeedChange: (speedMultiplier: number) => void;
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
}

const MIN_MASS = 0.1;
const MAX_MASS = 50.0;
const MIN_SPEED = 0.1;
const MAX_SPEED = 20.0;

/** Log-curve mapping between slider [0..1000] and physical range [min..max] */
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

  // Telemetry refs
  private elStatusPill = mustEl<HTMLDivElement>('status-pill');
  private elTime = mustEl<HTMLSpanElement>('tel-time');
  private elEnergy = mustEl<HTMLSpanElement>('tel-energy');
  private elDrift = mustEl<HTMLSpanElement>('tel-drift');
  private elAngMom = mustEl<HTMLSpanElement>('tel-angmom');
  private elBarycenter = mustEl<HTMLSpanElement>('tel-barycenter');
  private elStep = mustEl<HTMLSpanElement>('tel-step');

  // Panel collapse
  private elDock = mustEl<HTMLElement>('control-dock');
  private elTogglePanel = mustEl<HTMLButtonElement>('btn-toggle-panel');
  private elTogglePanelIcon = mustEl<HTMLSpanElement>('toggle-panel-icon');

  // Playback & snapshot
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

  // Speed & Physics
  private elSpeedSlider = mustEl<HTMLInputElement>('speed-slider');
  private elSpeedReadout = mustEl<HTMLSpanElement>('speed-readout');
  private elSpeedChips = mustEl<HTMLDivElement>('speed-chips');
  private elZeroMomentumToggle = mustEl<HTMLInputElement>('toggle-zero-momentum');
  private elPinBarycenterBtn = mustEl<HTMLButtonElement>('btn-pin-barycenter');
  private elRadiusScaleGroup = mustEl<HTMLDivElement>('radius-scale-group');

  // Visuals & Camera
  private elTrailSlider = mustEl<HTMLInputElement>('trail-slider');
  private elTrailReadout = mustEl<HTMLSpanElement>('trail-readout');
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
  private elEndContinueBtn = mustEl<HTMLButtonElement>('btn-end-continue');

  // Hint bar
  private elCanvasHint = mustEl<HTMLElement>('canvas-hint');

  private presets: readonly PresetDefinition[];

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
  }

  private populatePresets(): void {
    this.elPresetSelect.replaceChildren();
    for (const preset of this.presets) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.name;
      this.elPresetSelect.appendChild(opt);
    }
    const customOpt = document.createElement('option');
    customOpt.value = '__custom__';
    customOpt.textContent = 'Custom / Chaotic Sandbox';
    this.elPresetSelect.appendChild(customOpt);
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
        const rounded = raw < 2 ? Math.round(raw * 20) / 20 : Math.round(raw * 10) / 10;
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

  private bindEvents(): void {
    // Collapse dock toggle
    this.elTogglePanel.addEventListener('click', () => {
      const collapsed = this.elDock.classList.toggle('collapsed');
      this.elTogglePanel.classList.toggle('collapsed', collapsed);
      this.elTogglePanelIcon.textContent = collapsed ? '◂' : '▸';
    });

    // Playback & snapshots
    this.elPlayBtn.addEventListener('click', () => this.callbacks.onTogglePlay());
    this.elResetBtn.addEventListener('click', () => this.callbacks.onReset(false));
    this.elClearBtn.addEventListener('click', () => this.callbacks.onClear());
    this.elSaveSnapshotBtn.addEventListener('click', () => this.callbacks.onSaveSnapshot());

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
      const rounded = raw < 1 ? Math.round(raw * 20) / 20 : Math.round(raw * 10) / 10;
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
    this.elEndEditBtn.addEventListener('click', () => this.callbacks.onReset(false));
    this.elEndContinueBtn.addEventListener('click', () =>
      this.callbacks.onContinueOverride()
    );
  }

  /** Sync mass inputs after preset load, randomization, or reset */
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
      this.elPresetBadge.textContent = customTitle ?? 'Custom';
      this.elPresetDesc.textContent =
        customDescription ??
        'Interactive sandbox state. Drag stars and velocity arrowheads while paused; press R anytime to snap back.';
      return;
    }

    const found = this.presets.find((p) => p.id === presetId);
    if (found) {
      this.elPresetBadge.textContent = found.category;
      this.elPresetDesc.textContent = found.description;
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
    if (isRunning) {
      this.elPlayIcon.textContent = '⏸';
      this.elPlayLabel.textContent = 'Pause';
      this.elStatusPill.className = 'status-pill status-running';
      this.elStatusPill.textContent = 'SIMULATING · LIVE';
      this.elCanvasHint.textContent =
        'Space: Pause & Edit · R: Reset to Snapshot · T: Auto-Track · C: Fit View · Wheel: Zoom';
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
        'Drag stars to reposition · Drag arrowheads for velocity · Wheel to zoom · Drag space to pan';
    }
  }

  /** Update real-time astrophysics telemetry numbers */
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

  /** Display or hide the dramatic End-State HUD Overlay Banner */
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
