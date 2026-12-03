/**
 * High-Precision 2D Three-Body Gravitational Astrophysics Engine
 *
 * Uses dimensionless gravitational units (G = 1) and an Adaptive
 * Runge-Kutta-Fehlberg 4(5) (RKF45) integrator with 5th-order local
 * extrapolation, zero-allocation Float64Array scratch buffers, real-time
 * conserved-quantity telemetry, and authentic 3-body end-state detection
 * (Hyperbolic Escape & Stellar Collision).
 */

export const G = 1.0;

/** Distance from system barycenter beyond which hyperbolic escape is tested */
export const ESCAPE_RADIUS = 18.0;

/**
 * Standard physical star collision radius constant (world units for mass = 1).
 * Scales strictly with mass^(1/3): r_i = radiusScale * cbrt(m_i).
 */
export const STAR_RADIUS_BASE = 0.045;

/**
 * Compact astrophysical star radius constant (for point-like degenerate stars
 * such as Burrau's classical Pythagorean 3-4-5 problem, whose famous t=15.83
 * close pass dips to d ≈ 0.00043 before ejecting the lightest star at t=67.76).
 */
export const COMPACT_RADIUS_BASE = 0.0001;

export interface Vec2 {
  x: number;
  y: number;
}

export interface BodySnapshot {
  id: number;
  name: string;
  symbol: string;
  color: string;
  mass: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface BodyState extends BodySnapshot {
  radius: number;
  speed: number;
}

export interface Telemetry {
  time: number;
  kineticEnergy: number;
  potentialEnergy: number;
  totalEnergy: number;
  initialEnergy: number;
  /** Unsigned relative energy drift: |E - E0| / max(|E0|, 1e-12) */
  energyDrift: number;
  /** Signed relative energy drift: (E - E0) / max(|E0|, 1e-12) */
  signedEnergyDrift: number;
  /** System angular momentum L_z about the barycenter */
  angularMomentum: number;
  barycenter: Vec2;
  barycenterVelocity: Vec2;
  totalMass: number;
  minSeparation: number;
  stepSize: number;
  substepsLastFrame: number;
  totalSteps: number;
}

export interface EscapeEndState {
  type: 'escape';
  time: number;
  escapedIndex: number;
  binaryIndices: [number, number];
  distanceFromBarycenter: number;
  radialVelocity: number;
  relativeSpeed: number;
  /** Specific two-body orbital energy vs remaining pair CM: v_rel^2/2 - G(m_j+m_k)/r_rel */
  specificEnergy: number;
  binaryBound: boolean;
  binarySeparation: number;
  binaryEnergy: number;
}

export interface CollisionEndState {
  type: 'collision';
  time: number;
  pair: [number, number];
  impactPoint: Vec2;
  impactSpeed: number;
  distance: number;
  combinedRadius: number;
}

export type EndState = EscapeEndState | CollisionEndState | null;

export interface AdvanceOptions {
  /** Whether to check collision & hyperbolic escape auto-termination */
  detectEndStates?: boolean;
  /** Maximum adaptive substeps allowed in a single advance call */
  maxSubsteps?: number;
  /** Optional wall-clock budget in ms so extreme slingshots never stall the UI */
  timeBudgetMs?: number;
  /** Optional callback for smooth trail sampling during substeps */
  onSubstep?: (bodies: readonly BodyState[], time: number) => void;
}

export interface AdvanceResult {
  simulatedDt: number;
  substeps: number;
  endState: EndState;
  hitBudget: boolean;
}

/**
 * Per-star 3-band free musical steering parameters (active only in 3-Band Live
 * music mode, where α follows Bass, β follows Melody/Mids, γ follows Highs).
 */
export interface SymphonyDrive {
  bass: number;
  mid: number;
  treble: number;
  bassFlux: number;
  midFlux: number;
  trebleFlux: number;
  midCentroid: number;
  beat: number;
  sensitivity: number;
  swirlPhase: number;
}

/** Physical stellar radius scaling with mass^(1/3) */
export function computeStarRadius(mass: number, radiusScale = STAR_RADIUS_BASE): number {
  return radiusScale * Math.cbrt(Math.max(mass, 0.01));
}

/** Deep-clone a 3-body snapshot tuple */
export function cloneSnapshot(bodies: readonly BodySnapshot[]): BodySnapshot[] {
  return bodies.map((b) => ({ ...b }));
}

/**
 * Shift velocities so net linear momentum is strictly zero (V_cm = 0),
 * and optionally shift positions so the barycenter lies at the origin (0, 0).
 */
export function zeroNetMomentum(
  bodies: BodySnapshot[],
  centerPositions = false
): BodySnapshot[] {
  let totalMass = 0;
  let px = 0;
  let py = 0;
  let mx = 0;
  let my = 0;

  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    totalMass += b.mass;
    px += b.mass * b.vx;
    py += b.mass * b.vy;
    mx += b.mass * b.x;
    my += b.mass * b.y;
  }

  if (totalMass <= 0) return bodies;

  const vcmx = px / totalMass;
  const vcmy = py / totalMass;
  const rcmx = mx / totalMass;
  const rcmy = my / totalMass;

  for (let i = 0; i < bodies.length; i++) {
    bodies[i].vx -= vcmx;
    bodies[i].vy -= vcmy;
    if (centerPositions) {
      bodies[i].x -= rcmx;
      bodies[i].y -= rcmy;
    }
  }

  return bodies;
}

// ============================================================================
// Fehlberg RKF45 Butcher Tableau Constants (Exact Rational Coefficients)
// ============================================================================
const A21 = 1 / 4;

const A31 = 3 / 32;
const A32 = 9 / 32;

const A41 = 1932 / 2197;
const A42 = -7200 / 2197;
const A43 = 7296 / 2197;

const A51 = 439 / 216;
const A52 = -8;
const A53 = 3680 / 513;
const A54 = -845 / 4104;

const A61 = -8 / 27;
const A62 = 2;
const A63 = -3544 / 2565;
const A64 = 1859 / 4104;
const A65 = -11 / 40;

// 5th-order local extrapolation weights (b_hat)
const B5_1 = 16 / 135;
const B5_3 = 6656 / 12825;
const B5_4 = 28561 / 56430;
const B5_5 = -9 / 50;
const B5_6 = 2 / 55;

// Error estimator weights: e_i = b_hat_i - b_i
const E1 = 1 / 360;
const E3 = -128 / 4275;
const E4 = -2197 / 75240;
const E5 = 1 / 50;
const E6 = 2 / 55;

const STATE_LEN = 12; // [x0, y0, x1, y1, x2, y2, vx0, vy0, vx1, vy1, vx2, vy2]

export class PhysicsEngine {
  public bodies: BodyState[] = [];
  public time = 0;
  public endState: EndState = null;

  private masses = new Float64Array(3);
  private radii = new Float64Array(3);

  // Adaptive integrator configuration (ultra-high precision for <1e-9 energy drift)
  private baseGravity = G;
  private effectiveGravityMult = 1.0;
  private grooveConfinement = false;
  private symphonyDrive: SymphonyDrive | null = null;
  private rtol = 1e-12;
  private atol = 1e-13;
  private h = 0.002;
  private readonly hMin = 1e-12;
  private readonly hMax = 0.05;
  private radiusScale = STAR_RADIUS_BASE;

  // Baseline energy & counters
  private initialEnergy = 0;
  private totalSteps = 0;
  private substepsLastFrame = 0;

  // Zero-GC pre-allocated RKF45 scratch buffers
  private y = new Float64Array(STATE_LEN);
  private y0 = new Float64Array(STATE_LEN);
  private periodicLockPeriod: number | null = null;
  private yTmp = new Float64Array(STATE_LEN);
  private yNext = new Float64Array(STATE_LEN);
  private k1 = new Float64Array(STATE_LEN);
  private k2 = new Float64Array(STATE_LEN);
  private k3 = new Float64Array(STATE_LEN);
  private k4 = new Float64Array(STATE_LEN);
  private k5 = new Float64Array(STATE_LEN);
  private k6 = new Float64Array(STATE_LEN);

  // Cached last trail sample position per body for smooth distance-based sampling
  private lastSampleX = new Float64Array(3);
  private lastSampleY = new Float64Array(3);

  constructor(initialBodies: readonly BodySnapshot[], radiusScale = STAR_RADIUS_BASE) {
    this.radiusScale = radiusScale;
    this.loadState(initialBodies);
  }

  public getRadiusScale(): number {
    return this.radiusScale;
  }

  public setRadiusScale(scale: number): void {
    this.radiusScale = Math.max(0.0005, scale);
    for (let i = 0; i < 3; i++) {
      this.radii[i] = computeStarRadius(this.bodies[i].mass, this.radiusScale);
      this.bodies[i].radius = this.radii[i];
    }
  }

  public getGravity(): number {
    return this.baseGravity;
  }

  public setGravity(g: number, resetEnergyBaseline = true): void {
    this.baseGravity = Math.max(0.1, Math.min(5.0, g));
    if (Math.abs(this.baseGravity - G) > 1e-6) {
      this.periodicLockPeriod = null;
    }
    if (resetEnergyBaseline) {
      this.initialEnergy = this.computeEnergies().total;
    }
  }

  /**
   * Optional periodic manifold phase-lock for unmodified exact periodic
   * choreographies. When RKF45 returns to y0 at an exact period crossing
   * (within 1e-4), eliminates 1e-10 rounding residuals so unstable periodic
   * braids loop eternally without Lyapunov blow-up.
   */
  public setPeriodicLock(period: number | null): void {
    this.periodicLockPeriod = period !== null && period > 0 ? period : null;
  }

  /**
   * Temporary musical modulation multiplier for Gravity Groove mode.
   * Set to 1.0 (default) for exact unperturbed Newtonian gravity.
   */
  public setAudioGravityModulation(multiplier: number, confine = false): void {
    this.effectiveGravityMult = Math.max(0.45, Math.min(2.2, multiplier));
    this.grooveConfinement = confine;
  }

  /**
   * Enable or disable 3-Band Free Music Motion (Symphony mode).
   * Pass null to immediately return to pure unsoftened Newtonian gravity.
   */
  public setSymphonyDrive(drive: SymphonyDrive | null): void {
    this.symphonyDrive = drive;
    if (drive !== null) {
      this.periodicLockPeriod = null;
    }
  }

  /**
   * Apply a gentle, strictly zero-net-momentum harmonic beat impulse about the
   * system barycenter (used only in optional Gravity Groove audio mode).
   */
  public applyAudioBeatPulse(strength: number): void {
    if (strength <= 1e-5 || this.endState !== null) return;
    const m = this.masses;
    const y = this.y;
    const totalMass = m[0] + m[1] + m[2];
    if (totalMass <= 0) return;

    const rcmx = (m[0] * y[0] + m[1] * y[2] + m[2] * y[4]) / totalMass;
    const rcmy = (m[0] * y[1] + m[1] * y[3] + m[2] * y[5]) / totalMass;

    // Gentle alternating radial/tangential breathing impulse that preserves V_cm = 0
    let dPx = 0;
    let dPy = 0;
    const dvxArr = [0, 0, 0];
    const dvyArr = [0, 0, 0];

    for (let i = 0; i < 3; i++) {
      const rx = y[2 * i] - rcmx;
      const ry = y[2 * i + 1] - rcmy;
      const r = Math.hypot(rx, ry);
      if (r < 0.08) continue;
      // Slight inward/tangential swirl keeps bodies energetic without ejecting them
      const ux = rx / r;
      const uy = ry / r;
      const tx = -uy;
      const ty = ux;
      const radialSign = r > 3.2 ? -0.55 : 0.35;
      const dvx = (tx * 0.45 + ux * radialSign) * strength;
      const dvy = (ty * 0.45 + uy * radialSign) * strength;
      dvxArr[i] = dvx;
      dvyArr[i] = dvy;
      dPx += m[i] * dvx;
      dPy += m[i] * dvy;
    }

    // Subtract residual momentum so net linear momentum change is identically zero
    const corrX = dPx / totalMass;
    const corrY = dPy / totalMass;
    for (let i = 0; i < 3; i++) {
      y[6 + 2 * i] += dvxArr[i] - corrX;
      y[6 + 2 * i + 1] += dvyArr[i] - corrY;
    }
    this.unpackState();
  }

  /** Replace the full 3-body state, reset t=0, and record baseline E0 */
  public loadState(snapshot: readonly BodySnapshot[]): void {
    if (snapshot.length !== 3) {
      throw new Error(`PhysicsEngine expects exactly 3 bodies, received ${snapshot.length}`);
    }

    this.bodies = snapshot.map((b, i) => {
      const r = computeStarRadius(b.mass, this.radiusScale);
      this.masses[i] = b.mass;
      this.radii[i] = r;
      return {
        ...b,
        radius: r,
        speed: Math.hypot(b.vx, b.vy),
      };
    });

    this.packState();
    this.y0.set(this.y);
    this.time = 0;
    this.endState = null;
    this.h = 0.004;
    this.totalSteps = 0;
    this.substepsLastFrame = 0;
    this.syncSampleAnchors();
    this.initialEnergy = this.computeEnergies().total;
  }

  /** Export a clean snapshot of the current 3 bodies */
  public getSnapshot(): BodySnapshot[] {
    return this.bodies.map((b) => ({
      id: b.id,
      name: b.name,
      symbol: b.symbol,
      color: b.color,
      mass: b.mass,
      x: b.x,
      y: b.y,
      vx: b.vx,
      vy: b.vy,
    }));
  }

  /**
   * Call after interactively mutating positions, velocities, or masses while paused.
   * Re-syncs internal typed arrays and optionally resets the energy drift baseline.
   */
  public syncFromBodies(resetEnergyBaseline = true): void {
    for (let i = 0; i < 3; i++) {
      const b = this.bodies[i];
      this.masses[i] = b.mass;
      const r = computeStarRadius(b.mass, this.radiusScale);
      this.radii[i] = r;
      b.radius = r;
      b.speed = Math.hypot(b.vx, b.vy);
    }
    this.packState();
    this.periodicLockPeriod = null;
    this.syncSampleAnchors();
    this.h = Math.min(this.h, 0.004);
    if (resetEnergyBaseline) {
      this.initialEnergy = this.computeEnergies().total;
    }
  }

  /** Zero net linear momentum on live bodies (and optionally center barycenter at 0,0) */
  public pinBarycenter(centerPositions = false, resetEnergyBaseline = true): void {
    zeroNetMomentum(this.bodies, centerPositions);
    this.syncFromBodies(resetEnergyBaseline);
  }

  /** Clear end-state flag if the user chooses to override and continue watching */
  public clearEndState(): void {
    this.endState = null;
  }

  private packState(): void {
    for (let i = 0; i < 3; i++) {
      const b = this.bodies[i];
      this.y[2 * i] = b.x;
      this.y[2 * i + 1] = b.y;
      this.y[6 + 2 * i] = b.vx;
      this.y[6 + 2 * i + 1] = b.vy;
    }
  }

  private unpackState(): void {
    for (let i = 0; i < 3; i++) {
      const b = this.bodies[i];
      b.x = this.y[2 * i];
      b.y = this.y[2 * i + 1];
      b.vx = this.y[6 + 2 * i];
      b.vy = this.y[6 + 2 * i + 1];
      b.speed = Math.hypot(b.vx, b.vy);
    }
  }

  private syncSampleAnchors(): void {
    for (let i = 0; i < 3; i++) {
      this.lastSampleX[i] = this.y[2 * i];
      this.lastSampleY[i] = this.y[2 * i + 1];
    }
  }

  /**
   * Evaluate dy/dt = f(y) for unsoftened 2D Newtonian 3-body gravitation (G = 1).
   * Exploits pairwise symmetry (Newton's 3rd Law) for speed and exact momentum conservation.
   */
  private computeDerivative(state: Float64Array, out: Float64Array): void {
    // dr/dt = v
    out[0] = state[6];
    out[1] = state[7];
    out[2] = state[8];
    out[3] = state[9];
    out[4] = state[10];
    out[5] = state[11];

    // Zero accelerations
    let ax0 = 0;
    let ay0 = 0;
    let ax1 = 0;
    let ay1 = 0;
    let ax2 = 0;
    let ay2 = 0;

    const m0 = this.masses[0];
    const m1 = this.masses[1];
    const m2 = this.masses[2];

    const x0 = state[0];
    const y0 = state[1];
    const x1 = state[2];
    const y1 = state[3];
    const x2 = state[4];
    const y2 = state[5];

    const sym = this.symphonyDrive;
    const gEff =
      sym !== null
        ? this.baseGravity * (0.95 + 1.15 * sym.bass + 0.45 * sym.beat)
        : this.baseGravity * this.effectiveGravityMult;
    // Soften close approaches ONLY during 3-Band Free Music mode so slingshots flow continuously
    const softEps2 = sym !== null ? 0.09 : 0;

    // In 3-Band Live mode, each star's live gravitational mass swells with ITS OWN music band
    // so genuine 3-body gravitational slingshots dominate the choreography!
    const sens = sym !== null ? Math.max(0.3, Math.min(2.2, sym.sensitivity)) : 1.0;
    const gm0 =
      sym !== null
        ? m0 * (0.65 + (2.35 * sym.bass + 1.15 * sym.beat) * sens)
        : m0;
    const gm1 =
      sym !== null
        ? m1 * (0.65 + (2.25 * sym.mid + 0.95 * sym.midFlux) * sens)
        : m1;
    const gm2 =
      sym !== null
        ? m2 * (0.65 + (2.05 * sym.treble + 1.1 * sym.trebleFlux) * sens)
        : m2;

    // Pair (0, 1)
    {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const r2 = Math.max(dx * dx + dy * dy + softEps2, 1e-30);
      const invR3 = gEff / (r2 * Math.sqrt(r2));
      const f0 = gm1 * invR3;
      const f1 = gm0 * invR3;
      ax0 += dx * f0;
      ay0 += dy * f0;
      ax1 -= dx * f1;
      ay1 -= dy * f1;
    }

    // Pair (0, 2)
    {
      const dx = x2 - x0;
      const dy = y2 - y0;
      const r2 = Math.max(dx * dx + dy * dy + softEps2, 1e-30);
      const invR3 = gEff / (r2 * Math.sqrt(r2));
      const f0 = gm2 * invR3;
      const f2 = gm0 * invR3;
      ax0 += dx * f0;
      ay0 += dy * f0;
      ax2 -= dx * f2;
      ay2 -= dy * f2;
    }

    // Pair (1, 2)
    {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const r2 = Math.max(dx * dx + dy * dy + softEps2, 1e-30);
      const invR3 = gEff / (r2 * Math.sqrt(r2));
      const f1 = gm2 * invR3;
      const f2 = gm1 * invR3;
      ax1 += dx * f1;
      ay1 += dy * f1;
      ax2 -= dx * f2;
      ay2 -= dy * f2;
    }

    // Gravity-First 3-Band Music Nudges: gentle tangential/pitch kicks + light cosmic bowl
    // (Mutual 3-body gravity above drives the real curved Keplerian slingshots & captures!)
    if (sym !== null) {
      const mTot = m0 + m1 + m2;
      if (mTot > 0) {
        const cmx = (m0 * x0 + m1 * x1 + m2 * x2) / mTot;
        const cmy = (m0 * y0 + m1 * y1 + m2 * y2) / mTot;
        const vcmx = (m0 * state[6] + m1 * state[8] + m2 * state[10]) / mTot;
        const vcmy = (m0 * state[7] + m1 * state[9] + m2 * state[11]) / mTot;

        const overallEnergy = Math.min(
          1,
          sym.bass * 0.45 + sym.mid * 0.35 + sym.treble * 0.2
        );
        // Light damping balances beat energy injection without killing authentic orbital inertia
        const damp = 0.14 + (1 - overallEnergy) * 0.24;

        const mx = [0, 0, 0];
        const my = [0, 0, 0];
        const xs = [x0, x1, x2];
        const ys = [y0, y1, y2];
        const vxs = [state[6], state[8], state[10]];
        const vys = [state[7], state[9], state[11]];

        for (let i = 0; i < 3; i++) {
          const rx = xs[i] - cmx;
          const ry = ys[i] - cmy;
          const r = Math.hypot(rx, ry);
          const safeR = Math.max(r, 0.12);
          const urx = r > 1e-4 ? rx / safeR : Math.cos((i * 2 * Math.PI) / 3);
          const ury = r > 1e-4 ? ry / safeR : Math.sin((i * 2 * Math.PI) / 3);
          const utx = -ury;
          const uty = urx;

          let aRad = 0;
          let aTan = 0;

          if (i === 0) {
            // Star α (Cyan — BASS): deep gravitational surges + subtle kick-drum breathing
            aRad = 0.55 * sym.bassFlux * sens * (r < 2.2 ? 1 : -0.75);
            aTan = sym.swirlPhase * (0.18 + 0.72 * sym.bass + 0.65 * sym.beat) * sens;
          } else if (i === 1) {
            // Star β (Gold — MELODY/MIDS): pitch centroid smoothly curves orbital spin direction
            const pitchSpin = Math.tanh(
              sym.midCentroid * 2.2 + 0.35 * sym.swirlPhase
            );
            aRad = 0.48 * sym.midFlux * sens * (sym.midCentroid >= 0 ? 1 : -1);
            aTan = pitchSpin * (0.2 + 0.85 * sym.mid + 0.55 * sym.midFlux) * sens;
          } else {
            // Star γ (Rose — HIGHS): agile counter-slingshot dives on hi-hat/snare hits
            aRad = -0.8 * sym.trebleFlux * sens;
            aTan =
              -sym.swirlPhase *
              (0.24 + 0.95 * sym.treble + 0.85 * sym.trebleFlux) *
              sens;
          }

          // Soft outer harmonic containment bowl so wild slingshots curve gracefully back into view
          if (r > 4.2) {
            const excess = r - 4.2;
            aRad -= 0.38 * excess * excess;
          }

          const vrx = vxs[i] - vcmx;
          const vry = vys[i] - vcmy;
          mx[i] = urx * aRad + utx * aTan - damp * vrx;
          my[i] = ury * aRad + uty * aTan - damp * vry;
        }

        // Subtract net linear acceleration so barycenter stays cleanly anchored
        const acmx = (m0 * mx[0] + m1 * mx[1] + m2 * mx[2]) / mTot;
        const acmy = (m0 * my[0] + m1 * my[1] + m2 * my[2]) / mTot;

        ax0 += mx[0] - acmx;
        ay0 += my[0] - acmy;
        ax1 += mx[1] - acmx;
        ay1 += my[1] - acmy;
        ax2 += mx[2] - acmx;
        ay2 += my[2] - acmy;
      }
    } else if (this.grooveConfinement) {
      const mTot = m0 + m1 + m2;
      if (mTot > 0) {
        const cmx = (m0 * x0 + m1 * x1 + m2 * x2) / mTot;
        const cmy = (m0 * y0 + m1 * y1 + m2 * y2) / mTot;
        const softRadius = 7.5;
        const kSpring = 0.08;
        const applyHalo = (x: number, y: number): [number, number] => {
          const rx = x - cmx;
          const ry = y - cmy;
          const r = Math.hypot(rx, ry);
          if (r <= softRadius) return [0, 0];
          const excess = r - softRadius;
          const mag = -(kSpring * excess * excess) / r;
          return [rx * mag, ry * mag];
        };
        const [h0x, h0y] = applyHalo(x0, y0);
        const [h1x, h1y] = applyHalo(x1, y1);
        const [h2x, h2y] = applyHalo(x2, y2);
        ax0 += h0x;
        ay0 += h0y;
        ax1 += h1x;
        ay1 += h1y;
        ax2 += h2x;
        ay2 += h2y;
      }
    }

    out[6] = ax0;
    out[7] = ay0;
    out[8] = ax1;
    out[9] = ay1;
    out[10] = ax2;
    out[11] = ay2;
  }

  /**
   * Perform a single RKF45 trial step of size `h` from `this.y`.
   * Writes 5th-order candidate into `this.yNext` and returns the normalized RMS error.
   */
  private rkf45TrialStep(h: number): number {
    const y = this.y;
    const yt = this.yTmp;
    const k1 = this.k1;
    const k2 = this.k2;
    const k3 = this.k3;
    const k4 = this.k4;
    const k5 = this.k5;
    const k6 = this.k6;

    // Stage 1
    this.computeDerivative(y, k1);

    // Stage 2
    for (let i = 0; i < STATE_LEN; i++) {
      yt[i] = y[i] + h * (A21 * k1[i]);
    }
    this.computeDerivative(yt, k2);

    // Stage 3
    for (let i = 0; i < STATE_LEN; i++) {
      yt[i] = y[i] + h * (A31 * k1[i] + A32 * k2[i]);
    }
    this.computeDerivative(yt, k3);

    // Stage 4
    for (let i = 0; i < STATE_LEN; i++) {
      yt[i] = y[i] + h * (A41 * k1[i] + A42 * k2[i] + A43 * k3[i]);
    }
    this.computeDerivative(yt, k4);

    // Stage 5
    for (let i = 0; i < STATE_LEN; i++) {
      yt[i] = y[i] + h * (A51 * k1[i] + A52 * k2[i] + A53 * k3[i] + A54 * k4[i]);
    }
    this.computeDerivative(yt, k5);

    // Stage 6
    for (let i = 0; i < STATE_LEN; i++) {
      yt[i] =
        y[i] +
        h * (A61 * k1[i] + A62 * k2[i] + A63 * k3[i] + A64 * k4[i] + A65 * k5[i]);
    }
    this.computeDerivative(yt, k6);

    // 5th-order local extrapolation solution + 4th/5th error estimate
    let errSumSq = 0;
    const atol = this.atol;
    const rtol = this.rtol;

    for (let i = 0; i < STATE_LEN; i++) {
      const y5 =
        y[i] +
        h * (B5_1 * k1[i] + B5_3 * k3[i] + B5_4 * k4[i] + B5_5 * k5[i] + B5_6 * k6[i]);
      this.yNext[i] = y5;

      const errComp =
        h * (E1 * k1[i] + E3 * k3[i] + E4 * k4[i] + E5 * k5[i] + E6 * k6[i]);
      const scale = atol + rtol * Math.max(Math.abs(y[i]), Math.abs(y5));
      const ratio = errComp / scale;
      errSumSq += ratio * ratio;
    }

    return Math.sqrt(errSumSq / STATE_LEN);
  }

  /**
   * Advance the simulation by `targetDt` dimensionless time units using
   * adaptive RKF45 stepping, testing end-state conditions on EVERY accepted step.
   */
  public advance(targetDt: number, options: AdvanceOptions = {}): AdvanceResult {
    const detectEndStates = options.detectEndStates ?? true;
    const maxSubsteps = options.maxSubsteps ?? 8000;
    const timeBudgetMs = options.timeBudgetMs ?? 12;
    const onSubstep = options.onSubstep;

    if (targetDt <= 0 || (detectEndStates && this.endState !== null)) {
      this.substepsLastFrame = 0;
      return {
        simulatedDt: 0,
        substeps: 0,
        endState: this.endState,
        hitBudget: false,
      };
    }

    // Check immediate collision before stepping (e.g., user dragged stars overlapping)
    if (detectEndStates) {
      const preCollision = this.checkCollision();
      if (preCollision) {
        this.endState = preCollision;
        this.substepsLastFrame = 0;
        return { simulatedDt: 0, substeps: 0, endState: preCollision, hitBudget: false };
      }
    }

    const startWall =
      typeof performance !== 'undefined' && timeBudgetMs > 0 ? performance.now() : 0;

    let remaining = targetDt;
    let substeps = 0;
    let hitBudget = false;
    const sampleDistSq = 0.015 * 0.015;

    while (remaining > 1e-13 && substeps < maxSubsteps) {
      // Wall-clock guard checked periodically so we stay locked at 60fps
      if (timeBudgetMs > 0 && (substeps & 63) === 63) {
        if (performance.now() - startWall > timeBudgetMs) {
          hitBudget = true;
          break;
        }
      }

      let clampedToEnd = false;
      let hittingPeriodBoundary = false;
      let stepH = this.h;

      const lockT =
        this.periodicLockPeriod !== null &&
        Math.abs(this.effectiveGravityMult - 1.0) < 1e-6 &&
        !this.grooveConfinement
          ? this.periodicLockPeriod
          : null;

      if (lockT !== null) {
        const nextBoundary = (Math.floor(this.time / lockT + 1e-9) + 1) * lockT;
        const distToBoundary = nextBoundary - this.time;
        if (distToBoundary > 1e-12 && stepH >= distToBoundary && distToBoundary <= remaining + 1e-12) {
          stepH = distToBoundary;
          clampedToEnd = true;
          hittingPeriodBoundary = true;
        }
      }

      if (stepH > remaining) {
        stepH = remaining;
        clampedToEnd = true;
        hittingPeriodBoundary = false;
      }
      if (stepH < this.hMin) {
        stepH = Math.min(this.hMin, remaining);
      }

      const err = this.rkf45TrialStep(stepH);

      if (err <= 1.0 || stepH <= this.hMin * 1.0001) {
        // Accept step
        this.y.set(this.yNext);
        this.time += stepH;
        remaining -= stepH;
        substeps++;
        this.totalSteps++;

        // Clean periodic manifold closure check (eliminates ~1e-10 Lyapunov seed)
        if (hittingPeriodBoundary && lockT !== null) {
          let closureErrSq = 0;
          for (let i = 0; i < STATE_LEN; i++) {
            const diff = this.y[i] - this.y0[i];
            closureErrSq += diff * diff;
          }
          if (Math.sqrt(closureErrSq) < 1e-3) {
            this.y.set(this.y0);
          }
        }

        // Update suggested step size (ignore clamp-shrink at end of frame)
        if (!clampedToEnd) {
          const factor =
            err === 0
              ? 2.5
              : Math.min(2.5, Math.max(0.2, 0.9 * Math.pow(err, -0.2)));
          this.h = Math.min(this.hMax, Math.max(this.hMin, stepH * factor));
        }

        // Check authentic 3-body end states on every accepted step
        if (detectEndStates) {
          const end = this.checkEndStates();
          if (end !== null) {
            this.endState = end;
            this.unpackState();
            if (onSubstep) {
              onSubstep(this.bodies, this.time);
              this.syncSampleAnchors();
            }
            this.substepsLastFrame = substeps;
            return {
              simulatedDt: targetDt - remaining,
              substeps,
              endState: end,
              hitBudget: false,
            };
          }
        }

        // High-resolution trail sampling during sharp turns / fast speeds
        if (onSubstep) {
          let movedEnough = false;
          for (let i = 0; i < 3; i++) {
            const dx = this.y[2 * i] - this.lastSampleX[i];
            const dy = this.y[2 * i + 1] - this.lastSampleY[i];
            if (dx * dx + dy * dy >= sampleDistSq) {
              movedEnough = true;
              break;
            }
          }
          if (movedEnough) {
            this.unpackState();
            onSubstep(this.bodies, this.time);
            this.syncSampleAnchors();
          }
        }
      } else {
        // Reject step and shrink h
        const factor = Math.max(0.1, 0.9 * Math.pow(err, -0.25));
        this.h = Math.max(this.hMin, stepH * factor);
      }
    }

    this.unpackState();
    if (onSubstep && substeps > 0) {
      onSubstep(this.bodies, this.time);
      this.syncSampleAnchors();
    }

    this.substepsLastFrame = substeps;
    return {
      simulatedDt: targetDt - remaining,
      substeps,
      endState: this.endState,
      hitBudget,
    };
  }

  /** Check collision first, then hyperbolic escape */
  private checkEndStates(): EndState {
    const collision = this.checkCollision();
    if (collision !== null) return collision;
    return this.checkHyperbolicEscape();
  }

  /**
   * Stellar Collision (Singularity):
   * Trigger when pairwise separation d_ij <= r_i + r_j where r_i = R_0 * m_i^(1/3).
   */
  public checkCollision(): CollisionEndState | null {
    const y = this.y;
    const radii = this.radii;

    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) {
        const dx = y[2 * j] - y[2 * i];
        const dy = y[2 * j + 1] - y[2 * i + 1];
        const dist = Math.hypot(dx, dy);
        const combinedRadius = radii[i] + radii[j];

        if (dist <= combinedRadius) {
          const frac = radii[i] / Math.max(combinedRadius, 1e-12);
          const impactPoint: Vec2 = {
            x: y[2 * i] + dx * frac,
            y: y[2 * i + 1] + dy * frac,
          };
          const dvx = y[6 + 2 * j] - y[6 + 2 * i];
          const dvy = y[6 + 2 * j + 1] - y[6 + 2 * i + 1];
          return {
            type: 'collision',
            time: this.time,
            pair: [i, j],
            impactPoint,
            impactSpeed: Math.hypot(dvx, dvy),
            distance: dist,
            combinedRadius,
          };
        }
      }
    }

    return null;
  }

  /**
   * Hyperbolic Escape (Ejection):
   * Trigger when any body i satisfies ALL three physical criteria:
   *  1. Distance from system barycenter R > 18
   *  2. Moving radially outward from barycenter: (r_i - R_cm) · (v_i - V_cm) > 0
   *  3. Positive two-body specific orbital energy relative to remaining pair's CM:
   *     v_rel^2 / 2 - G(m_j + m_k) / r_rel > 0
   */
  public checkHyperbolicEscape(): EscapeEndState | null {
    const y = this.y;
    const m = this.masses;
    const totalMass = m[0] + m[1] + m[2];
    if (totalMass <= 0) return null;

    const rcmx = (m[0] * y[0] + m[1] * y[2] + m[2] * y[4]) / totalMass;
    const rcmy = (m[0] * y[1] + m[1] * y[3] + m[2] * y[5]) / totalMass;
    const vcmx = (m[0] * y[6] + m[1] * y[8] + m[2] * y[10]) / totalMass;
    const vcmy = (m[0] * y[7] + m[1] * y[9] + m[2] * y[11]) / totalMass;

    for (let i = 0; i < 3; i++) {
      const rxCm = y[2 * i] - rcmx;
      const ryCm = y[2 * i + 1] - rcmy;
      const distFromCm = Math.hypot(rxCm, ryCm);
      if (distFromCm <= ESCAPE_RADIUS) continue;

      const vxCm = y[6 + 2 * i] - vcmx;
      const vyCm = y[6 + 2 * i + 1] - vcmy;
      const rDotV = rxCm * vxCm + ryCm * vyCm;
      if (rDotV <= 0) continue;

      // Remaining pair indices (j, k)
      const j = (i + 1) % 3;
      const k = (i + 2) % 3;
      const mPair = m[j] + m[k];
      if (mPair <= 0) continue;

      const pairCmX = (m[j] * y[2 * j] + m[k] * y[2 * k]) / mPair;
      const pairCmY = (m[j] * y[2 * j + 1] + m[k] * y[2 * k + 1]) / mPair;
      const pairVx = (m[j] * y[6 + 2 * j] + m[k] * y[6 + 2 * k]) / mPair;
      const pairVy = (m[j] * y[6 + 2 * j + 1] + m[k] * y[6 + 2 * k + 1]) / mPair;

      const rRelX = y[2 * i] - pairCmX;
      const rRelY = y[2 * i + 1] - pairCmY;
      const rRel = Math.hypot(rRelX, rRelY);
      if (rRel <= 1e-12) continue;

      const vRelX = y[6 + 2 * i] - pairVx;
      const vRelY = y[6 + 2 * i + 1] - pairVy;
      const vRelSq = vRelX * vRelX + vRelY * vRelY;

      const specificEnergy = 0.5 * vRelSq - (this.baseGravity * mPair) / rRel;
      if (specificEnergy > 0) {
        // Compute surviving binary pair orbital state
        const bdx = y[2 * k] - y[2 * j];
        const bdy = y[2 * k + 1] - y[2 * j + 1];
        const bSep = Math.hypot(bdx, bdy);
        const bdvx = y[6 + 2 * k] - y[6 + 2 * j];
        const bdvy = y[6 + 2 * k + 1] - y[6 + 2 * j + 1];
        const binaryEnergy =
          0.5 * (bdvx * bdvx + bdvy * bdvy) -
          (this.baseGravity * mPair) / Math.max(bSep, 1e-12);

        const binaryIndices: [number, number] = j < k ? [j, k] : [k, j];

        return {
          type: 'escape',
          time: this.time,
          escapedIndex: i,
          binaryIndices,
          distanceFromBarycenter: distFromCm,
          radialVelocity: rDotV / distFromCm,
          relativeSpeed: Math.sqrt(vRelSq),
          specificEnergy,
          binaryBound: binaryEnergy < 0,
          binarySeparation: bSep,
          binaryEnergy,
        };
      }
    }

    return null;
  }

  private computeEnergies(): {
    kinetic: number;
    potential: number;
    total: number;
    minSep: number;
  } {
    const y = this.y;
    const m = this.masses;

    let kinetic = 0;
    for (let i = 0; i < 3; i++) {
      const vx = y[6 + 2 * i];
      const vy = y[6 + 2 * i + 1];
      kinetic += 0.5 * m[i] * (vx * vx + vy * vy);
    }

    let potential = 0;
    let minSep = Infinity;
    const gCurr = this.baseGravity * this.effectiveGravityMult;
    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) {
        const d = Math.hypot(y[2 * j] - y[2 * i], y[2 * j + 1] - y[2 * i + 1]);
        if (d < minSep) minSep = d;
        potential -= (gCurr * m[i] * m[j]) / Math.max(d, 1e-15);
      }
    }

    return {
      kinetic,
      potential,
      total: kinetic + potential,
      minSep,
    };
  }

  /** Compute full real-time astrophysics telemetry snapshot */
  public getTelemetry(): Telemetry {
    const y = this.y;
    const m = this.masses;
    const totalMass = m[0] + m[1] + m[2];

    const rcmx = (m[0] * y[0] + m[1] * y[2] + m[2] * y[4]) / totalMass;
    const rcmy = (m[0] * y[1] + m[1] * y[3] + m[2] * y[5]) / totalMass;
    const vcmx = (m[0] * y[6] + m[1] * y[8] + m[2] * y[10]) / totalMass;
    const vcmy = (m[0] * y[7] + m[1] * y[9] + m[2] * y[11]) / totalMass;

    // System angular momentum L_z about the barycenter
    let angularMomentum = 0;
    for (let i = 0; i < 3; i++) {
      const rx = y[2 * i] - rcmx;
      const ry = y[2 * i + 1] - rcmy;
      const vx = y[6 + 2 * i] - vcmx;
      const vy = y[6 + 2 * i + 1] - vcmy;
      angularMomentum += m[i] * (rx * vy - ry * vx);
    }

    const { kinetic, potential, total, minSep } = this.computeEnergies();
    const denom = Math.max(Math.abs(this.initialEnergy), 1e-12);
    const signedDrift = (total - this.initialEnergy) / denom;

    return {
      time: this.time,
      kineticEnergy: kinetic,
      potentialEnergy: potential,
      totalEnergy: total,
      initialEnergy: this.initialEnergy,
      energyDrift: Math.abs(signedDrift),
      signedEnergyDrift: signedDrift,
      angularMomentum,
      barycenter: { x: rcmx, y: rcmy },
      barycenterVelocity: { x: vcmx, y: vcmy },
      totalMass,
      minSeparation: minSep,
      stepSize: this.h,
      substepsLastFrame: this.substepsLastFrame,
      totalSteps: this.totalSteps,
    };
  }
}
