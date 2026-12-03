/**
 * Three-Body Observatory — Main Application Entry & Loop Controller
 *
 * Orchestrates the RKF45 PhysicsEngine, 60fps SpaceRenderer, SimulationUI,
 * custom starting-state snapshots, and direct canvas pointer manipulation.
 */

import {
  COMPACT_RADIUS_BASE,
  PhysicsEngine,
  STAR_RADIUS_BASE,
  cloneSnapshot,
  type BodySnapshot,
} from './physics.ts';
import {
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
} from './renderer.ts';
import { SimulationUI } from './ui.ts';

/** Dimensionless simulation time units advanced per real second at 1.0x speed */
const BASE_SIM_TIME_PER_SEC = 1.25;

function initApp(): void {
  const canvas = document.getElementById('sim-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error('Missing #sim-canvas element');
  }

  const initialPreset: PresetDefinition = PRESETS[0]; // Figure-8 Choreography
  const initialBodies = initialPreset.createBodies();

  const engine = new PhysicsEngine(initialBodies, initialPreset.radiusScale);
  const renderer = new SpaceRenderer(canvas);

  // Saved Custom Starting State snapshot for hard Reset (R)
  let savedStartSnapshot: BodySnapshot[] = cloneSnapshot(initialBodies);
  let savedRadiusScale = initialPreset.radiusScale;
  let hasCustomSnapshot = false;
  let editedMidRun = false;

  // Simulation playback & configuration state
  let isRunning = true;
  let speedMultiplier = initialPreset.recommendedSpeed;
  let zeroMomentumMode = true;
  let ignoreEndStatesOverride = false;

  const renderOptions: RenderOptions = {
    showGrid: true,
    showBarycenter: true,
    showVelocityVectors: false,
    showEscapeHorizon: true,
    trailLength: initialPreset.recommendedTrailLength,
    trailColorMode: 'body',
    autoTrackCamera: true,
  };

  // Interactive pointer / drag state
  let hoveredTarget: HitTarget = null;
  let draggingTarget: HitTarget = null;
  let isPanning = false;
  let activePointerId: number | null = null;
  let lastPointerX = 0;
  let lastPointerY = 0;

  function isEditableNow(): boolean {
    return !isRunning && engine.endState === null;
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

  function commitInteractiveEdit(preserveCustomBadge = true): void {
    engine.syncFromBodies(true);
    if (engine.time === 0) {
      // Pre-launch edit automatically updates the saved Custom Starting State snapshot
      savedStartSnapshot = engine.getSnapshot();
      savedRadiusScale = engine.getRadiusScale();
      hasCustomSnapshot = true;
      editedMidRun = false;
      renderer.clearTrails();
      renderer.recordTrailSample(engine.bodies);
    } else {
      editedMidRun = true;
    }

    if (preserveCustomBadge) {
      ui.setPresetMetadata('__custom__', 'Custom Setup');
    }
    ui.setSnapshotDirty(editedMidRun, hasCustomSnapshot);
    ui.syncMassControls(engine.bodies);
    ui.updateTelemetry(engine.getTelemetry(), engine.bodies);
  }

  function loadPreset(presetId: string, autoStart = true): void {
    const preset = PRESETS.find((p) => p.id === presetId);
    if (!preset) return;

    const bodies = preset.createBodies();
    savedStartSnapshot = cloneSnapshot(bodies);
    savedRadiusScale = preset.radiusScale;
    hasCustomSnapshot = false;
    editedMidRun = false;
    ignoreEndStatesOverride = false;

    engine.setRadiusScale(preset.radiusScale);
    engine.loadState(bodies);
    renderer.clearTrails();
    renderer.clearShockwave();
    renderer.recordTrailSample(engine.bodies);

    speedMultiplier = preset.recommendedSpeed;
    renderOptions.trailLength = preset.recommendedTrailLength;
    renderOptions.autoTrackCamera = true;

    renderer.setViewExtent(preset.recommendedZoom, 0, 0);

    isRunning = autoStart;
    ui.setPresetMetadata(preset.id);
    ui.setSpeedDisplay(speedMultiplier, true);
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

  function loadTrisolaris(): void {
    const bodies = generateChaoticTrisolaris();
    savedStartSnapshot = cloneSnapshot(bodies);
    savedRadiusScale = STAR_RADIUS_BASE;
    hasCustomSnapshot = true;
    editedMidRun = false;
    ignoreEndStatesOverride = false;

    engine.setRadiusScale(STAR_RADIUS_BASE);
    engine.loadState(bodies);
    renderer.clearTrails();
    renderer.clearShockwave();
    renderer.recordTrailSample(engine.bodies);

    const tel = engine.getTelemetry();
    renderer.fitBodies(engine.bodies, tel.barycenter);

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

    engine.setRadiusScale(savedRadiusScale);
    engine.loadState(cloneSnapshot(savedStartSnapshot));
    renderer.clearTrails();
    renderer.clearShockwave();
    renderer.recordTrailSample(engine.bodies);

    const tel = engine.getTelemetry();
    renderer.fitBodies(engine.bodies, tel.barycenter);

    isRunning = autoPlay;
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
    const bodies = createCleanSandbox();
    savedStartSnapshot = cloneSnapshot(bodies);
    savedRadiusScale = STAR_RADIUS_BASE;
    hasCustomSnapshot = true;
    editedMidRun = false;
    ignoreEndStatesOverride = false;

    engine.setRadiusScale(STAR_RADIUS_BASE);
    engine.loadState(bodies);
    renderer.clearTrails();
    renderer.clearShockwave();
    renderer.recordTrailSample(engine.bodies);

    renderer.setViewExtent(4.2, 0, 0);
    isRunning = false;

    ui.setPresetMetadata(
      '__custom__',
      'Clean Sandbox',
      'Neutral 3-star canvas ready for custom experiments. Drag stars and velocity vectors, adjust masses, then press Launch (Space).'
    );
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
    hasCustomSnapshot = true;
    editedMidRun = false;
    ui.setSnapshotDirty(false, true);
  }

  function togglePlayPause(): void {
    if (engine.endState !== null) {
      // If halted on end-state, hitting Launch/Space replays from the saved start snapshot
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

  const ui = new SimulationUI(PRESETS, engine.bodies, {
    onTogglePlay: () => togglePlayPause(),
    onReset: (autoPlay = false) => resetToSnapshot(autoPlay),
    onClear: () => clearSandbox(),
    onSaveSnapshot: () => saveCurrentAsSnapshot(),
    onSelectPreset: (id) => loadPreset(id, true),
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
      if (renderOptions.autoTrackCamera) {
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
      renderer.panByScreenDelta(dx, dy);
      return;
    }

    // Hover feedback when paused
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
    } else if (ev.key === 'r' || ev.key === 'R') {
      ev.preventDefault();
      resetToSnapshot(ev.shiftKey);
    } else if (ev.key === 't' || ev.key === 'T') {
      renderOptions.autoTrackCamera = !renderOptions.autoTrackCamera;
      ui.setAutoTrackChecked(renderOptions.autoTrackCamera);
    } else if (ev.key === 'c' || ev.key === 'C' || ev.key === '0') {
      const tel = engine.getTelemetry();
      renderer.fitBodies(engine.bodies, tel.barycenter);
    }
  });

  window.addEventListener('resize', () => {
    renderer.resize();
  });

  // Initialize default view cleanly (Figure-8 Choreography running live!)
  loadPreset(initialPreset.id, true);

  // =========================================================================
  // 60fps Master Animation & Adaptive Astrophysics Loop
  // =========================================================================
  let lastFrameMs = performance.now();
  let lastHudUpdateMs = 0;

  function frame(nowMs: number): void {
    const frameDtSec = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) * 0.001));
    lastFrameMs = nowMs;

    if (isRunning && engine.endState === null) {
      const simDt = frameDtSec * BASE_SIM_TIME_PER_SEC * speedMultiplier;

      const result = engine.advance(simDt, {
        detectEndStates: !ignoreEndStatesOverride,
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

    if (renderOptions.autoTrackCamera && draggingTarget === null) {
      renderer.updateAutoTrack(
        engine.bodies,
        telemetry.barycenter,
        engine.endState,
        frameDtSec
      );
    }

    renderer.render(engine.bodies, telemetry, engine.endState, renderOptions, {
      isEditable: isEditableNow(),
      hovered: hoveredTarget,
      dragging: draggingTarget,
      selectedBodyIndex: draggingTarget?.index ?? hoveredTarget?.index ?? null,
    });

    // Update HUD telemetry smoothly (~20Hz) so DOM touches never impact 60fps canvas
    if (nowMs - lastHudUpdateMs >= 48) {
      lastHudUpdateMs = nowMs;
      ui.updateTelemetry(telemetry, engine.bodies);
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

initApp();
