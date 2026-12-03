/**
 * Three-Body Observatory — Main Application Controller
 *
 * Defaults to an uncluttered full-screen Cosmic Screensaver cycling verified
 * eternal 3-body choreographies, with seamless one-click expansion into the
 * full RKF45 Astrophysics Lab and real-time 60fps Music & Spotify Sync.
 */

import {
  MusicSyncEngine,
  type AudioFeatures,
  type MusicMotionMode,
} from './audio.ts';
import {
  COMPACT_RADIUS_BASE,
  G,
  PhysicsEngine,
  STAR_RADIUS_BASE,
  cloneSnapshot,
  type BodySnapshot,
} from './physics.ts';
import {
  ETERNAL_PRESETS,
  PRESETS,
  createCleanSandbox,
  generateChaoticTrisolaris,
  type PresetDefinition,
} from './presets.ts';
import {
  SpaceRenderer,
  type HitTarget,
  type RenderOptions,
  type TrailColorMode,
  type ViewMode,
} from './renderer.ts';
import { SimulationUI, type AppMode } from './ui.ts';

/** Dimensionless simulation time units advanced per real second at 1.0x speed */
const BASE_SIM_TIME_PER_SEC = 1.25;

/** Seconds per eternal choreography when Screensaver Auto-Cycle is enabled */
const AUTO_CYCLE_INTERVAL_SEC = 60;

function initApp(): void {
  const canvas = document.getElementById('sim-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error('Missing #sim-canvas element');
  }

  const initialPreset: PresetDefinition = ETERNAL_PRESETS[0]; // Figure-8 Choreography
  const initialBodies = initialPreset.createBodies();

  const engine = new PhysicsEngine(initialBodies, initialPreset.radiusScale);
  const renderer = new SpaceRenderer(canvas);
  const musicEngine = new MusicSyncEngine();

  // App presentation mode (Screensaver by default, stays on current orbit forever unless Auto-Cycle is turned on)
  let appMode: AppMode = 'screensaver';
  let eternalIndex = 0;
  let autoCycleEnabled = false;
  let autoCycleElapsedSec = 0;

  // Saved Custom Starting State snapshot for hard Reset (R)
  let savedStartSnapshot: BodySnapshot[] = cloneSnapshot(initialBodies);
  let savedRadiusScale = initialPreset.radiusScale;
  let savedGravity = G;
  let savedExactPeriod: number | null = initialPreset.exactPeriod ?? null;
  let hasCustomSnapshot = false;
  let editedMidRun = false;

  // Simulation playback & physics config
  let isRunning = true;
  let speedMultiplier = initialPreset.recommendedSpeed;
  let zeroMomentumMode = true;
  let ignoreEndStatesOverride = false;

  // Music Sync state (defaults to 3-Band Live: α=Bass, β=Melody, γ=Highs)
  let musicMode: MusicMotionMode = 'symphony';
  let musicSensitivity = 1.0;
  let smoothedMusicTempo = 1.0;
  let swirlPhase = 1;
  let beatDropCounter = 0;
  let currentPresetId: string | '__custom__' = initialPreset.id;

  const renderOptions: RenderOptions = {
    showGrid: true,
    showBarycenter: true,
    showVelocityVectors: false,
    showEscapeHorizon: true,
    trailLength: initialPreset.recommendedTrailLength,
    trailColorMode: 'body',
    autoTrackCamera: true,
    starSizeScale: 1.0,
    glowIntensity: 1.0,
    viewMode: '2d',
    povTargetIndex: 0,
  };

  // Interactive pointer / drag state
  let hoveredTarget: HitTarget = null;
  let draggingTarget: HitTarget = null;
  let isPanning = false;
  let activePointerId: number | null = null;
  let lastPointerX = 0;
  let lastPointerY = 0;

  function isEditableNow(): boolean {
    // Allow direct 2D canvas dragging of stars & velocity arrows when paused in Advanced Lab
    return (
      appMode === 'advanced' &&
      renderOptions.viewMode === '2d' &&
      !isRunning &&
      engine.endState === null
    );
  }

  function applyZeroMomentumPreserveBody(editedIndex: number): void {
    const b = engine.bodies;
    let px = 0;
    let py = 0;
    for (let i = 0; i < 3; i++) {
      px += b[i].mass * b[i].vx;
      py += b[i].mass * b[i].vy;
    }
    const j = (editedIndex + 1) % 3;
    const k = (editedIndex + 2) % 3;
    const otherMass = b[j].mass + b[k].mass;
    if (otherMass > 1e-9) {
      const dvx = px / otherMass;
      const dvy = py / otherMass;
      b[j].vx -= dvx;
      b[j].vy -= dvy;
      b[k].vx -= dvx;
      b[k].vy -= dvy;
    }
  }

  function pauseAutoCycleForCustomWork(): void {
    if (autoCycleEnabled) {
      autoCycleEnabled = false;
      ui.setAutoCycleActive(false);
    }
  }

  function commitInteractiveEdit(preserveCustomBadge = true): void {
    pauseAutoCycleForCustomWork();
    engine.syncFromBodies(true);
    if (engine.time === 0) {
      savedStartSnapshot = engine.getSnapshot();
      savedRadiusScale = engine.getRadiusScale();
      savedGravity = engine.getGravity();
      savedExactPeriod = null;
      hasCustomSnapshot = true;
      editedMidRun = false;
      renderer.clearTrails();
      renderer.recordTrailSample(engine.bodies);
    } else {
      editedMidRun = true;
    }

    if (preserveCustomBadge) {
      currentPresetId = '__custom__';
      ui.setPresetMetadata('__custom__', 'Custom Setup');
    }
    ui.setSnapshotDirty(editedMidRun, hasCustomSnapshot);
    ui.syncMassControls(engine.bodies);
    ui.updateTelemetry(engine.getTelemetry(), engine.bodies);
  }

  function loadPreset(
    presetId: string,
    autoStart = true,
    withFade = false
  ): void {
    const preset = PRESETS.find((p) => p.id === presetId);
    if (!preset) return;

    const eIdx = ETERNAL_PRESETS.findIndex((p) => p.id === preset.id);
    if (eIdx >= 0) {
      eternalIndex = eIdx;
    } else {
      // Chaotic presets shouldn't silently cycle away while the user watches them
      pauseAutoCycleForCustomWork();
    }

    const bodies = preset.createBodies();
    savedStartSnapshot = cloneSnapshot(bodies);
    savedRadiusScale = preset.radiusScale;
    savedGravity = G;
    savedExactPeriod = preset.exactPeriod ?? null;
    hasCustomSnapshot = false;
    editedMidRun = false;
    ignoreEndStatesOverride = false;
    autoCycleElapsedSec = 0;

    engine.setGravity(G, false);
    engine.setAudioGravityModulation(1.0, false);
    engine.setSymphonyDrive(null);
    if (musicEngine.isActive() && musicMode === 'symphony') {
      musicMode = 'pulse';
      ui.setMusicMode('pulse');
    }
    engine.setRadiusScale(preset.radiusScale);
    engine.loadState(bodies);
    engine.setPeriodicLock(preset.exactPeriod ?? null);
    currentPresetId = preset.id;
    renderer.clearTrails();
    renderer.clearShockwave();
    renderer.clearBeatRipples();
    if (withFade) renderer.triggerTransitionFade();
    renderer.recordTrailSample(engine.bodies);

    speedMultiplier = preset.recommendedSpeed;
    renderOptions.trailLength = preset.recommendedTrailLength;
    renderOptions.autoTrackCamera = true;

    renderer.setViewExtent(preset.recommendedZoom, 0, 0);
    renderer.resetPovCamera(false);

    isRunning = autoStart;
    ui.setPresetMetadata(preset.id);
    ui.setSpeedDisplay(speedMultiplier, true);
    ui.setGravityDisplay(G, true);
    ui.setTrailLengthDisplay(renderOptions.trailLength);
    ui.setRadiusScaleMode(
      preset.radiusScale <= COMPACT_RADIUS_BASE * 2 ? 'compact' : 'stellar'
    );
    ui.setAutoTrackChecked(true);
    ui.setSnapshotDirty(false, false);
    ui.syncMassControls(engine.bodies);
    ui.updateEndStateBanner(null, engine.bodies);
    ui.updatePlaybackState(isRunning, null);
    ui.updateTelemetry(engine.getTelemetry(), engine.bodies);
  }

  function stepEternalOrbit(delta: -1 | 1): void {
    eternalIndex =
      (eternalIndex + delta + ETERNAL_PRESETS.length) % ETERNAL_PRESETS.length;
    loadPreset(ETERNAL_PRESETS[eternalIndex].id, true, true);
  }

  function loadTrisolaris(): void {
    pauseAutoCycleForCustomWork();
    const bodies = generateChaoticTrisolaris();
    savedStartSnapshot = cloneSnapshot(bodies);
    savedRadiusScale = STAR_RADIUS_BASE;
    savedGravity = engine.getGravity();
    savedExactPeriod = null;
    hasCustomSnapshot = true;
    editedMidRun = false;
    ignoreEndStatesOverride = false;
    autoCycleElapsedSec = 0;

    engine.setRadiusScale(STAR_RADIUS_BASE);
    engine.loadState(bodies);
    engine.setPeriodicLock(null);
    currentPresetId = '__custom__';
    renderer.clearTrails();
    renderer.clearShockwave();
    renderer.recordTrailSample(engine.bodies);

    const tel = engine.getTelemetry();
    renderer.fitBodies(engine.bodies, tel.barycenter);
    renderer.resetPovCamera(false);

    renderOptions.autoTrackCamera = true;
    isRunning = true;

    ui.setPresetMetadata(
      '__custom__',
      'Trisolaris',
      'Procedurally generated unequal-mass chaotic system with virialized bound energy and zero net momentum pinned to the barycenter.'
    );
    ui.setRadiusScaleMode('stellar');
    ui.setAutoTrackChecked(true);
    ui.setSnapshotDirty(false, true);
    ui.syncMassControls(engine.bodies);
    ui.updateEndStateBanner(null, engine.bodies);
    ui.updatePlaybackState(isRunning, null);
    ui.updateTelemetry(tel, engine.bodies);
  }

  function resetToSnapshot(autoPlay = false): void {
    ignoreEndStatesOverride = false;
    editedMidRun = false;
    autoCycleElapsedSec = 0;

    engine.setGravity(savedGravity, false);
    engine.setRadiusScale(savedRadiusScale);
    engine.loadState(cloneSnapshot(savedStartSnapshot));
    engine.setPeriodicLock(savedExactPeriod);
    renderer.clearTrails();
    renderer.clearShockwave();
    renderer.recordTrailSample(engine.bodies);

    const tel = engine.getTelemetry();
    renderer.fitBodies(engine.bodies, tel.barycenter);
    renderer.resetPovCamera(false);

    isRunning = autoPlay;
    ui.setGravityDisplay(savedGravity, true);
    ui.setRadiusScaleMode(
      savedRadiusScale <= COMPACT_RADIUS_BASE * 2 ? 'compact' : 'stellar'
    );
    ui.setSnapshotDirty(false, hasCustomSnapshot);
    ui.syncMassControls(engine.bodies);
    ui.updateEndStateBanner(null, engine.bodies);
    ui.updatePlaybackState(isRunning, null);
    ui.updateTelemetry(tel, engine.bodies);
  }

  function clearSandbox(): void {
    pauseAutoCycleForCustomWork();
    const bodies = createCleanSandbox();
    savedStartSnapshot = cloneSnapshot(bodies);
    savedRadiusScale = STAR_RADIUS_BASE;
    savedGravity = G;
    savedExactPeriod = null;
    hasCustomSnapshot = true;
    editedMidRun = false;
    ignoreEndStatesOverride = false;

    engine.setGravity(G, false);
    engine.setRadiusScale(STAR_RADIUS_BASE);
    engine.loadState(bodies);
    engine.setPeriodicLock(null);
    currentPresetId = '__custom__';
    renderer.clearTrails();
    renderer.clearShockwave();
    renderer.recordTrailSample(engine.bodies);

    renderer.setViewExtent(4.2, 0, 0);
    isRunning = false;

    ui.setPresetMetadata(
      '__custom__',
      'Clean Sandbox',
      'Neutral 3-star canvas ready for custom experiments. Drag stars and velocity vectors, adjust masses, then press Launch or return to Screensaver.'
    );
    ui.setGravityDisplay(G, true);
    ui.setRadiusScaleMode('stellar');
    ui.setSnapshotDirty(false, true);
    ui.syncMassControls(engine.bodies);
    ui.updateEndStateBanner(null, engine.bodies);
    ui.updatePlaybackState(isRunning, null);
    ui.updateTelemetry(engine.getTelemetry(), engine.bodies);
  }

  function saveCurrentAsSnapshot(): void {
    savedStartSnapshot = engine.getSnapshot();
    savedRadiusScale = engine.getRadiusScale();
    savedGravity = engine.getGravity();
    savedExactPeriod = null;
    hasCustomSnapshot = true;
    editedMidRun = false;
    ui.setSnapshotDirty(false, true);
  }

  function setAppMode(mode: AppMode): void {
    appMode = mode;
    ui.setAppMode(mode);

    if (mode === 'screensaver') {
      // Returning to clean Screensaver preserves ALL custom configs & resumes smoothly!
      hoveredTarget = null;
      draggingTarget = null;
      updateCanvasCursor();
      if (!isRunning && engine.endState === null) {
        isRunning = true;
        ui.updatePlaybackState(true, null);
      }
    }
  }

  function togglePlayPause(): void {
    if (engine.endState !== null) {
      resetToSnapshot(true);
      return;
    }
    isRunning = !isRunning;
    if (isRunning) {
      hoveredTarget = null;
      draggingTarget = null;
      updateCanvasCursor();
    }
    ui.updatePlaybackState(isRunning, engine.endState);
  }

  function syncMusicStoppedState(): void {
    engine.setAudioGravityModulation(1.0, false);
    engine.setSymphonyDrive(null);
    smoothedMusicTempo = 1.0;
    ui.updateMusicConnectionUI(false, 'none', 'Off');
    ui.setScreensaverSymphonyBadge(false);
    ui.setPresetMetadata(currentPresetId);
  }

  function onMusicConnected(): void {
    ui.updateMusicConnectionUI(
      true,
      musicEngine.getSourceKind(),
      musicEngine.getSourceLabel()
    );
    if (musicMode === 'symphony') {
      if (engine.endState !== null) {
        engine.clearEndState();
        ui.updateEndStateBanner(null, engine.bodies);
      }
      isRunning = true;
      ui.updatePlaybackState(true, null);
      ui.setScreensaverSymphonyBadge(true);
      renderer.clearTrails();
      renderer.recordTrailSample(engine.bodies);
      if (renderOptions.trailLength < 1800) {
        renderOptions.trailLength = 2000;
        ui.setTrailLengthDisplay(2000);
      }
    }
  }

  musicEngine.setOnEnded(() => {
    syncMusicStoppedState();
    ui.setMusicFeedback('Audio stream ended. Pick a source to sync again.', false);
  });

  function setViewMode(mode: ViewMode): void {
    const enteringPov = mode === 'pov3d' && renderOptions.viewMode !== 'pov3d';
    renderOptions.viewMode = mode;
    if (enteringPov) {
      renderer.resetPovCamera(true);
      renderer.triggerTransitionFade();
    }
    hoveredTarget = null;
    draggingTarget = null;
    ui.updatePovUI(renderOptions.viewMode, renderOptions.povTargetIndex);
    updateCanvasCursor();
  }

  function selectPovTarget(index: 0 | 1 | 2): void {
    if (renderOptions.viewMode === 'pov3d' && renderOptions.povTargetIndex === index) {
      // Clicking the already-active star color dot toggles smoothly back to 2D Top-Down
      setViewMode('2d');
      return;
    }
    const was2d = renderOptions.viewMode === '2d';
    renderOptions.povTargetIndex = index;
    renderOptions.viewMode = 'pov3d';
    if (was2d) {
      renderer.resetPovCamera(true);
      renderer.triggerTransitionFade();
    }
    // Switching between colors while already in 3D POV glides the camera across space!
    ui.updatePovUI(renderOptions.viewMode, renderOptions.povTargetIndex);
    updateCanvasCursor();
  }

  const ui = new SimulationUI(PRESETS, engine.bodies, {
    onSetAppMode: (mode) => setAppMode(mode),
    onSetViewMode: (mode) => setViewMode(mode),
    onSelectPovTarget: (idx) => selectPovTarget(idx),
    onStepEternalOrbit: (delta) => stepEternalOrbit(delta),
    onAutoCycleToggle: (enabled) => {
      autoCycleEnabled = enabled;
      autoCycleElapsedSec = 0;
    },

    onTogglePlay: () => togglePlayPause(),
    onReset: (autoPlay = false) => resetToSnapshot(autoPlay),
    onResetAndEdit: () => {
      resetToSnapshot(false);
      setAppMode('advanced');
    },
    onReturnToEternal: () => {
      loadPreset(ETERNAL_PRESETS[eternalIndex].id, true, true);
    },
    onClear: () => clearSandbox(),
    onSaveSnapshot: () => saveCurrentAsSnapshot(),
    onSelectPreset: (id) => loadPreset(id, true, false),
    onGenerateTrisolaris: () => loadTrisolaris(),

    onMassChange: (index, newMass) => {
      engine.bodies[index].mass = newMass;
      if (zeroMomentumMode) {
        engine.pinBarycenter(false, true);
      } else {
        engine.syncFromBodies(true);
      }
      commitInteractiveEdit(true);
    },

    onSpeedChange: (mult) => {
      speedMultiplier = mult;
    },

    onGravityChange: (g) => {
      pauseAutoCycleForCustomWork();
      engine.setGravity(g, true);
      if (engine.time === 0) {
        savedGravity = g;
      }
      ui.updateTelemetry(engine.getTelemetry(), engine.bodies);
    },

    onStarSizeChange: (scale) => {
      renderOptions.starSizeScale = scale;
    },

    onGlowIntensityChange: (intensity) => {
      renderOptions.glowIntensity = intensity;
    },

    onZeroMomentumToggle: (enabled) => {
      zeroMomentumMode = enabled;
      if (enabled) {
        engine.pinBarycenter(false, true);
        if (engine.time === 0) {
          savedStartSnapshot = engine.getSnapshot();
        }
        ui.updateTelemetry(engine.getTelemetry(), engine.bodies);
      }
    },

    onPinBarycenter: () => {
      engine.pinBarycenter(true, true);
      renderer.clearTrails();
      renderer.recordTrailSample(engine.bodies);
      if (engine.time === 0) {
        savedStartSnapshot = engine.getSnapshot();
        hasCustomSnapshot = true;
        editedMidRun = false;
        ui.setSnapshotDirty(false, true);
      } else {
        editedMidRun = true;
        ui.setSnapshotDirty(true, hasCustomSnapshot);
      }
      const tel = engine.getTelemetry();
      renderer.fitBodies(engine.bodies, tel.barycenter);
      ui.updateTelemetry(tel, engine.bodies);
    },

    onRadiusScaleChange: (mode) => {
      const nextScale = mode === 'compact' ? COMPACT_RADIUS_BASE : STAR_RADIUS_BASE;
      engine.setRadiusScale(nextScale);
      if (engine.time === 0) {
        savedRadiusScale = nextScale;
      }
    },

    onTrailLengthChange: (len) => {
      renderOptions.trailLength = len;
    },

    onTrailModeChange: (mode: TrailColorMode) => {
      renderOptions.trailColorMode = mode;
    },

    onAutoTrackToggle: (enabled) => {
      renderOptions.autoTrackCamera = enabled;
    },

    onFitCamera: () => {
      if (renderOptions.viewMode === 'pov3d') {
        renderer.resetPovCamera(true);
        return;
      }
      const tel = engine.getTelemetry();
      renderer.fitBodies(engine.bodies, tel.barycenter);
    },

    onToggleGrid: (enabled) => {
      renderOptions.showGrid = enabled;
    },

    onToggleBarycenter: (enabled) => {
      renderOptions.showBarycenter = enabled;
    },

    onToggleVectors: (enabled) => {
      renderOptions.showVelocityVectors = enabled;
    },

    onToggleHorizon: (enabled) => {
      renderOptions.showEscapeHorizon = enabled;
    },

    onContinueOverride: () => {
      if (engine.endState?.type !== 'escape') return;
      ignoreEndStatesOverride = true;
      engine.clearEndState();
      isRunning = true;
      ui.updateEndStateBanner(null, engine.bodies);
      ui.updatePlaybackState(true, null);
    },

    // Music & Spotify Sync callbacks
    onStartAudioTab: async () => {
      await musicEngine.startTabCapture();
      onMusicConnected();
    },

    onStartAudioMic: async () => {
      await musicEngine.startMicCapture();
      onMusicConnected();
    },

    onStartAudioFile: async (file: File) => {
      await musicEngine.startAudioFile(file);
      onMusicConnected();
    },

    onToggleFilePlayback: () => musicEngine.toggleFilePlayback(),

    onStopAudio: () => {
      musicEngine.stop();
      syncMusicStoppedState();
      ui.setMusicFeedback(
        'Audio sync disconnected. Play Spotify in a tab and click Spotify / Tab anytime.',
        false
      );
    },

    onMusicModeChange: (mode) => {
      musicMode = mode;
      if (mode === 'pulse') {
        engine.setAudioGravityModulation(1.0, false);
        engine.setSymphonyDrive(null);
        ui.setScreensaverSymphonyBadge(false);
        ui.setPresetMetadata(currentPresetId);
      } else if (mode === 'groove') {
        engine.setSymphonyDrive(null);
        engine.setPeriodicLock(null);
        ui.setScreensaverSymphonyBadge(false);
        ui.setPresetMetadata(currentPresetId);
      } else {
        engine.setAudioGravityModulation(1.0, false);
        engine.setPeriodicLock(null);
        if (musicEngine.isActive()) {
          ui.setScreensaverSymphonyBadge(true);
        }
      }
    },

    onMusicSensitivityChange: (sens) => {
      musicSensitivity = sens;
    },
  });

  // =========================================================================
  // Canvas Pointer, Drag, Pan & Wheel Zoom Interactions
  // =========================================================================
  function getCanvasCoords(ev: PointerEvent | WheelEvent): { sx: number; sy: number } {
    const rect = canvas!.getBoundingClientRect();
    return {
      sx: ev.clientX - rect.left,
      sy: ev.clientY - rect.top,
    };
  }

  function updateCanvasCursor(): void {
    canvas!.classList.remove('cursor-grabbing', 'cursor-move', 'cursor-crosshair');
    if (draggingTarget?.kind === 'velocity' || hoveredTarget?.kind === 'velocity') {
      canvas!.classList.add('cursor-crosshair');
    } else if (draggingTarget?.kind === 'body' || hoveredTarget?.kind === 'body') {
      canvas!.classList.add('cursor-move');
    } else if (isPanning) {
      canvas!.classList.add('cursor-grabbing');
    }
  }

  canvas.addEventListener('pointerdown', (ev: PointerEvent) => {
    if (ev.button !== 0 && ev.button !== 1) return;
    const { sx, sy } = getCanvasCoords(ev);
    activePointerId = ev.pointerId;
    canvas.setPointerCapture(ev.pointerId);
    lastPointerX = sx;
    lastPointerY = sy;

    const hit = renderer.hitTest(sx, sy, engine.bodies, isEditableNow());
    if (hit !== null) {
      draggingTarget = hit;
      hoveredTarget = hit;
      isPanning = false;
    } else {
      draggingTarget = null;
      isPanning = true;
      if (renderOptions.viewMode === '2d' && renderOptions.autoTrackCamera) {
        renderOptions.autoTrackCamera = false;
        ui.setAutoTrackChecked(false);
      }
    }
    updateCanvasCursor();
  });

  canvas.addEventListener('pointermove', (ev: PointerEvent) => {
    const { sx, sy } = getCanvasCoords(ev);

    if (draggingTarget !== null && ev.pointerId === activePointerId) {
      const idx = draggingTarget.index;
      if (draggingTarget.kind === 'body') {
        const world = renderer.screenToWorld(sx, sy);
        engine.bodies[idx].x = world.x;
        engine.bodies[idx].y = world.y;
        commitInteractiveEdit(true);
      } else {
        const vel = renderer.screenTipToVelocity(engine.bodies[idx], sx, sy);
        engine.bodies[idx].vx = vel.x;
        engine.bodies[idx].vy = vel.y;
        if (zeroMomentumMode) {
          applyZeroMomentumPreserveBody(idx);
        }
        commitInteractiveEdit(true);
      }
      updateCanvasCursor();
      return;
    }

    if (isPanning && ev.pointerId === activePointerId) {
      const dx = sx - lastPointerX;
      const dy = sy - lastPointerY;
      lastPointerX = sx;
      lastPointerY = sy;
      if (renderOptions.viewMode === 'pov3d') {
        renderer.orbitPovCamera(dx, dy);
      } else {
        renderer.panByScreenDelta(dx, dy);
      }
      return;
    }

    hoveredTarget = renderer.hitTest(sx, sy, engine.bodies, isEditableNow());
    updateCanvasCursor();
  });

  function endPointerGesture(ev: PointerEvent): void {
    if (ev.pointerId !== activePointerId) return;
    draggingTarget = null;
    isPanning = false;
    activePointerId = null;
    if (canvas!.hasPointerCapture(ev.pointerId)) {
      canvas!.releasePointerCapture(ev.pointerId);
    }
    const { sx, sy } = getCanvasCoords(ev);
    hoveredTarget = renderer.hitTest(sx, sy, engine.bodies, isEditableNow());
    updateCanvasCursor();
  }

  canvas.addEventListener('pointerup', endPointerGesture);
  canvas.addEventListener('pointercancel', endPointerGesture);

  canvas.addEventListener(
    'wheel',
    (ev: WheelEvent) => {
      ev.preventDefault();
      const { sx, sy } = getCanvasCoords(ev);
      const zoomIntensity = Math.abs(ev.deltaY) > 40 ? 0.14 : 0.08;
      const factor = ev.deltaY < 0 ? 1 + zoomIntensity : 1 / (1 + zoomIntensity);

      if (renderOptions.viewMode === 'pov3d') {
        renderer.zoomPovCamera(factor);
        return;
      }

      if (renderOptions.autoTrackCamera) {
        renderOptions.autoTrackCamera = false;
        ui.setAutoTrackChecked(false);
      }
      renderer.zoomAtScreenPoint(sx, sy, factor);
    },
    { passive: false }
  );

  // =========================================================================
  // Keyboard Shortcuts
  // =========================================================================
  window.addEventListener('keydown', (ev: KeyboardEvent) => {
    const target = ev.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'TEXTAREA')
    ) {
      return;
    }

    if (ev.code === 'Space') {
      ev.preventDefault();
      togglePlayPause();
    } else if (ev.key === 'Escape') {
      if (ui.isMusicOpen()) {
        ui.setMusicPopoverOpen(false);
      } else if (appMode === 'advanced') {
        setAppMode('screensaver');
      }
    } else if (ev.key === 'a' || ev.key === 'A') {
      setAppMode(appMode === 'screensaver' ? 'advanced' : 'screensaver');
    } else if (ev.key === 'v' || ev.key === 'V') {
      setViewMode(renderOptions.viewMode === 'pov3d' ? '2d' : 'pov3d');
    } else if (ev.key === '1') {
      selectPovTarget(0);
    } else if (ev.key === '2') {
      selectPovTarget(1);
    } else if (ev.key === '3') {
      selectPovTarget(2);
    } else if (ev.key === 'm' || ev.key === 'M') {
      ui.toggleMusicPopover();
    } else if (ev.key === '[') {
      stepEternalOrbit(-1);
    } else if (ev.key === ']') {
      stepEternalOrbit(1);
    } else if (ev.key === 'r' || ev.key === 'R') {
      ev.preventDefault();
      resetToSnapshot(appMode === 'screensaver' || ev.shiftKey);
    } else if (ev.key === 't' || ev.key === 'T') {
      renderOptions.autoTrackCamera = !renderOptions.autoTrackCamera;
      ui.setAutoTrackChecked(renderOptions.autoTrackCamera);
    } else if (ev.key === 'c' || ev.key === 'C' || ev.key === '0') {
      if (renderOptions.viewMode === 'pov3d') {
        renderer.resetPovCamera(true);
      } else {
        const tel = engine.getTelemetry();
        renderer.fitBodies(engine.bodies, tel.barycenter);
      }
    } else if (ev.key === 'f' || ev.key === 'F') {
      if (!document.fullscreenElement) {
        void document.documentElement.requestFullscreen?.();
      } else {
        void document.exitFullscreen?.();
      }
    }
  });

  window.addEventListener('resize', () => {
    renderer.resize();
  });

  // Launch straight into clean Cosmic Screensaver on Figure-8 Choreography!
  setAppMode('screensaver');
  ui.updatePovUI(renderOptions.viewMode, renderOptions.povTargetIndex);
  loadPreset(initialPreset.id, true, false);

  // =========================================================================
  // 60fps Master Animation, Music Sync & Adaptive RKF45 Loop
  // =========================================================================
  let lastFrameMs = performance.now();
  let lastHudUpdateMs = 0;

  function frame(nowMs: number): void {
    const frameDtSec = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) * 0.001));
    lastFrameMs = nowMs;

    // 1. Sample real-time music spectrum (no-op idle struct when audio is off)
    const audio: AudioFeatures = musicEngine.sample(frameDtSec, musicSensitivity);

    // 2. Smoothly derive musical motion mode (3-Band Live, Rhythm Pulse, or Gravity Groove)
    const symphonyActive = audio.active && musicMode === 'symphony';

    if (audio.active) {
      if (audio.beatTriggered && isRunning) {
        beatDropCounter++;
        // Gently reverse global swirl every ~8 strong bass drops so long songs keep evolving
        if (beatDropCounter % 8 === 0) {
          swirlPhase = -swirlPhase;
        }
        const currentTel = engine.getTelemetry();
        renderer.spawnBeatRipple(
          currentTel.barycenter,
          0.55 + audio.bass * 0.65
        );
      }

      if (symphonyActive) {
        // 3-Band Free Music Motion: α = Bass, β = Melody/Pitch, γ = Highs/Percussion
        engine.setAudioGravityModulation(1.0, false);
        engine.setSymphonyDrive({
          bass: audio.bass,
          mid: audio.mid,
          treble: audio.treble,
          bassFlux: audio.bassFlux,
          midFlux: audio.midFlux,
          trebleFlux: audio.trebleFlux,
          midCentroid: audio.midCentroid,
          beat: audio.beat,
          sensitivity: musicSensitivity,
          swirlPhase,
        });
        const targetTempo = Math.min(
          2.4,
          Math.max(0.45, 0.55 + audio.energy * 1.15 + audio.beat * 0.55)
        );
        smoothedMusicTempo +=
          (targetTempo - smoothedMusicTempo) * (1 - Math.exp(-8 * frameDtSec));
      } else if (musicMode === 'groove') {
        engine.setSymphonyDrive(null);
        const targetTempo = Math.min(
          3.0,
          Math.max(0.35, 0.42 + audio.energy * 1.45 + audio.beat * 0.95)
        );
        smoothedMusicTempo +=
          (targetTempo - smoothedMusicTempo) * (1 - Math.exp(-8.5 * frameDtSec));
        const gMod = 0.72 + audio.bass * 0.65 + audio.beat * 0.25;
        engine.setAudioGravityModulation(gMod, true);
        if (audio.beatTriggered && audio.bass > 0.32 && isRunning) {
          engine.applyAudioBeatPulse(0.055 * musicSensitivity * audio.bass);
        }
      } else {
        // Rhythm Pulse: exact preset choreography preserved while tempo & visuals dance
        engine.setSymphonyDrive(null);
        engine.setAudioGravityModulation(1.0, false);
        const targetTempo = Math.min(
          3.2,
          Math.max(0.35, 0.42 + audio.energy * 1.45 + audio.beat * 0.95)
        );
        smoothedMusicTempo +=
          (targetTempo - smoothedMusicTempo) * (1 - Math.exp(-8.5 * frameDtSec));
      }
    } else {
      smoothedMusicTempo +=
        (1.0 - smoothedMusicTempo) * (1 - Math.exp(-6 * frameDtSec));
      engine.setAudioGravityModulation(1.0, false);
      engine.setSymphonyDrive(null);
    }

    // 3. Screensaver Auto-Cycle across verified eternal choreographies (disabled during 3-Band Live)
    if (
      appMode === 'screensaver' &&
      autoCycleEnabled &&
      !symphonyActive &&
      isRunning &&
      engine.endState === null
    ) {
      autoCycleElapsedSec += frameDtSec;
      if (autoCycleElapsedSec >= AUTO_CYCLE_INTERVAL_SEC) {
        stepEternalOrbit(1);
      }
    }

    // 4. Advance high-precision RKF45 physics engine
    if (isRunning && engine.endState === null) {
      const effectiveSpeed = speedMultiplier * (audio.active ? smoothedMusicTempo : 1.0);
      const simDt = frameDtSec * BASE_SIM_TIME_PER_SEC * effectiveSpeed;

      const result = engine.advance(simDt, {
        detectEndStates: !ignoreEndStatesOverride && !symphonyActive,
        maxSubsteps: 9000,
        timeBudgetMs: 11,
        onSubstep: (bodies) => {
          renderer.recordTrailSample(bodies);
        },
      });

      if (result.endState !== null) {
        isRunning = false;
        if (result.endState.type === 'collision') {
          const [i, j] = result.endState.pair;
          renderer.triggerShockwave(engine.bodies[i].color, engine.bodies[j].color);
        }
        const finalTel = engine.getTelemetry();
        ui.updateEndStateBanner(result.endState, engine.bodies);
        ui.updatePlaybackState(false, result.endState);
        ui.updateTelemetry(finalTel, engine.bodies);
      }
    }

    const telemetry = engine.getTelemetry();

    // 5. Camera update (3D Star-Rider POV or 2D Auto-Track)
    if (renderOptions.viewMode === 'pov3d') {
      renderer.updatePovCamera(
        engine.bodies,
        renderOptions.povTargetIndex,
        frameDtSec
      );
    } else if (renderOptions.autoTrackCamera && draggingTarget === null) {
      renderer.updateAutoTrack(
        engine.bodies,
        telemetry.barycenter,
        engine.endState,
        frameDtSec
      );
    }

    // 6. 60fps Canvas Render
    renderer.render(
      engine.bodies,
      telemetry,
      engine.endState,
      renderOptions,
      {
        isEditable: isEditableNow(),
        hovered: hoveredTarget,
        dragging: draggingTarget,
        selectedBodyIndex: draggingTarget?.index ?? hoveredTarget?.index ?? null,
      },
      audio,
      symphonyActive
    );

    // 7. Audio meters & throttled ~20Hz HUD telemetry updates
    if (audio.active) {
      ui.updateMusicMeters(audio);
    }

    if (nowMs - lastHudUpdateMs >= 48) {
      lastHudUpdateMs = nowMs;
      if (appMode === 'advanced') {
        ui.updateTelemetry(telemetry, engine.bodies);
      }
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

initApp();
