/**
 * Pure 60fps HTML5 Canvas Astrophysics Renderer
 *
 * Features:
 * - HiDPI (devicePixelRatio) razor-sharp canvas rendering
 * - Parallax deep-space starfield & adaptive Cartesian coordinate grid
 * - Escape Horizon (R = 18) boundary indicator
 * - Zero-GC typed ring-buffer trails with Body-Colored & Velocity-Plasma modes
 * - Glowing mass-scaled stars (r ∝ m^(1/3)) with coronas & diffraction spikes
 * - Interactive position & velocity vector gizmos with live numeric readouts
 * - Animated collision shockwave rings & hyperbolic escape / binary highlights
 * - Smooth cursor-centered zoom, pan, and Auto-Track camera
 */

import {
  ESCAPE_RADIUS,
  type BodyState,
  type EndState,
  type Telemetry,
  type Vec2,
} from './physics.ts';
import type { AudioFeatures } from './audio.ts';

export type TrailColorMode = 'body' | 'velocity';
export type ViewMode = '2d' | 'pov3d';

export interface CameraState {
  /** World X at viewport center */
  x: number;
  /** World Y at viewport center */
  y: number;
  /** Screen CSS pixels per world unit */
  scale: number;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface CelestialStar3D {
  x: number;
  y: number;
  z: number;
  size: number;
  alpha: number;
  twinklePhase: number;
  twinkleSpeed: number;
  tint: string;
}

interface DustMote3D {
  x: number;
  y: number;
  z: number;
  alpha: number;
}

export type HitTarget =
  | { kind: 'velocity'; index: number }
  | { kind: 'body'; index: number }
  | null;

export interface InteractionOverlay {
  isEditable: boolean;
  hovered: HitTarget;
  dragging: HitTarget;
  selectedBodyIndex: number | null;
}

export interface RenderOptions {
  showGrid: boolean;
  showBarycenter: boolean;
  showVelocityVectors: boolean;
  showEscapeHorizon: boolean;
  trailLength: number;
  trailColorMode: TrailColorMode;
  autoTrackCamera: boolean;
  /** Visual star size multiplier (0.5x - 2.2x) */
  starSizeScale: number;
  /** Atmospheric corona & glow multiplier (0.4x - 2.0x) */
  glowIntensity: number;
  /** 2D Top-Down vs 3D Star-Rider POV */
  viewMode: ViewMode;
  /** Which star index (0=α Cyan, 1=β Gold, 2=γ Rose) the 3D POV camera follows */
  povTargetIndex: 0 | 1 | 2;
}

interface BackgroundStar {
  nx: number; // normalized [0, 1]
  ny: number;
  size: number;
  alpha: number;
  twinklePhase: number;
  twinkleSpeed: number;
  tint: string;
}

interface ShockwaveSpark {
  angle: number;
  speed: number;
  size: number;
  color: string;
}

interface BeatRipple {
  bornMs: number;
  originWorld: Vec2;
  strength: number;
  rgb: string;
}

const MAX_TRAIL_CAPACITY = 4000;

/** Zero-GC ring buffer storing (x, y, speed) orbital trail samples */
class TrailRingBuffer {
  public readonly xs = new Float64Array(MAX_TRAIL_CAPACITY);
  public readonly ys = new Float64Array(MAX_TRAIL_CAPACITY);
  public readonly speeds = new Float64Array(MAX_TRAIL_CAPACITY);
  public head = 0;
  public count = 0;

  public push(x: number, y: number, speed: number): void {
    this.xs[this.head] = x;
    this.ys[this.head] = y;
    this.speeds[this.head] = speed;
    this.head = (this.head + 1) % MAX_TRAIL_CAPACITY;
    if (this.count < MAX_TRAIL_CAPACITY) {
      this.count++;
    }
  }

  public clear(): void {
    this.head = 0;
    this.count = 0;
  }
}

/** Parse hex color (#rrggbb) into [r, g, b] */
function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

/**
 * Plasma / astrophysics velocity colormap:
 * t = 0 (slow): deep sapphire -> electric cyan -> solar gold -> hot coral-white (t = 1)
 */
function velocityColorRgb(t: number): [number, number, number] {
  const u = Math.max(0, Math.min(1, t));
  if (u < 0.33) {
    const f = u / 0.33;
    return [
      Math.round(37 + f * (34 - 37)),
      Math.round(99 + f * (211 - 99)),
      Math.round(235 + f * (238 - 235)),
    ];
  }
  if (u < 0.68) {
    const f = (u - 0.33) / 0.35;
    return [
      Math.round(34 + f * (251 - 34)),
      Math.round(211 + f * (191 - 211)),
      Math.round(238 + f * (36 - 238)),
    ];
  }
  const f = (u - 0.68) / 0.32;
  return [
    Math.round(251 + f * (255 - 251)),
    Math.round(191 + f * (110 - 191)),
    Math.round(36 + f * (160 - 36)),
  ];
}

function chooseNiceGridStep(worldSpanPer100Px: number): number {
  const raw = Math.max(worldSpanPer100Px, 1e-4);
  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  const frac = raw / base;
  if (frac < 1.5) return base;
  if (frac < 3.5) return 2 * base;
  if (frac < 7.5) return 5 * base;
  return 10 * base;
}

function formatGridTick(value: number, step: number): string {
  if (Math.abs(value) < step * 1e-4) return '0';
  if (step >= 1) return value.toFixed(0);
  if (step >= 0.1) return value.toFixed(1);
  return value.toFixed(2);
}

export class SpaceRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 1;
  private height = 1;
  private dpr = 1;

  public camera: CameraState = { x: 0, y: 0, scale: 120 };
  private trails: [TrailRingBuffer, TrailRingBuffer, TrailRingBuffer] = [
    new TrailRingBuffer(),
    new TrailRingBuffer(),
    new TrailRingBuffer(),
  ];

  // Smoothed reference speed for velocity-colored trails
  private speedReference = 1.5;

  // Starfield, 3D celestial sphere, cosmic dust, music ripples, transition veil & shockwave
  private bgStars: BackgroundStar[] = [];
  private celestialStars3D: CelestialStar3D[] = [];
  private dustMotes3D: DustMote3D[] = [];
  private shockwaveStartMs: number | null = null;
  private shockwaveSparks: ShockwaveSpark[] = [];
  private beatRipples: BeatRipple[] = [];
  private transitionStartMs: number | null = null;
  private currentStarSizeScale = 1.0;

  // 3D Star-Rider POV Camera basis & user free-look offsets
  private povPos: Vec3 = { x: 0, y: -3, z: 1.4 };
  private povForward: Vec3 = { x: 0, y: 1, z: -0.25 };
  private povRight: Vec3 = { x: 1, y: 0, z: 0 };
  private povUp: Vec3 = { x: 0, y: 0.25, z: 0.968 };
  private povSmoothLookDir: Vec2 = { x: 0, y: 1 };
  private povBankRoll = 0;
  private povChaseDist = 1.55; // 0.05 (cockpit) .. 6.5 (wide 3D chase)
  private povYawOffset = 0;
  private povPitchOffset = 0.24;
  private povInitialized = false;
  private povLastVel: Vec2 = { x: 0, y: 0 };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) {
      throw new Error('Could not initialize 2D canvas context');
    }
    this.ctx = context;
    this.initStarfield(180);
    this.initCelestial3D(300, 75);
    this.resize();
  }

  private initStarfield(count: number): void {
    const tints = ['#dbeafe', '#f8fafc', '#fef3c7', '#e0f2fe', '#fce7f3'];
    // Deterministic seeded PRNG so the starfield looks intentional and balanced
    let seed = 421337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    this.bgStars = [];
    for (let i = 0; i < count; i++) {
      this.bgStars.push({
        nx: rand(),
        ny: rand(),
        size: 0.55 + rand() * 1.35,
        alpha: 0.14 + rand() * 0.42,
        twinklePhase: rand() * Math.PI * 2,
        twinkleSpeed: 0.4 + rand() * 1.4,
        tint: tints[Math.floor(rand() * tints.length)],
      });
    }
  }

  private initCelestial3D(starCount: number, dustCount: number): void {
    const tints = ['#dbeafe', '#f8fafc', '#fef3c7', '#bae6fd', '#fce7f3', '#ddd6fe'];
    let seed = 918273;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // Uniform 3D celestial sphere + gentle galactic Milky Way band tilted 30°
    this.celestialStars3D = [];
    for (let i = 0; i < starCount; i++) {
      const inBand = i < starCount * 0.36;
      let x: number;
      let y: number;
      let z: number;
      if (inBand) {
        const theta = rand() * Math.PI * 2;
        const spread = (rand() - 0.5) * 0.32;
        const bx = Math.cos(theta);
        const by = Math.sin(theta);
        const bz = spread;
        // Tilt galactic band by 32 deg about X axis
        const cosT = Math.cos(0.56);
        const sinT = Math.sin(0.56);
        x = bx;
        y = by * cosT - bz * sinT;
        z = by * sinT + bz * cosT;
      } else {
        const u = rand() * 2 - 1;
        const phi = rand() * Math.PI * 2;
        const s = Math.sqrt(Math.max(0, 1 - u * u));
        x = s * Math.cos(phi);
        y = s * Math.sin(phi);
        z = u;
      }
      const len = Math.hypot(x, y, z) || 1;
      this.celestialStars3D.push({
        x: x / len,
        y: y / len,
        z: z / len,
        size: inBand ? 0.65 + rand() * 1.35 : 0.75 + rand() * 1.6,
        alpha: inBand ? 0.25 + rand() * 0.55 : 0.2 + rand() * 0.62,
        twinklePhase: rand() * Math.PI * 2,
        twinkleSpeed: 0.5 + rand() * 1.6,
        tint: tints[Math.floor(rand() * tints.length)],
      });
    }

    // 3D local cosmic dust motes wrapping around camera for exhilarating speed sensation
    this.dustMotes3D = [];
    for (let i = 0; i < dustCount; i++) {
      this.dustMotes3D.push({
        x: (rand() - 0.5) * 12,
        y: (rand() - 0.5) * 12,
        z: (rand() - 0.5) * 6,
        alpha: 0.16 + rand() * 0.35,
      });
    }
  }

  /** Reset 3D POV camera free-look & snap cleanly on next frame */
  public resetPovCamera(resetOffsets = true): void {
    this.povInitialized = false;
    if (resetOffsets) {
      this.povYawOffset = 0;
      this.povPitchOffset = 0.24;
      this.povChaseDist = 1.55;
      this.povBankRoll = 0;
    }
  }

  /** Drag canvas in 3D POV mode to free-look / orbit around the followed star */
  public orbitPovCamera(dxPx: number, dyPx: number): void {
    this.povYawOffset -= dxPx * 0.0055;
    this.povPitchOffset = Math.max(
      -0.25,
      Math.min(1.05, this.povPitchOffset + dyPx * 0.0045)
    );
  }

  /** Mouse wheel in 3D POV zooms smoothly from cockpit (0.06) to wide 3D chase (6.5) */
  public zoomPovCamera(zoomFactor: number): void {
    this.povChaseDist = Math.max(0.06, Math.min(6.5, this.povChaseDist / zoomFactor));
  }

  /** Update smooth gimbal-stabilized 3D POV camera tracking the chosen star */
  public updatePovCamera(
    bodies: readonly BodyState[],
    targetIndex: 0 | 1 | 2,
    frameDtSec: number
  ): void {
    const target = bodies[targetIndex];
    const j = (targetIndex + 1) % 3;
    const k = (targetIndex + 2) % 3;
    const bj = bodies[j];
    const bk = bodies[k];
    const mOthers = Math.max(bj.mass + bk.mass, 1e-6);

    // Center of mass of the OTHER two suns so they sweep cinematically across your windshield
    const othersX = (bj.mass * bj.x + bk.mass * bk.x) / mOthers;
    const othersY = (bj.mass * bj.y + bk.mass * bk.y) / mOthers;

    const toOthersX = othersX - target.x;
    const toOthersY = othersY - target.y;
    const distOthers = Math.hypot(toOthersX, toOthersY);
    const dirOthersX = distOthers > 1e-4 ? toOthersX / distOthers : 1;
    const dirOthersY = distOthers > 1e-4 ? toOthersY / distOthers : 0;

    // Blend 74% toward the other two suns + 26% along star's velocity for thrilling momentum
    const speed = Math.hypot(target.vx, target.vy);
    const velDirX = speed > 0.05 ? target.vx / speed : dirOthersX;
    const velDirY = speed > 0.05 ? target.vy / speed : dirOthersY;

    let rawLookX = dirOthersX * 0.74 + velDirX * 0.26;
    let rawLookY = dirOthersY * 0.74 + velDirY * 0.26;
    const rawLen = Math.hypot(rawLookX, rawLookY);
    if (rawLen > 1e-4) {
      rawLookX /= rawLen;
      rawLookY /= rawLen;
    } else {
      rawLookX = dirOthersX;
      rawLookY = dirOthersY;
    }

    if (!this.povInitialized) {
      this.povSmoothLookDir = { x: rawLookX, y: rawLookY };
      this.povLastVel = { x: target.vx, y: target.vy };
      this.povBankRoll = 0;
    } else {
      const lookLerp = 1 - Math.exp(-3.6 * frameDtSec);
      this.povSmoothLookDir.x += (rawLookX - this.povSmoothLookDir.x) * lookLerp;
      this.povSmoothLookDir.y += (rawLookY - this.povSmoothLookDir.y) * lookLerp;
      const sl = Math.hypot(this.povSmoothLookDir.x, this.povSmoothLookDir.y) || 1;
      this.povSmoothLookDir.x /= sl;
      this.povSmoothLookDir.y /= sl;
    }

    // Apply user free-look yaw offset around Z axis
    const cosY = Math.cos(this.povYawOffset);
    const sinY = Math.sin(this.povYawOffset);
    const flatFwdX = this.povSmoothLookDir.x * cosY - this.povSmoothLookDir.y * sinY;
    const flatFwdY = this.povSmoothLookDir.x * sinY + this.povSmoothLookDir.y * cosY;

    // Scale chase distance slightly for larger orbits (like Tatooine / Sun-Planet-Moon)
    const scaleBoost = Math.max(1, Math.min(2.6, distOthers * 0.28));
    const effectiveDist = this.povChaseDist * scaleBoost;
    const camHeight =
      (0.14 + effectiveDist * (0.28 + Math.max(-0.15, this.povPitchOffset * 0.75)));

    const desiredPos: Vec3 = {
      x: target.x - flatFwdX * effectiveDist,
      y: target.y - flatFwdY * effectiveDist,
      z: Math.max(0.08, camHeight),
    };

    // Aim point slightly ahead of the followed star toward the other two suns
    const lookAhead = Math.max(0.9, distOthers * 0.55);
    const aimPoint: Vec3 = {
      x: target.x + flatFwdX * lookAhead,
      y: target.y + flatFwdY * lookAhead,
      z: -0.05 - this.povPitchOffset * 0.22,
    };

    if (!this.povInitialized) {
      this.povPos = { ...desiredPos };
      this.povInitialized = true;
    } else {
      // Smooth glide when switching stars mid-flight, responsive tracking during slingshots
      const posLerp = 1 - Math.exp(-7.5 * frameDtSec);
      this.povPos.x += (desiredPos.x - this.povPos.x) * posLerp;
      this.povPos.y += (desiredPos.y - this.povPos.y) * posLerp;
      this.povPos.z += (desiredPos.z - this.povPos.z) * posLerp;
    }

    // Compute subtle cinematic banking roll from lateral acceleration
    const dvx = (target.vx - this.povLastVel.x) / Math.max(frameDtSec, 0.004);
    const dvy = (target.vy - this.povLastVel.y) / Math.max(frameDtSec, 0.004);
    this.povLastVel = { x: target.vx, y: target.vy };
    const lateralAcc = flatFwdX * dvy - flatFwdY * dvx;
    const targetBank = Math.max(-0.24, Math.min(0.24, -lateralAcc * 0.028));
    this.povBankRoll += (targetBank - this.povBankRoll) * (1 - Math.exp(-4.5 * frameDtSec));

    // Build orthonormal camera basis (Forward, Right, Up) with bank roll
    const fx = aimPoint.x - this.povPos.x;
    const fy = aimPoint.y - this.povPos.y;
    const fz = aimPoint.z - this.povPos.z;
    const fLen = Math.hypot(fx, fy, fz) || 1;
    const F: Vec3 = { x: fx / fLen, y: fy / fLen, z: fz / fLen };

    // World up = (0, 0, 1); Right = normalize(F x WorldUp)
    let rx = F.y;
    let ry = -F.x;
    let rz = 0;
    const rLen = Math.hypot(rx, ry) || 1;
    rx /= rLen;
    ry /= rLen;

    // Base camera Up = Right x F
    const ux = ry * F.z - rz * F.y;
    const uy = rz * F.x - rx * F.z;
    const uz = rx * F.y - ry * F.x;

    // Apply banking roll around Forward axis
    const cb = Math.cos(this.povBankRoll);
    const sb = Math.sin(this.povBankRoll);
    this.povForward = F;
    this.povRight = {
      x: rx * cb + ux * sb,
      y: ry * cb + uy * sb,
      z: rz * cb + uz * sb,
    };
    this.povUp = {
      x: ux * cb - rx * sb,
      y: uy * cb - ry * sb,
      z: uz * cb - rz * sb,
    };
  }

  public resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
  }

  public getViewportSize(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  /** Record current body positions & speeds into the trail ring buffers */
  public recordTrailSample(bodies: readonly BodyState[]): void {
    let maxSpeed = 0;
    for (let i = 0; i < 3; i++) {
      const b = bodies[i];
      this.trails[i].push(b.x, b.y, b.speed);
      if (b.speed > maxSpeed) maxSpeed = b.speed;
    }
    // Smoothly adapt velocity color scale without flickering
    if (maxSpeed > 0.05) {
      const target = Math.max(0.8, Math.min(maxSpeed * 1.15, 16));
      this.speedReference = this.speedReference * 0.96 + target * 0.04;
    }
  }

  public clearTrails(): void {
    for (let i = 0; i < 3; i++) {
      this.trails[i].clear();
    }
    this.speedReference = 1.6;
  }

  /** Trigger collision shockwave visual animation */
  public triggerShockwave(colorA: string, colorB: string): void {
    this.shockwaveStartMs = performance.now();
    this.shockwaveSparks = [];
    const sparkCount = 26;
    for (let i = 0; i < sparkCount; i++) {
      const angle = (i / sparkCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      this.shockwaveSparks.push({
        angle,
        speed: 45 + Math.random() * 125,
        size: 1.3 + Math.random() * 2.2,
        color: i % 3 === 0 ? '#ffffff' : i % 2 === 0 ? colorA : colorB,
      });
    }
  }

  public clearShockwave(): void {
    this.shockwaveStartMs = null;
    this.shockwaveSparks = [];
  }

  /** Spawn a subtle expanding gravitational-wave ripple on a musical beat drop */
  public spawnBeatRipple(originWorld: Vec2, strength: number): void {
    const palette = ['56, 189, 248', '168, 85, 247', '251, 191, 36', '251, 113, 133'];
    const rgb = palette[Math.floor(Math.random() * palette.length)];
    this.beatRipples.push({
      bornMs: performance.now(),
      originWorld: { x: originWorld.x, y: originWorld.y },
      strength: Math.max(0.35, Math.min(1.2, strength)),
      rgb,
    });
    if (this.beatRipples.length > 10) {
      this.beatRipples.shift();
    }
  }

  public clearBeatRipples(): void {
    this.beatRipples = [];
  }

  /** Trigger a brief smooth dark-space fade-in when switching orbits */
  public triggerTransitionFade(): void {
    this.transitionStartMs = performance.now();
  }

  /** Convert world coordinates (y-up) to canvas CSS pixels (y-down) */
  public worldToScreen(wx: number, wy: number): Vec2 {
    return {
      x: this.width * 0.5 + (wx - this.camera.x) * this.camera.scale,
      y: this.height * 0.5 - (wy - this.camera.y) * this.camera.scale,
    };
  }

  /** Convert canvas CSS pixels (y-down) to world coordinates (y-up) */
  public screenToWorld(sx: number, sy: number): Vec2 {
    return {
      x: this.camera.x + (sx - this.width * 0.5) / this.camera.scale,
      y: this.camera.y - (sy - this.height * 0.5) / this.camera.scale,
    };
  }

  /** Pixels per unit speed for interactive velocity vector arrows */
  public getVelocityVectorPxScale(): number {
    return Math.max(46, Math.min(110, this.camera.scale * 0.78));
  }

  /** Compute screen position of a body's draggable velocity handle */
  public getVelocityHandleScreen(body: BodyState): {
    origin: Vec2;
    tip: Vec2;
    isZeroStub: boolean;
  } {
    const origin = this.worldToScreen(body.x, body.y);
    const vScale = this.getVelocityVectorPxScale();
    const speed = Math.hypot(body.vx, body.vy);

    if (speed < 1e-4) {
      // Provide a clean grabbable zero-velocity nub offset right of the star
      const stubLen = Math.max(this.getStarVisualRadiusPx(body) + 22, 34);
      return {
        origin,
        tip: { x: origin.x + stubLen, y: origin.y },
        isZeroStub: true,
      };
    }

    return {
      origin,
      tip: {
        x: origin.x + body.vx * vScale,
        y: origin.y - body.vy * vScale,
      },
      isZeroStub: false,
    };
  }

  /** Convert a dragged screen tip point back to world velocity (vx, vy) */
  public screenTipToVelocity(body: BodyState, tipSx: number, tipSy: number): Vec2 {
    const origin = this.worldToScreen(body.x, body.y);
    const vScale = this.getVelocityVectorPxScale();
    const dx = tipSx - origin.x;
    const dy = origin.y - tipSy;

    // Snap neatly to exact zero when dragged back right onto the star center
    if (Math.hypot(dx, dy) < 8) {
      return { x: 0, y: 0 };
    }

    return {
      x: dx / vScale,
      y: dy / vScale,
    };
  }

  /** Visual rendered star core radius in CSS pixels (strictly proportional to m^(1/3)) */
  public getStarVisualRadiusPx(body: BodyState, sizeScale = this.currentStarSizeScale): number {
    const cbrtM = Math.cbrt(Math.max(body.mass, 0.05));
    const physicalPx = body.radius * this.camera.scale;
    // Ensure clear visibility at wide zoom while matching physical radius 1:1 when zoomed in
    const minVisualPx = Math.max(3.5, Math.min(26, 5.8 * cbrtM * sizeScale));
    return Math.max(physicalPx, minVisualPx);
  }

  /** Zoom smoothly around a specific screen point (mouse wheel) */
  public zoomAtScreenPoint(sx: number, sy: number, zoomFactor: number): void {
    const before = this.screenToWorld(sx, sy);
    const nextScale = Math.max(6, Math.min(1400, this.camera.scale * zoomFactor));
    this.camera.scale = nextScale;
    const after = this.screenToWorld(sx, sy);
    this.camera.x += before.x - after.x;
    this.camera.y += before.y - after.y;
  }

  /** Pan camera by screen CSS pixel delta */
  public panByScreenDelta(dxPx: number, dyPx: number): void {
    this.camera.x -= dxPx / this.camera.scale;
    this.camera.y += dyPx / this.camera.scale;
  }

  /** Set camera to frame a world half-extent cleanly centered on (cx, cy) */
  public setViewExtent(halfExtentWorld: number, cx = 0, cy = 0): void {
    const minDim = Math.min(this.width, this.height);
    const usableHalfPx = Math.max(120, minDim * 0.44);
    this.camera.x = cx;
    this.camera.y = cy;
    this.camera.scale = Math.max(8, Math.min(800, usableHalfPx / Math.max(halfExtentWorld, 0.5)));
  }

  /** Fit all 3 bodies comfortably in the viewport */
  public fitBodies(bodies: readonly BodyState[], barycenter: Vec2): void {
    let maxR = 1.4;
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      const d = Math.hypot(b.x - barycenter.x, b.y - barycenter.y);
      if (d > maxR) maxR = d;
    }
    this.setViewExtent(maxR * 1.45, barycenter.x, barycenter.y);
  }

  /** Smoothly track the barycenter and adapt zoom when Auto-Track is enabled */
  public updateAutoTrack(
    bodies: readonly BodyState[],
    barycenter: Vec2,
    endState: EndState,
    frameDtSec: number
  ): void {
    const alphaPos = 1 - Math.exp(-5.5 * frameDtSec);
    const alphaZoom = 1 - Math.exp(-2.8 * frameDtSec);

    let targetX = barycenter.x;
    let targetY = barycenter.y;
    let maxDist = 1.5;

    if (endState?.type === 'escape') {
      // Frame both the escaping star and surviving binary nicely
      for (let i = 0; i < 3; i++) {
        const d = Math.hypot(bodies[i].x - targetX, bodies[i].y - targetY);
        if (d > maxDist) maxDist = d;
      }
      maxDist = Math.min(maxDist, 24);
    } else if (endState?.type === 'collision') {
      targetX = endState.impactPoint.x;
      targetY = endState.impactPoint.y;
      maxDist = Math.max(1.8, Math.min(4.5, (Math.min(this.width, this.height) * 0.44) / this.camera.scale));
    } else {
      for (let i = 0; i < 3; i++) {
        const d = Math.hypot(bodies[i].x - targetX, bodies[i].y - targetY);
        if (d > maxDist) maxDist = d;
      }
      maxDist = Math.min(maxDist, 22);
    }

    const minDim = Math.min(this.width, this.height);
    const desiredScale = Math.max(
      14,
      Math.min(260, (minDim * 0.39) / Math.max(maxDist * 1.25, 1.4))
    );

    this.camera.x += (targetX - this.camera.x) * alphaPos;
    this.camera.y += (targetY - this.camera.y) * alphaPos;
    this.camera.scale += (desiredScale - this.camera.scale) * alphaZoom;
  }

  /** Hit-test draggable handles (velocity arrowheads prioritized over star bodies) */
  public hitTest(
    sx: number,
    sy: number,
    bodies: readonly BodyState[],
    isEditable: boolean
  ): HitTarget {
    if (!isEditable) return null;

    // 1. Velocity arrowhead handles first
    for (let i = 0; i < bodies.length; i++) {
      const handle = this.getVelocityHandleScreen(bodies[i]);
      const d = Math.hypot(sx - handle.tip.x, sy - handle.tip.y);
      if (d <= 16) {
        return { kind: 'velocity', index: i };
      }
    }

    // 2. Star bodies
    let closestIdx = -1;
    let closestDist = Infinity;
    for (let i = 0; i < bodies.length; i++) {
      const pos = this.worldToScreen(bodies[i].x, bodies[i].y);
      const hitRadius = Math.max(this.getStarVisualRadiusPx(bodies[i]) + 10, 18);
      const d = Math.hypot(sx - pos.x, sy - pos.y);
      if (d <= hitRadius && d < closestDist) {
        closestDist = d;
        closestIdx = i;
      }
    }

    if (closestIdx >= 0) {
      return { kind: 'body', index: closestIdx };
    }

    return null;
  }

  /** Main 60fps Canvas render pass */
  public render(
    bodies: readonly BodyState[],
    telemetry: Telemetry,
    endState: EndState,
    options: RenderOptions,
    interaction: InteractionOverlay,
    audio?: AudioFeatures,
    symphonyActive = false
  ): void {
    const ctx = this.ctx;
    const nowMs = performance.now();
    this.currentStarSizeScale = options.starSizeScale;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    if (options.viewMode === 'pov3d') {
      this.renderPov3D(
        ctx,
        bodies,
        telemetry,
        endState,
        options,
        nowMs,
        audio,
        symphonyActive
      );
      // Transition fade veil also applies cleanly in 3D POV
      if (this.transitionStartMs !== null) {
        const dt = (nowMs - this.transitionStartMs) * 0.001;
        if (dt < 0.48) {
          const veilAlpha = Math.pow(1 - dt / 0.48, 2) * 0.72;
          ctx.fillStyle = `rgba(3, 6, 15, ${veilAlpha.toFixed(3)})`;
          ctx.fillRect(0, 0, this.width, this.height);
        } else {
          this.transitionStartMs = null;
        }
      }
      ctx.restore();
      return;
    }

    // 1. Deep-space background gradient & audio-shimmered starfield
    this.drawBackground(ctx, nowMs, audio);

    // 2. Subtle adaptive Cartesian coordinate grid
    if (options.showGrid) {
      this.drawCoordinateGrid(ctx);
    }

    // 3. Escape Horizon circle (R = 18 centered on barycenter)
    if (options.showEscapeHorizon) {
      this.drawEscapeHorizon(ctx, telemetry.barycenter);
    }

    // 3b. Subtle audio-reactive gravitational wave ripples on beat hits
    if (this.beatRipples.length > 0) {
      this.drawBeatRipples(ctx, nowMs);
    }

    // 4. Orbital trails (Body-colored or Velocity-colored, per-band reactive in 3-Band Live mode)
    if (options.trailLength > 0) {
      this.drawTrails(
        ctx,
        bodies,
        options.trailLength,
        options.trailColorMode,
        audio,
        symphonyActive
      );
    }

    // 5. End-state escape highlights (surviving binary halo + escaped trajectory beacon)
    if (endState?.type === 'escape') {
      this.drawEscapeHighlights(ctx, bodies, endState, nowMs);
    }

    // 6. Barycenter crosshair
    if (options.showBarycenter) {
      this.drawBarycenterCrosshair(ctx, telemetry.barycenter);
    }

    // 7. Interactive velocity vectors (when paused/editable or toggled on)
    if (interaction.isEditable || options.showVelocityVectors) {
      this.drawVelocityVectors(ctx, bodies, interaction);
    }

    // 8. Glowing mass-scaled stars (each star pulses to its own band in 3-Band Live mode)
    this.drawStars(ctx, bodies, interaction, endState, options, nowMs, audio, symphonyActive);

    // 9. Collision shockwave ring animation
    if (endState?.type === 'collision') {
      this.drawCollisionShockwave(ctx, endState, nowMs);
    }

    // 10. Active drag numeric readout pill (position or velocity)
    if (interaction.isEditable && interaction.dragging !== null) {
      this.drawDragReadout(ctx, bodies, interaction.dragging);
    }

    // 11. Subtle dark-space crossfade veil on orbit transition
    if (this.transitionStartMs !== null) {
      const dt = (nowMs - this.transitionStartMs) * 0.001;
      if (dt < 0.48) {
        const veilAlpha = Math.pow(1 - dt / 0.48, 2) * 0.72;
        ctx.fillStyle = `rgba(3, 6, 15, ${veilAlpha.toFixed(3)})`;
        ctx.fillRect(0, 0, this.width, this.height);
      } else {
        this.transitionStartMs = null;
      }
    }

    ctx.restore();
  }

  private drawBackground(
    ctx: CanvasRenderingContext2D,
    nowMs: number,
    audio?: AudioFeatures
  ): void {
    const cx = this.width * 0.5;
    const cy = this.height * 0.5;
    const maxR = Math.hypot(cx, cy);

    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxR);
    grad.addColorStop(0, '#070d1b');
    grad.addColorStop(0.55, '#040812');
    grad.addColorStop(1, '#02040a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.width, this.height);

    // Subtle atmospheric nebula pulse behind the barycenter when music is active
    if (audio?.active && (audio.bass > 0.03 || audio.beat > 0.03)) {
      const nebAlpha = Math.min(0.16, audio.bass * 0.1 + audio.beat * 0.07);
      const nebGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxR * 0.65);
      nebGrad.addColorStop(0, `rgba(56, 189, 248, ${nebAlpha.toFixed(3)})`);
      nebGrad.addColorStop(0.45, `rgba(139, 92, 246, ${(nebAlpha * 0.45).toFixed(3)})`);
      nebGrad.addColorStop(1, 'rgba(3, 6, 15, 0)');
      ctx.fillStyle = nebGrad;
      ctx.fillRect(0, 0, this.width, this.height);
    }

    // Subtle parallax twinkling starfield (shimmers gently with treble when music is active)
    const tSec = nowMs * 0.001;
    const trebleBoost = audio?.active ? 1 + audio.treble * 1.15 : 1;
    const pxShift = ((-this.camera.x * 6) % this.width + this.width) % this.width;
    const pyShift = ((this.camera.y * 6) % this.height + this.height) % this.height;

    for (let i = 0; i < this.bgStars.length; i++) {
      const s = this.bgStars[i];
      const sx = (s.nx * this.width + pxShift) % this.width;
      const sy = (s.ny * this.height + pyShift) % this.height;
      const twinkle = 0.72 + 0.28 * Math.sin(tSec * s.twinkleSpeed + s.twinklePhase);
      ctx.globalAlpha = Math.min(0.95, s.alpha * twinkle * trebleBoost);
      ctx.fillStyle = s.tint;
      ctx.beginPath();
      ctx.arc(sx, sy, s.size * (audio?.active ? 1 + audio.treble * 0.35 : 1), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawBeatRipples(ctx: CanvasRenderingContext2D, nowMs: number): void {
    ctx.save();
    const duration = 1.35;
    const maxRadius = Math.min(this.width, this.height) * 0.46;

    for (let i = this.beatRipples.length - 1; i >= 0; i--) {
      const rip = this.beatRipples[i];
      const t = (nowMs - rip.bornMs) * 0.001 / duration;
      if (t >= 1) {
        this.beatRipples.splice(i, 1);
        continue;
      }
      const p = this.worldToScreen(rip.originWorld.x, rip.originWorld.y);
      const eased = 1 - Math.pow(1 - t, 2.6);
      const r = 16 + eased * maxRadius * rip.strength;
      const alpha = Math.pow(1 - t, 1.8) * 0.26 * rip.strength;
      ctx.strokeStyle = `rgba(${rip.rgb}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = Math.max(0.8, 2.2 * (1 - t * 0.6));
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawCoordinateGrid(ctx: CanvasRenderingContext2D): void {
    const scale = this.camera.scale;
    const step = chooseNiceGridStep(95 / scale);

    const topLeft = this.screenToWorld(0, 0);
    const bottomRight = this.screenToWorld(this.width, this.height);
    const minX = Math.floor(topLeft.x / step) * step;
    const maxX = Math.ceil(bottomRight.x / step) * step;
    const minY = Math.floor(bottomRight.y / step) * step;
    const maxY = Math.ceil(topLeft.y / step) * step;

    ctx.save();
    ctx.lineWidth = 1;

    // Minor grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.065)';
    ctx.beginPath();
    for (let x = minX; x <= maxX + step * 0.01; x += step) {
      if (Math.abs(x) < step * 1e-4) continue;
      const sx = Math.round(this.worldToScreen(x, 0).x) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, this.height);
    }
    for (let y = minY; y <= maxY + step * 0.01; y += step) {
      if (Math.abs(y) < step * 1e-4) continue;
      const sy = Math.round(this.worldToScreen(0, y).y) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(this.width, sy);
    }
    ctx.stroke();

    // Principal axes (x = 0, y = 0)
    const origin = this.worldToScreen(0, 0);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.beginPath();
    if (origin.x >= -1 && origin.x <= this.width + 1) {
      const ox = Math.round(origin.x) + 0.5;
      ctx.moveTo(ox, 0);
      ctx.lineTo(ox, this.height);
    }
    if (origin.y >= -1 && origin.y <= this.height + 1) {
      const oy = Math.round(origin.y) + 0.5;
      ctx.moveTo(0, oy);
      ctx.lineTo(this.width, oy);
    }
    ctx.stroke();

    // Crisp subtle tick labels along the bottom/left edges
    ctx.font = '10px "JetBrains Mono", "SF Mono", ui-monospace, monospace';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.34)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    for (let x = minX; x <= maxX + step * 0.01; x += step) {
      const sx = this.worldToScreen(x, 0).x;
      if (sx < 42 || sx > this.width - 42) continue;
      ctx.fillText(formatGridTick(x, step), sx, this.height - 6);
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let y = minY; y <= maxY + step * 0.01; y += step) {
      const sy = this.worldToScreen(0, y).y;
      if (sy < 64 || sy > this.height - 32) continue;
      ctx.fillText(formatGridTick(y, step), 8, sy);
    }

    ctx.restore();
  }

  private drawEscapeHorizon(ctx: CanvasRenderingContext2D, barycenter: Vec2): void {
    const center = this.worldToScreen(barycenter.x, barycenter.y);
    const radiusPx = ESCAPE_RADIUS * this.camera.scale;

    // Skip drawing if completely off-screen and huge
    if (radiusPx > Math.max(this.width, this.height) * 6) return;

    ctx.save();
    ctx.strokeStyle = 'rgba(244, 63, 94, 0.22)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([7, 7]);
    ctx.beginPath();
    ctx.arc(center.x, center.y, radiusPx, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Label at top of escape circle if visible
    const labelY = center.y - radiusPx - 8;
    if (labelY > 14 && labelY < this.height - 14 && center.x > 0 && center.x < this.width) {
      ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = 'rgba(244, 63, 94, 0.52)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`ESCAPE HORIZON · R = ${ESCAPE_RADIUS}`, center.x, labelY);
    }
    ctx.restore();
  }

  private drawTrails(
    ctx: CanvasRenderingContext2D,
    bodies: readonly BodyState[],
    trailLength: number,
    mode: TrailColorMode,
    audio?: AudioFeatures,
    symphonyActive = false
  ): void {
    const BUCKETS = 28;
    const perStarBand = audio?.active
      ? [audio.bass, audio.mid, audio.treble]
      : [0, 0, 0];

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let bIdx = 0; bIdx < 3; bIdx++) {
      const buf = this.trails[bIdx];
      const totalPts = Math.min(buf.count, trailLength);
      if (totalPts < 2) continue;

      const starEnergy = symphonyActive
        ? perStarBand[bIdx]
        : (audio?.active ? audio.mid : 0);
      const widthBoost = audio?.active
        ? 1 + starEnergy * 0.72 + (bIdx === 0 || !symphonyActive ? audio.beat * 0.32 : 0)
        : 1;
      const alphaBoost = audio?.active ? 1 + starEnergy * 0.18 : 1;

      const oldestOffset = buf.count - totalPts;
      const startRing =
        (buf.head - buf.count + oldestOffset + MAX_TRAIL_CAPACITY * 2) %
        MAX_TRAIL_CAPACITY;

      const [br, bg, bb] = hexToRgb(bodies[bIdx].color);

      if (mode === 'body') {
        const segsTotal = totalPts - 1;
        const stepPerBucket = Math.max(1, Math.ceil(segsTotal / BUCKETS));

        for (let startSeg = 0; startSeg < segsTotal; startSeg += stepPerBucket) {
          const endSeg = Math.min(segsTotal, startSeg + stepPerBucket);
          const frac = (startSeg + endSeg) / (2 * segsTotal); // 0 = tail, 1 = head
          const alpha = Math.min(0.98, (0.03 + Math.pow(frac, 1.7) * 0.86) * alphaBoost);
          const lineW = (0.8 + frac * 1.9) * widthBoost;

          ctx.strokeStyle = `rgba(${br}, ${bg}, ${bb}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = lineW;
          ctx.beginPath();

          let prevIdx = (startRing + startSeg) % MAX_TRAIL_CAPACITY;
          let p0 = this.worldToScreen(buf.xs[prevIdx], buf.ys[prevIdx]);
          ctx.moveTo(p0.x, p0.y);

          for (let s = startSeg + 1; s <= endSeg; s++) {
            const idx = (startRing + s) % MAX_TRAIL_CAPACITY;
            const p = this.worldToScreen(buf.xs[idx], buf.ys[idx]);
            ctx.lineTo(p.x, p.y);
          }
          ctx.stroke();
        }
      } else {
        // Velocity-colored plasma trail (chunked finely for smooth speed gradients at 60fps)
        const segsTotal = totalPts - 1;
        const maxChunks = 70;
        const chunkLen = Math.max(1, Math.ceil(segsTotal / maxChunks));
        const vRef = Math.max(this.speedReference, 0.5);

        for (let startSeg = 0; startSeg < segsTotal; startSeg += chunkLen) {
          const endSeg = Math.min(segsTotal, startSeg + chunkLen);
          const midSeg = Math.floor((startSeg + endSeg) * 0.5);
          const frac = (startSeg + endSeg) / (2 * segsTotal);
          const midIdx = (startRing + midSeg) % MAX_TRAIL_CAPACITY;
          const normSpeed = Math.min(1, buf.speeds[midIdx] / vRef);
          const [vr, vg, vb] = velocityColorRgb(normSpeed);

          const alpha = Math.min(0.98, (0.04 + Math.pow(frac, 1.55) * 0.88) * alphaBoost);
          ctx.strokeStyle = `rgba(${vr}, ${vg}, ${vb}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = (0.9 + frac * 1.9) * widthBoost;
          ctx.beginPath();

          const idx0 = (startRing + startSeg) % MAX_TRAIL_CAPACITY;
          const p0 = this.worldToScreen(buf.xs[idx0], buf.ys[idx0]);
          ctx.moveTo(p0.x, p0.y);

          for (let s = startSeg + 1; s <= endSeg; s++) {
            const idx = (startRing + s) % MAX_TRAIL_CAPACITY;
            const p = this.worldToScreen(buf.xs[idx], buf.ys[idx]);
            ctx.lineTo(p.x, p.y);
          }
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }

  private drawBarycenterCrosshair(ctx: CanvasRenderingContext2D, cm: Vec2): void {
    const p = this.worldToScreen(cm.x, cm.y);
    const arm = 8;
    const gap = 3;

    ctx.save();
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.72)';
    ctx.lineWidth = 1.25;

    ctx.beginPath();
    ctx.moveTo(p.x - arm, p.y);
    ctx.lineTo(p.x - gap, p.y);
    ctx.moveTo(p.x + gap, p.y);
    ctx.lineTo(p.x + arm, p.y);
    ctx.moveTo(p.x, p.y - arm);
    ctx.lineTo(p.x, p.y - gap);
    ctx.moveTo(p.x, p.y + gap);
    ctx.lineTo(p.x, p.y + arm);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(p.x, p.y, 2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(52, 211, 153, 0.85)';
    ctx.fill();

    ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = 'rgba(52, 211, 153, 0.75)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('CM', p.x + 6, p.y + 5);
    ctx.restore();
  }

  private drawVelocityVectors(
    ctx: CanvasRenderingContext2D,
    bodies: readonly BodyState[],
    interaction: InteractionOverlay
  ): void {
    ctx.save();

    for (let i = 0; i < bodies.length; i++) {
      const body = bodies[i];
      const handle = this.getVelocityHandleScreen(body);
      const isHovered =
        interaction.hovered?.kind === 'velocity' && interaction.hovered.index === i;
      const isDragging =
        interaction.dragging?.kind === 'velocity' && interaction.dragging.index === i;
      const active = isHovered || isDragging;

      // Skip zero-velocity stub when simulation is actively running
      if (handle.isZeroStub && !interaction.isEditable) continue;

      const dx = handle.tip.x - handle.origin.x;
      const dy = handle.tip.y - handle.origin.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;

      const ux = dx / len;
      const uy = dy / len;

      // Shaft
      ctx.beginPath();
      if (handle.isZeroStub) {
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = active
          ? 'rgba(255, 255, 255, 0.92)'
          : 'rgba(148, 163, 184, 0.45)';
        ctx.lineWidth = active ? 2 : 1.3;
      } else {
        ctx.setLineDash([]);
        ctx.strokeStyle = active ? '#ffffff' : body.color;
        ctx.globalAlpha = interaction.isEditable ? (active ? 1 : 0.85) : 0.55;
        ctx.lineWidth = active ? 2.6 : 1.9;
      }

      ctx.moveTo(handle.origin.x, handle.origin.y);
      ctx.lineTo(handle.tip.x, handle.tip.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Arrowhead
      const headLen = active ? 11 : 8.5;
      const headWidth = active ? 6.5 : 5;
      const baseX = handle.tip.x - ux * headLen;
      const baseY = handle.tip.y - uy * headLen;
      const px = -uy * headWidth;
      const py = ux * headWidth;

      ctx.beginPath();
      ctx.moveTo(handle.tip.x, handle.tip.y);
      ctx.lineTo(baseX + px, baseY + py);
      ctx.lineTo(baseX - px, baseY - py);
      ctx.closePath();
      ctx.fillStyle = active
        ? '#ffffff'
        : handle.isZeroStub
          ? 'rgba(148, 163, 184, 0.7)'
          : body.color;
      ctx.fill();

      // Interactive drag halo around arrowhead when paused/editable
      if (interaction.isEditable) {
        ctx.beginPath();
        ctx.arc(handle.tip.x, handle.tip.y, active ? 11 : 7, 0, Math.PI * 2);
        ctx.strokeStyle = active
          ? 'rgba(255, 255, 255, 0.9)'
          : 'rgba(226, 232, 240, 0.28)';
        ctx.lineWidth = active ? 1.8 : 1;
        ctx.stroke();

        if (handle.isZeroStub) {
          ctx.font = '500 9px "JetBrains Mono", ui-monospace, monospace';
          ctx.fillStyle = active ? '#f8fafc' : 'rgba(148, 163, 184, 0.65)';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText('v=0', handle.tip.x + 11, handle.tip.y);
        }
      }

      ctx.globalAlpha = 1;
    }

    ctx.restore();
  }

  private drawStars(
    ctx: CanvasRenderingContext2D,
    bodies: readonly BodyState[],
    interaction: InteractionOverlay,
    endState: EndState,
    options: RenderOptions,
    nowMs: number,
    audio?: AudioFeatures,
    symphonyActive = false
  ): void {
    ctx.save();

    const bandLabels = ['BASS', 'MID', 'HIGH'];

    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      const pos = this.worldToScreen(b.x, b.y);
      const [cr, cg, cb] = hexToRgb(b.color);

      // In 3-Band Live mode, each star pulses strictly to ITS OWN instrument band!
      let starBand = 0;
      let starFlux = 0;
      if (audio?.active) {
        if (symphonyActive) {
          starBand = i === 0 ? audio.bass : i === 1 ? audio.mid : audio.treble;
          starFlux = i === 0 ? Math.max(audio.beat, audio.bassFlux) : i === 1 ? audio.midFlux : audio.trebleFlux;
        } else {
          starBand = audio.bass;
          starFlux = audio.beat;
        }
      }

      const audioPulse = audio?.active ? 1 + starBand * 0.62 + starFlux * 0.48 : 1;
      const corePulse = audio?.active ? 1 + starBand * 0.22 + starFlux * 0.16 : 1;
      const rCore = this.getStarVisualRadiusPx(b, options.starSizeScale) * corePulse;

      const isHovered =
        interaction.hovered?.kind === 'body' && interaction.hovered.index === i;
      const isDragging =
        interaction.dragging?.kind === 'body' && interaction.dragging.index === i;
      const isCollided =
        endState?.type === 'collision' &&
        (endState.pair[0] === i || endState.pair[1] === i);

      // Outer atmospheric corona glow (scales gently with mass, glowIntensity & band energy)
      const glowRadius =
        rCore *
        (3.1 + Math.min(1.6, Math.cbrt(b.mass) * 0.45)) *
        options.glowIntensity *
        audioPulse;
      const corona = ctx.createRadialGradient(
        pos.x,
        pos.y,
        rCore * 0.15,
        pos.x,
        pos.y,
        glowRadius
      );
      corona.addColorStop(0, `rgba(255, 255, 255, 0.95)`);
      corona.addColorStop(0.24, `rgba(${cr}, ${cg}, ${cb}, ${Math.min(0.95, 0.72 * Math.sqrt(options.glowIntensity)).toFixed(2)})`);
      corona.addColorStop(0.55, `rgba(${cr}, ${cg}, ${cb}, ${Math.min(0.45, 0.22 * options.glowIntensity).toFixed(2)})`);
      corona.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);

      ctx.fillStyle = corona;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, glowRadius, 0, Math.PI * 2);
      ctx.fill();

      // Subtle diffraction spikes for heavier stars (m >= 4) or sharp band peaks
      if (b.mass >= 4 || (audio?.active && (starFlux > 0.32 || starBand > 0.68))) {
        const spikeFactor = b.mass >= 4
          ? 2.1 + Math.min(1.4, Math.log10(b.mass) * 0.9)
          : 1.55 + starFlux * 1.65;
        const spikeLen = rCore * spikeFactor * options.glowIntensity;
        ctx.save();
        ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${Math.min(0.75, 0.35 * audioPulse).toFixed(2)})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(pos.x - spikeLen, pos.y);
        ctx.lineTo(pos.x + spikeLen, pos.y);
        ctx.moveTo(pos.x, pos.y - spikeLen);
        ctx.lineTo(pos.x, pos.y + spikeLen);
        ctx.stroke();
        ctx.restore();
      }

      // Luminous photosphere core
      const coreGrad = ctx.createRadialGradient(
        pos.x - rCore * 0.22,
        pos.y - rCore * 0.22,
        rCore * 0.08,
        pos.x,
        pos.y,
        rCore
      );
      coreGrad.addColorStop(0, '#ffffff');
      coreGrad.addColorStop(0.55, `rgb(${Math.min(255, cr + 55)}, ${Math.min(255, cg + 55)}, ${Math.min(255, cb + 55)})`);
      coreGrad.addColorStop(1, b.color);

      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, rCore, 0, Math.PI * 2);
      ctx.fill();

      // True physical collision radius ring when zoomed in close or hovered
      const physPx = b.radius * this.camera.scale;
      if (physPx >= 3 && (interaction.isEditable || isCollided)) {
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, physPx, 0, Math.PI * 2);
        ctx.strokeStyle = isCollided
          ? 'rgba(255, 255, 255, 0.95)'
          : `rgba(${cr}, ${cg}, ${cb}, 0.55)`;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Interactive editable selection / hover ring
      if (interaction.isEditable && (isHovered || isDragging)) {
        const pulse = 1 + 0.06 * Math.sin(nowMs * 0.008);
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, (rCore + 8) * pulse, 0, Math.PI * 2);
        ctx.strokeStyle = isDragging ? '#ffffff' : 'rgba(248, 250, 252, 0.78)';
        ctx.lineWidth = isDragging ? 2 : 1.5;
        ctx.stroke();
      }

      // Clean star identifier + mass or 3-Band Live music role tag
      ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(248, 250, 252, 0.88)';
      const tagText = interaction.isEditable
        ? `${b.symbol} (${b.mass.toFixed(1)})`
        : symphonyActive && audio?.active
          ? `${b.symbol} · ${bandLabels[i]}`
          : b.symbol;
      ctx.fillText(tagText, pos.x, pos.y - rCore - 6);
    }

    ctx.restore();
  }

  private drawEscapeHighlights(
    ctx: CanvasRenderingContext2D,
    bodies: readonly BodyState[],
    endState: Extract<EndState, { type: 'escape' }>,
    nowMs: number
  ): void {
    const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.006);

    ctx.save();

    // 1. Highlight surviving binary pair with a glowing orbital halo & tether
    const [j, k] = endState.binaryIndices;
    const bj = bodies[j];
    const bk = bodies[k];
    const pj = this.worldToScreen(bj.x, bj.y);
    const pk = this.worldToScreen(bk.x, bk.y);

    const mPair = bj.mass + bk.mass;
    const cmX = (bj.mass * bj.x + bk.mass * bk.x) / mPair;
    const cmY = (bj.mass * bj.y + bk.mass * bk.y) / mPair;
    const pCm = this.worldToScreen(cmX, cmY);

    const sepPx = Math.hypot(pk.x - pj.x, pk.y - pj.y);
    const haloRadius = Math.max(30, sepPx * 0.65 + 18);

    // Connecting tether between surviving pair
    ctx.strokeStyle = endState.binaryBound
      ? 'rgba(52, 211, 153, 0.55)'
      : 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pj.x, pj.y);
    ctx.lineTo(pk.x, pk.y);
    ctx.stroke();

    // Binary orbital halo ring
    ctx.strokeStyle = endState.binaryBound
      ? `rgba(52, 211, 153, ${(0.45 + 0.35 * pulse).toFixed(2)})`
      : 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([8, 5]);
    ctx.beginPath();
    ctx.arc(pCm.x, pCm.y, haloRadius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Label for surviving pair
    ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = endState.binaryBound ? '#34d399' : '#94a3b8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(
      endState.binaryBound ? 'SURVIVING BOUND BINARY' : 'SURVIVING PAIR',
      pCm.x,
      pCm.y + haloRadius + 7
    );

    // 2. Highlight the escaped star with beacon ring + escape vector ray
    const esc = bodies[endState.escapedIndex];
    const pEsc = this.worldToScreen(esc.x, esc.y);
    const rVis = this.getStarVisualRadiusPx(esc);

    // Beacon pulse rings
    ctx.strokeStyle = `rgba(251, 113, 133, ${(0.55 + 0.4 * pulse).toFixed(2)})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(pEsc.x, pEsc.y, rVis + 12 + pulse * 6, 0, Math.PI * 2);
    ctx.stroke();

    // Outward hyperbolic escape ray
    const speed = Math.hypot(esc.vx, esc.vy) || 1;
    const ux = esc.vx / speed;
    const uy = -esc.vy / speed;
    ctx.strokeStyle = 'rgba(251, 113, 133, 0.8)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(pEsc.x + ux * (rVis + 6), pEsc.y + uy * (rVis + 6));
    ctx.lineTo(pEsc.x + ux * (rVis + 64), pEsc.y + uy * (rVis + 64));
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = '#fb7185';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(`ESCAPED STAR ${esc.symbol}`, pEsc.x, pEsc.y + rVis + 22);

    ctx.restore();
  }

  private drawCollisionShockwave(
    ctx: CanvasRenderingContext2D,
    endState: Extract<EndState, { type: 'collision' }>,
    nowMs: number
  ): void {
    const p = this.worldToScreen(endState.impactPoint.x, endState.impactPoint.y);
    const elapsedSec =
      this.shockwaveStartMs !== null ? (nowMs - this.shockwaveStartMs) * 0.001 : 0;

    ctx.save();

    // Initial bright plasma flash (fades over first 0.65s)
    if (elapsedSec < 0.7) {
      const flashAlpha = Math.pow(1 - elapsedSec / 0.7, 2);
      const flashR = 14 + elapsedSec * 90;
      const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, flashR);
      grad.addColorStop(0, `rgba(255, 255, 255, ${(flashAlpha * 0.95).toFixed(3)})`);
      grad.addColorStop(0.45, `rgba(251, 191, 36, ${(flashAlpha * 0.65).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(244, 63, 94, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, flashR, 0, Math.PI * 2);
      ctx.fill();
    }

    // Expanding shockwave rings (continuous subtle repeating echo after main blast)
    const drawRing = (t: number, maxR: number, width: number, rgb: string) => {
      if (t < 0 || t > 1) return;
      const eased = 1 - Math.pow(1 - t, 3);
      const r = 6 + eased * maxR;
      const alpha = Math.pow(1 - t, 1.5);
      ctx.strokeStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = width * (1 - t * 0.65);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.stroke();
    };

    // Primary blast + secondary wave
    drawRing(elapsedSec / 1.4, 150, 4.2, '255, 244, 214');
    drawRing((elapsedSec - 0.14) / 1.6, 125, 2.8, '251, 113, 133');

    // Subtle looping singularity beacon pulse after initial blast
    const loopT = (elapsedSec % 2.2) / 2.2;
    drawRing(loopT, 56, 1.6, '251, 191, 36');

    // Ejecta sparks for first 1.5s
    if (elapsedSec < 1.5) {
      const fade = Math.pow(1 - elapsedSec / 1.5, 1.4);
      ctx.globalAlpha = fade;
      for (let i = 0; i < this.shockwaveSparks.length; i++) {
        const sp = this.shockwaveSparks[i];
        const dist = sp.speed * elapsedSec * (1 - 0.25 * elapsedSec);
        const sx = p.x + Math.cos(sp.angle) * dist;
        const sy = p.y + Math.sin(sp.angle) * dist;
        ctx.fillStyle = sp.color;
        ctx.beginPath();
        ctx.arc(sx, sy, sp.size * (0.4 + 0.6 * fade), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Impact crosshair label
    ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = '#fde68a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('STELLAR IMPACT', p.x, p.y + 24);

    ctx.restore();
  }

  private drawDragReadout(
    ctx: CanvasRenderingContext2D,
    bodies: readonly BodyState[],
    dragging: NonNullable<HitTarget>
  ): void {
    const body = bodies[dragging.index];
    let anchor: Vec2;
    let lines: string[];

    if (dragging.kind === 'body') {
      anchor = this.worldToScreen(body.x, body.y);
      lines = [
        `STAR ${body.symbol} POSITION`,
        `x: ${body.x >= 0 ? '+' : ''}${body.x.toFixed(3)}   y: ${body.y >= 0 ? '+' : ''}${body.y.toFixed(3)}`,
      ];
    } else {
      const handle = this.getVelocityHandleScreen(body);
      anchor = handle.tip;
      const speed = Math.hypot(body.vx, body.vy);
      const deg = (Math.atan2(body.vy, body.vx) * 180) / Math.PI;
      lines = [
        `STAR ${body.symbol} VELOCITY`,
        `vx: ${body.vx >= 0 ? '+' : ''}${body.vx.toFixed(3)}   vy: ${body.vy >= 0 ? '+' : ''}${body.vy.toFixed(3)}`,
        `|v|: ${speed.toFixed(3)}   θ: ${deg.toFixed(1)}°`,
      ];
    }

    ctx.save();
    ctx.font = '500 11px "JetBrains Mono", ui-monospace, monospace';
    const paddingX = 10;
    const paddingY = 7;
    const lineH = 15;
    let maxW = 0;
    for (const l of lines) {
      const w = ctx.measureText(l).width;
      if (w > maxW) maxW = w;
    }

    const boxW = maxW + paddingX * 2;
    const boxH = lines.length * lineH + paddingY * 2 - 2;
    let bx = anchor.x + 16;
    let by = anchor.y - boxH - 12;

    if (bx + boxW > this.width - 12) bx = anchor.x - boxW - 16;
    if (by < 12) by = anchor.y + 18;

    // Translucent dark-space pill
    ctx.fillStyle = 'rgba(7, 12, 24, 0.92)';
    ctx.strokeStyle = body.color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 7);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (let i = 0; i < lines.length; i++) {
      ctx.fillStyle = i === 0 ? body.color : '#e2e8f0';
      ctx.fillText(lines[i], bx + paddingX, by + paddingY + i * lineH);
    }

    ctx.restore();
  }

  // ==========================================================================
  // 3D STAR-RIDER POV PERSPECTIVE RENDERER
  // ==========================================================================

  private getPovFocalLength(): number {
    // 64° vertical FOV for dramatic cinema-scale 3D perspective
    return (this.height * 0.5) / Math.tan((64 * Math.PI) / 360);
  }

  private worldToCam3D(wx: number, wy: number, wz: number): Vec3 {
    const dx = wx - this.povPos.x;
    const dy = wy - this.povPos.y;
    const dz = wz - this.povPos.z;
    return {
      x: dx * this.povRight.x + dy * this.povRight.y + dz * this.povRight.z,
      y: dx * this.povUp.x + dy * this.povUp.y + dz * this.povUp.z,
      z: dx * this.povForward.x + dy * this.povForward.y + dz * this.povForward.z,
    };
  }

  private project3D(
    wx: number,
    wy: number,
    wz: number
  ): { sx: number; sy: number; zc: number } | null {
    const c = this.worldToCam3D(wx, wy, wz);
    if (c.z <= 0.08) return null;
    const f = this.getPovFocalLength();
    return {
      sx: this.width * 0.5 + (c.x / c.z) * f,
      sy: this.height * 0.5 - (c.y / c.z) * f,
      zc: c.z,
    };
  }

  /** Project a 3D world segment with exact near-plane clipping (zNear = 0.08) */
  private clipAndProjectSegment(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number
  ): { x0: number; y0: number; x1: number; y1: number; avgZ: number } | null {
    const zNear = 0.08;
    const ca = this.worldToCam3D(ax, ay, az);
    const cb = this.worldToCam3D(bx, by, bz);

    if (ca.z <= zNear && cb.z <= zNear) return null;

    let x0 = ca.x;
    let y0 = ca.y;
    let z0 = ca.z;
    let x1 = cb.x;
    let y1 = cb.y;
    let z1 = cb.z;

    if (z0 <= zNear) {
      const t = (zNear - z0) / (z1 - z0);
      x0 = x0 + (x1 - x0) * t;
      y0 = y0 + (y1 - y0) * t;
      z0 = zNear;
    } else if (z1 <= zNear) {
      const t = (zNear - z1) / (z0 - z1);
      x1 = x1 + (x0 - x1) * t;
      y1 = y1 + (y0 - y1) * t;
      z1 = zNear;
    }

    const f = this.getPovFocalLength();
    const hw = this.width * 0.5;
    const hh = this.height * 0.5;
    return {
      x0: hw + (x0 / z0) * f,
      y0: hh - (y0 / z0) * f,
      x1: hw + (x1 / z1) * f,
      y1: hh - (y1 / z1) * f,
      avgZ: (z0 + z1) * 0.5,
    };
  }

  private renderPov3D(
    ctx: CanvasRenderingContext2D,
    bodies: readonly BodyState[],
    telemetry: Telemetry,
    endState: EndState,
    options: RenderOptions,
    nowMs: number,
    audio?: AudioFeatures,
    symphonyActive = false
  ): void {
    const targetBody = bodies[options.povTargetIndex];

    // 1. 3D Deep Space Skybox + Rotating Celestial Sphere Starfield
    this.drawPov3DBackground(ctx, targetBody, nowMs, audio);

    // 2. 3D Perspective Orbital Horizon Grid (anchored beneath orbital plane at z = -0.35)
    if (options.showGrid) {
      this.drawPov3DGrid(ctx);
    }

    // 3. 3D Escape Horizon Ring (R = 18)
    if (options.showEscapeHorizon) {
      this.drawPov3DRing(
        ctx,
        telemetry.barycenter.x,
        telemetry.barycenter.y,
        0,
        ESCAPE_RADIUS,
        'rgba(244, 63, 94, 0.28)',
        1.4
      );
    }

    // 4. 3D Beat Ripples radiating flat across the orbital plane
    if (this.beatRipples.length > 0) {
      this.drawPov3DBeatRipples(ctx, nowMs);
    }

    // 5. 3D Perspective Orbital Trails (near-plane clipped + depth-scaled width)
    if (options.trailLength > 0) {
      this.drawPov3DTrails(
        ctx,
        bodies,
        options.trailLength,
        options.trailColorMode,
        audio,
        symphonyActive
      );
    }

    // 6. 3D Rushing Cosmic Dust / Velocity Streaks
    this.drawPov3DDust(ctx, targetBody, audio);

    // 7. 3D Barycenter Beacon
    if (options.showBarycenter) {
      this.drawPov3DBarycenter(ctx, telemetry.barycenter);
    }

    // 8. Depth-Sorted (Back-to-Front) 3D Volumetric Glowing Stars
    this.drawPov3DStars(ctx, bodies, options, endState, nowMs, audio, symphonyActive);

    // 9. 3D End-State Effects (Shockwave / Escape Highlight)
    if (endState !== null) {
      this.drawPov3DEndEffects(ctx, bodies, endState, nowMs);
    }

    // 10. Subtle Cockpit Color Aura matching the Star You Are Riding
    this.drawPov3DCockpitRim(ctx, targetBody, audio);
  }

  private drawPov3DBackground(
    ctx: CanvasRenderingContext2D,
    targetBody: BodyState,
    nowMs: number,
    audio?: AudioFeatures
  ): void {
    const cx = this.width * 0.5;
    const cy = this.height * 0.5;
    const maxR = Math.hypot(cx, cy);

    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxR);
    grad.addColorStop(0, '#070e1f');
    grad.addColorStop(0.55, '#030712');
    grad.addColorStop(1, '#010308');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.width, this.height);

    // Subtle atmospheric hue matching your followed star + music bass
    const [tr, tg, tb] = hexToRgb(targetBody.color);
    const nebAlpha = audio?.active
      ? Math.min(0.2, 0.05 + audio.bass * 0.1 + audio.beat * 0.07)
      : 0.045;
    const neb = ctx.createRadialGradient(cx, this.height * 0.65, 0, cx, cy, maxR * 0.85);
    neb.addColorStop(0, `rgba(${tr}, ${tg}, ${tb}, ${nebAlpha.toFixed(3)})`);
    neb.addColorStop(0.5, `rgba(99, 102, 241, ${(nebAlpha * 0.35).toFixed(3)})`);
    neb.addColorStop(1, 'rgba(2, 4, 12, 0)');
    ctx.fillStyle = neb;
    ctx.fillRect(0, 0, this.width, this.height);

    // Project 3D celestial sphere stars using camera rotation basis only
    const f = this.getPovFocalLength();
    const tSec = nowMs * 0.001;
    const trebleBoost = audio?.active ? 1 + audio.treble * 1.15 : 1;

    for (let i = 0; i < this.celestialStars3D.length; i++) {
      const s = this.celestialStars3D[i];
      const cz = s.x * this.povForward.x + s.y * this.povForward.y + s.z * this.povForward.z;
      if (cz <= 0.1) continue;

      const cxp = s.x * this.povRight.x + s.y * this.povRight.y + s.z * this.povRight.z;
      const cyp = s.x * this.povUp.x + s.y * this.povUp.y + s.z * this.povUp.z;
      const sx = cx + (cxp / cz) * f;
      const sy = cy - (cyp / cz) * f;

      if (sx < -4 || sx > this.width + 4 || sy < -4 || sy > this.height + 4) continue;

      const twinkle = 0.72 + 0.28 * Math.sin(tSec * s.twinkleSpeed + s.twinklePhase);
      ctx.globalAlpha = Math.min(0.95, s.alpha * twinkle * trebleBoost);
      ctx.fillStyle = s.tint;
      ctx.beginPath();
      ctx.arc(sx, sy, s.size * (audio?.active ? 1 + audio.treble * 0.35 : 1), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawPov3DGrid(ctx: CanvasRenderingContext2D): void {
    // Grounded 3D reference plane just below the orbital plane (z = -0.35)
    const gridZ = -0.35;
    const step = 1.5;
    const halfSpan = 16;
    const baseX = Math.round(this.povPos.x / step) * step;
    const baseY = Math.round(this.povPos.y / step) * step;

    ctx.save();
    ctx.lineWidth = 1;

    // Draw finely subdivided segments so distance fog fades smoothly to the horizon
    const subStep = 3.0;
    for (let gx = baseX - halfSpan; gx <= baseX + halfSpan; gx += step) {
      const isAxis = Math.abs(gx) < 0.01;
      for (let gy = baseY - halfSpan; gy < baseY + halfSpan; gy += subStep) {
        const seg = this.clipAndProjectSegment(gx, gy, gridZ, gx, gy + subStep, gridZ);
        if (!seg) continue;
        const fade = Math.max(0, 1 - seg.avgZ / 22);
        if (fade <= 0.02) continue;
        ctx.strokeStyle = isAxis
          ? `rgba(148, 163, 184, ${(fade * 0.22).toFixed(3)})`
          : `rgba(148, 163, 184, ${(fade * 0.1).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(seg.x0, seg.y0);
        ctx.lineTo(seg.x1, seg.y1);
        ctx.stroke();
      }
    }

    for (let gy = baseY - halfSpan; gy <= baseY + halfSpan; gy += step) {
      const isAxis = Math.abs(gy) < 0.01;
      for (let gx = baseX - halfSpan; gx < baseX + halfSpan; gx += subStep) {
        const seg = this.clipAndProjectSegment(gx, gy, gridZ, gx + subStep, gy, gridZ);
        if (!seg) continue;
        const fade = Math.max(0, 1 - seg.avgZ / 22);
        if (fade <= 0.02) continue;
        ctx.strokeStyle = isAxis
          ? `rgba(148, 163, 184, ${(fade * 0.22).toFixed(3)})`
          : `rgba(148, 163, 184, ${(fade * 0.1).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(seg.x0, seg.y0);
        ctx.lineTo(seg.x1, seg.y1);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  private drawPov3DRing(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    strokeStyle: string,
    lineWidth: number
  ): void {
    const segs = 64;
    ctx.save();
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const proj = this.clipAndProjectSegment(
        cx + Math.cos(a0) * radius,
        cy + Math.sin(a0) * radius,
        cz,
        cx + Math.cos(a1) * radius,
        cy + Math.sin(a1) * radius,
        cz
      );
      if (!proj) continue;
      ctx.moveTo(proj.x0, proj.y0);
      ctx.lineTo(proj.x1, proj.y1);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawPov3DBeatRipples(ctx: CanvasRenderingContext2D, nowMs: number): void {
    const duration = 1.35;
    for (let i = this.beatRipples.length - 1; i >= 0; i--) {
      const rip = this.beatRipples[i];
      const t = ((nowMs - rip.bornMs) * 0.001) / duration;
      if (t >= 1) {
        this.beatRipples.splice(i, 1);
        continue;
      }
      const eased = 1 - Math.pow(1 - t, 2.4);
      const radiusWorld = 0.25 + eased * 6.5 * rip.strength;
      const alpha = Math.pow(1 - t, 1.7) * 0.34 * rip.strength;
      this.drawPov3DRing(
        ctx,
        rip.originWorld.x,
        rip.originWorld.y,
        0,
        radiusWorld,
        `rgba(${rip.rgb}, ${alpha.toFixed(3)})`,
        Math.max(0.8, 2.4 * (1 - t * 0.6))
      );
    }
  }

  private drawPov3DTrails(
    ctx: CanvasRenderingContext2D,
    bodies: readonly BodyState[],
    trailLength: number,
    mode: TrailColorMode,
    audio?: AudioFeatures,
    symphonyActive = false
  ): void {
    const perStarBand = audio?.active ? [audio.bass, audio.mid, audio.treble] : [0, 0, 0];
    const vRef = Math.max(this.speedReference, 0.5);

    ctx.save();
    ctx.lineCap = 'round';

    for (let bIdx = 0; bIdx < 3; bIdx++) {
      const buf = this.trails[bIdx];
      const totalPts = Math.min(buf.count, trailLength);
      if (totalPts < 2) continue;

      const starEnergy = symphonyActive ? perStarBand[bIdx] : audio?.active ? audio.mid : 0;
      const widthBoost = audio?.active
        ? 1 + starEnergy * 0.65 + (bIdx === 0 || !symphonyActive ? audio.beat * 0.28 : 0)
        : 1;
      const alphaBoost = audio?.active ? 1 + starEnergy * 0.16 : 1;

      const oldestOffset = buf.count - totalPts;
      const startRing =
        (buf.head - buf.count + oldestOffset + MAX_TRAIL_CAPACITY * 2) %
        MAX_TRAIL_CAPACITY;
      const [br, bg, bb] = hexToRgb(bodies[bIdx].color);

      // Adaptive stride keeps 3D trail projection silky at 60fps even at 4000 pts
      const maxDrawableSegs = 260;
      const stride = Math.max(1, Math.floor((totalPts - 1) / maxDrawableSegs));
      const segsTotal = totalPts - 1;

      for (let s = 0; s < segsTotal; s += stride) {
        const sNext = Math.min(segsTotal, s + stride);
        const idx0 = (startRing + s) % MAX_TRAIL_CAPACITY;
        const idx1 = (startRing + sNext) % MAX_TRAIL_CAPACITY;

        const seg = this.clipAndProjectSegment(
          buf.xs[idx0],
          buf.ys[idx0],
          0,
          buf.xs[idx1],
          buf.ys[idx1],
          0
        );
        if (!seg) continue;

        const frac = (s + sNext) / (2 * segsTotal);
        const depthScale = Math.max(0.55, Math.min(4.2, 2.2 / Math.max(seg.avgZ, 0.35)));
        const fog = Math.max(0.18, Math.min(1, 1.15 - seg.avgZ / 26));
        const alpha = Math.min(0.96, (0.04 + Math.pow(frac, 1.55) * 0.86) * alphaBoost * fog);
        const lineW = Math.min(11, (0.65 + frac * 1.65) * depthScale * widthBoost);

        let r = br;
        let g = bg;
        let b = bb;
        if (mode === 'velocity') {
          const normSpeed = Math.min(1, buf.speeds[idx1] / vRef);
          [r, g, b] = velocityColorRgb(normSpeed);
        }

        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
        ctx.lineWidth = lineW;
        ctx.beginPath();
        ctx.moveTo(seg.x0, seg.y0);
        ctx.lineTo(seg.x1, seg.y1);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  private drawPov3DDust(
    ctx: CanvasRenderingContext2D,
    targetBody: BodyState,
    audio?: AudioFeatures
  ): void {
    const speed = Math.hypot(targetBody.vx, targetBody.vy);
    const streakScale = Math.min(0.32, 0.03 + speed * 0.045 + (audio?.active ? audio.beat * 0.05 : 0));
    const boxXY = 12;
    const boxZ = 6;
    const halfXY = boxXY * 0.5;
    const halfZ = boxZ * 0.5;

    const wrap = (val: number, center: number, span: number, half: number) => {
      let d = (val - center + half) % span;
      if (d < 0) d += span;
      return center - half + d;
    };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.1;

    for (let i = 0; i < this.dustMotes3D.length; i++) {
      const m = this.dustMotes3D[i];
      const wx = wrap(m.x, this.povPos.x, boxXY, halfXY);
      const wy = wrap(m.y, this.povPos.y, boxXY, halfXY);
      const wz = wrap(m.z, this.povPos.z, boxZ, halfZ);

      const seg = this.clipAndProjectSegment(
        wx,
        wy,
        wz,
        wx - targetBody.vx * streakScale,
        wy - targetBody.vy * streakScale,
        wz
      );
      if (!seg) continue;

      const fade = Math.max(0, 1 - seg.avgZ / 8.5);
      if (fade <= 0.03) continue;

      ctx.strokeStyle = `rgba(226, 232, 240, ${(m.alpha * fade).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(seg.x0, seg.y0);
      ctx.lineTo(seg.x1, seg.y1);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawPov3DBarycenter(ctx: CanvasRenderingContext2D, cm: Vec2): void {
    const proj = this.project3D(cm.x, cm.y, 0);
    if (!proj) return;
    const arm = 7;

    ctx.save();
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.65)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(proj.sx - arm, proj.sy);
    ctx.lineTo(proj.sx + arm, proj.sy);
    ctx.moveTo(proj.sx, proj.sy - arm);
    ctx.lineTo(proj.sx, proj.sy + arm);
    ctx.stroke();

    ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = 'rgba(52, 211, 153, 0.72)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('CM', proj.sx + 6, proj.sy + 5);
    ctx.restore();
  }

  private drawPov3DStars(
    ctx: CanvasRenderingContext2D,
    bodies: readonly BodyState[],
    options: RenderOptions,
    endState: EndState,
    nowMs: number,
    audio?: AudioFeatures,
    symphonyActive = false
  ): void {
    const f = this.getPovFocalLength();
    const bandLabels = ['BASS', 'MID', 'HIGH'];

    // Project and depth-sort stars back-to-front so closer suns naturally eclipse distant ones
    const projected: Array<{
      index: number;
      body: BodyState;
      sx: number;
      sy: number;
      zc: number;
    }> = [];

    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      const p = this.project3D(b.x, b.y, 0);
      if (!p) continue;
      projected.push({ index: i, body: b, sx: p.sx, sy: p.sy, zc: p.zc });
    }

    projected.sort((a, b) => b.zc - a.zc);

    ctx.save();

    for (const item of projected) {
      const { index: i, body: b, sx, sy, zc } = item;
      const [cr, cg, cb] = hexToRgb(b.color);
      const isFollowed = i === options.povTargetIndex;

      // If user zooms right into first-person cockpit (<0.28), fade followed star core so it won't block view
      const cockpitFade =
        isFollowed && this.povChaseDist < 0.3
          ? Math.max(0.08, (this.povChaseDist - 0.06) / 0.24)
          : 1;

      let starBand = 0;
      let starFlux = 0;
      if (audio?.active) {
        if (symphonyActive) {
          starBand = i === 0 ? audio.bass : i === 1 ? audio.mid : audio.treble;
          starFlux =
            i === 0
              ? Math.max(audio.beat, audio.bassFlux)
              : i === 1
                ? audio.midFlux
                : audio.trebleFlux;
        } else {
          starBand = audio.bass;
          starFlux = audio.beat;
        }
      }

      const audioPulse = audio?.active ? 1 + starBand * 0.55 + starFlux * 0.45 : 1;
      const corePulse = audio?.active ? 1 + starBand * 0.18 + starFlux * 0.14 : 1;

      // Perspective apparent angular radius scales inversely with depth zc
      const worldVisRadius =
        Math.max(b.radius * 1.4, 0.085 * Math.cbrt(Math.max(b.mass, 0.08))) *
        options.starSizeScale *
        corePulse;
      const rCore = Math.max(3.5, Math.min(130, (worldVisRadius * f) / zc));

      ctx.globalAlpha = cockpitFade;

      // Massive volumetric atmospheric corona
      const glowRadius = Math.min(
        this.height * 0.75,
        rCore * (3.6 + Math.min(1.6, Math.cbrt(b.mass) * 0.45)) * options.glowIntensity * audioPulse
      );
      const corona = ctx.createRadialGradient(sx, sy, rCore * 0.12, sx, sy, glowRadius);
      corona.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
      corona.addColorStop(0.22, `rgba(${cr}, ${cg}, ${cb}, 0.78)`);
      corona.addColorStop(0.54, `rgba(${cr}, ${cg}, ${cb}, 0.24)`);
      corona.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);

      ctx.fillStyle = corona;
      ctx.beginPath();
      ctx.arc(sx, sy, glowRadius, 0, Math.PI * 2);
      ctx.fill();

      // Cinematic horizontal anamorphic lens flare when another sun sweeps close by!
      if (!isFollowed && rCore > 14) {
        const flareW = Math.min(this.width * 0.55, rCore * 7.5 * options.glowIntensity);
        const flareAlpha = Math.min(0.42, (rCore - 14) / 85);
        const flareGrad = ctx.createLinearGradient(sx - flareW, sy, sx + flareW, sy);
        flareGrad.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, 0)`);
        flareGrad.addColorStop(0.5, `rgba(${Math.min(255, cr + 70)}, ${Math.min(255, cg + 70)}, ${Math.min(255, cb + 70)}, ${flareAlpha.toFixed(3)})`);
        flareGrad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
        ctx.strokeStyle = flareGrad;
        ctx.lineWidth = Math.max(1.5, rCore * 0.16);
        ctx.beginPath();
        ctx.moveTo(sx - flareW, sy);
        ctx.lineTo(sx + flareW, sy);
        ctx.stroke();
      }

      // Diffraction cross-spikes on bright/heavy suns or sharp beat peaks
      if (b.mass >= 4 || rCore > 18 || (audio?.active && starFlux > 0.34)) {
        const spikeLen = Math.min(240, rCore * 2.7 * options.glowIntensity * audioPulse);
        ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, 0.42)`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(sx - spikeLen, sy);
        ctx.lineTo(sx + spikeLen, sy);
        ctx.moveTo(sx, sy - spikeLen);
        ctx.lineTo(sx, sy + spikeLen);
        ctx.stroke();
      }

      // Luminous 3D-shaded spherical sun photosphere
      const coreGrad = ctx.createRadialGradient(
        sx - rCore * 0.25,
        sy - rCore * 0.25,
        rCore * 0.06,
        sx,
        sy,
        rCore
      );
      coreGrad.addColorStop(0, '#ffffff');
      coreGrad.addColorStop(
        0.58,
        `rgb(${Math.min(255, cr + 55)}, ${Math.min(255, cg + 55)}, ${Math.min(255, cb + 55)})`
      );
      coreGrad.addColorStop(1, b.color);

      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(sx, sy, rCore, 0, Math.PI * 2);
      ctx.fill();

      // Subtle tag above each sun (and highlight escaped star if applicable)
      if (cockpitFade > 0.35 && rCore < 110) {
        const isEscaped = endState?.type === 'escape' && endState.escapedIndex === i;
        ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = isEscaped ? '#fb7185' : 'rgba(248, 250, 252, 0.85)';
        const label = isEscaped
          ? `ESCAPED · ${b.symbol}`
          : symphonyActive && audio?.active
            ? `${b.symbol} · ${bandLabels[i]}`
            : isFollowed
              ? `${b.symbol} · POV`
              : b.symbol;
        ctx.fillText(label, sx, sy - rCore - 7);
      }
    }

    ctx.globalAlpha = 1;
    // Keep unused nowMs referenced cleanly for subtle future pulse extensions
    void nowMs;
    ctx.restore();
  }

  private drawPov3DEndEffects(
    ctx: CanvasRenderingContext2D,
    bodies: readonly BodyState[],
    endState: NonNullable<EndState>,
    nowMs: number
  ): void {
    if (endState.type === 'collision') {
      const p = this.project3D(endState.impactPoint.x, endState.impactPoint.y, 0);
      const elapsedSec =
        this.shockwaveStartMs !== null ? (nowMs - this.shockwaveStartMs) * 0.001 : 0;

      // 3D shockwave ring expanding across the orbital plane
      if (elapsedSec < 1.8) {
        const t = elapsedSec / 1.8;
        const rWorld = 0.1 + (1 - Math.pow(1 - t, 3)) * 3.8;
        const alpha = Math.pow(1 - t, 1.5) * 0.9;
        this.drawPov3DRing(
          ctx,
          endState.impactPoint.x,
          endState.impactPoint.y,
          0,
          rWorld,
          `rgba(255, 240, 200, ${alpha.toFixed(3)})`,
          3.2 * (1 - t * 0.6)
        );
      }

      if (p && elapsedSec < 0.7) {
        const flashAlpha = Math.pow(1 - elapsedSec / 0.7, 2);
        const flashR = 24 + elapsedSec * 150;
        const grad = ctx.createRadialGradient(p.sx, p.sy, 0, p.sx, p.sy, flashR);
        grad.addColorStop(0, `rgba(255, 255, 255, ${flashAlpha.toFixed(3)})`);
        grad.addColorStop(0.5, `rgba(251, 191, 36, ${(flashAlpha * 0.6).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(244, 63, 94, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, flashR, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (endState.type === 'escape') {
      const [j, k] = endState.binaryIndices;
      const seg = this.clipAndProjectSegment(
        bodies[j].x,
        bodies[j].y,
        0,
        bodies[k].x,
        bodies[k].y,
        0
      );
      if (seg) {
        ctx.save();
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.6)';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(seg.x0, seg.y0);
        ctx.lineTo(seg.x1, seg.y1);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  private drawPov3DCockpitRim(
    ctx: CanvasRenderingContext2D,
    targetBody: BodyState,
    audio?: AudioFeatures
  ): void {
    const [r, g, b] = hexToRgb(targetBody.color);
    const pulse = audio?.active ? 1 + audio.beat * 0.5 : 1;

    ctx.save();
    // Soft colored starlight aura along the bottom edge so you feel which star you are riding
    const rimGrad = ctx.createLinearGradient(0, this.height, 0, this.height - 135);
    rimGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${Math.min(0.28, 0.14 * pulse).toFixed(3)})`);
    rimGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    ctx.fillStyle = rimGrad;
    ctx.fillRect(0, this.height - 135, this.width, 135);
    ctx.restore();
  }
}
