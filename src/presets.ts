/**
 * Exact Mathematical Three-Body Presets & Chaotic Trisolaris Generator
 *
 * All coordinates and velocities are defined in dimensionless gravitational
 * units (G = 1) with zero net linear momentum and barycenter centered at (0, 0).
 */

import {
  COMPACT_RADIUS_BASE,
  G,
  STAR_RADIUS_BASE,
  zeroNetMomentum,
  type BodySnapshot,
} from './physics.ts';

export const STAR_PALETTE = [
  { name: 'Alpha', symbol: 'α', color: '#38bdf8' }, // Electric Cyan-Blue
  { name: 'Beta', symbol: 'β', color: '#fbbf24' },  // Stellar Gold
  { name: 'Gamma', symbol: 'γ', color: '#fb7185' }, // Solar Rose
] as const;

export interface PresetDefinition {
  id: string;
  name: string;
  shortName: string;
  category: 'Periodic' | 'Chaotic' | 'Hierarchical' | 'Unstable';
  description: string;
  recommendedSpeed: number;
  recommendedZoom: number; // world units visible across the shorter viewport half-extent
  recommendedTrailLength: number;
  radiusScale: number;
  createBodies: () => BodySnapshot[];
}

function makeBody(
  index: 0 | 1 | 2,
  mass: number,
  x: number,
  y: number,
  vx: number,
  vy: number
): BodySnapshot {
  const meta = STAR_PALETTE[index];
  return {
    id: index,
    name: meta.name,
    symbol: meta.symbol,
    color: meta.color,
    mass,
    x,
    y,
    vx,
    vy,
  };
}

/**
 * 1. Figure-8 Choreography (Chenciner & Montgomery, 2000; Moore, 1993)
 * Exact equal-mass periodic choreography with period T ≈ 6.32591398.
 */
function createFigureEight(): BodySnapshot[] {
  const vx3 = -0.93240737;
  const vy3 = -0.86473146;
  return [
    makeBody(0, 1.0, 0.97000436, -0.24308753, -vx3 / 2, -vy3 / 2),
    makeBody(1, 1.0, -0.97000436, 0.24308753, -vx3 / 2, -vy3 / 2),
    makeBody(2, 1.0, 0.0, 0.0, vx3, vy3),
  ];
}

/**
 * 2. Pythagorean 3-4-5 Free-Fall (Burrau's Problem, 1913; Szebehely & Peters, 1967)
 * Masses [3, 4, 5] placed at rest at (1, 3), (-2, -1), (1, -1).
 * Barycenter is identically (0, 0). Famous for dramatic close encounters ending
 * in hyperbolic ejection of the lightest star (m = 3) and a recoiling (4, 5) binary.
 */
function createPythagoreanBurrau(): BodySnapshot[] {
  return [
    makeBody(0, 3.0, 1.0, 3.0, 0.0, 0.0),
    makeBody(1, 4.0, -2.0, -1.0, 0.0, 0.0),
    makeBody(2, 5.0, 1.0, -1.0, 0.0, 0.0),
  ];
}

/**
 * 3. Heavy Binary + Light Rogue (Dramatic Unequal-Mass Slingshot)
 * Two massive stars orbit in a tight binary while a light rogue star dives
 * into the binary's gravitational well, triggering violent multi-pass slingshots
 * and ultimate hyperbolic ejection.
 */
function createHeavyBinaryRogue(): BodySnapshot[] {
  const m1 = 14.0;
  const m2 = 10.0;
  const mBin = m1 + m2;
  const sep = 2.4;

  // Binary circular orbital speed about binary CM
  const vOrb = Math.sqrt((G * mBin) / sep);
  const r1 = (m2 / mBin) * sep;
  const r2 = (m1 / mBin) * sep;

  // Slightly eccentric (0.92 * vOrb) for dynamic resonant energy exchange
  const v1 = 0.92 * (m2 / mBin) * vOrb;
  const v2 = 0.92 * (m1 / mBin) * vOrb;

  const bodies: BodySnapshot[] = [
    makeBody(0, m1, -r1, 0.0, 0.0, -v1),
    makeBody(1, m2, r2, 0.0, 0.0, v2),
    // Light rogue star plunging toward the binary core (3 slingshots -> hyperbolic escape)
    makeBody(2, 0.7, 5.4, 3.2, -1.5, -0.7),
  ];

  return zeroNetMomentum(bodies, true);
}

/**
 * 4. Hierarchical Sun–Planet–Moon
 * Massive host star (m = 28), Jovian planet (m = 1.6), and tightly bound moon
 * (m = 0.12) well inside the planet's Hill sphere — crisp hierarchical orbits.
 */
function createSunPlanetMoon(): BodySnapshot[] {
  const mSun = 28.0;
  const mPlanet = 1.6;
  const mMoon = 0.12;

  const rPlanet = 4.6;
  const vPlanet = Math.sqrt((G * (mSun + mPlanet)) / rPlanet);

  // Hill radius r_H = rPlanet * (mPlanet / (3 * mSun))^(1/3) ≈ 1.23 -> choose rMoon = 0.44
  const rMoon = 0.44;
  const vMoonRel = Math.sqrt((G * (mPlanet + mMoon)) / rMoon);

  const bodies: BodySnapshot[] = [
    makeBody(0, mSun, 0.0, 0.0, 0.0, 0.0),
    makeBody(1, mPlanet, rPlanet, 0.0, 0.0, vPlanet),
    makeBody(2, mMoon, rPlanet + rMoon, 0.0, 0.0, vPlanet + vMoonRel),
  ];

  return zeroNetMomentum(bodies, true);
}

/**
 * 5. Lagrange Rotating Triangle (Equal Masses on the Verge of Instability)
 * Exact Lagrange equilateral solution with a tiny 0.05% perturbation so the
 * triad holds razor-sharp symmetry for several revolutions before erupting
 * into full chaotic three-body dynamics (Gascheau instability).
 */
function createLagrangeTriangle(): BodySnapshot[] {
  const m = 2.0;
  const R = 1.65; // circumradius
  const side = Math.sqrt(3) * R;
  const v = Math.sqrt((G * m) / side);

  const bodies: BodySnapshot[] = [];
  for (let i = 0; i < 3; i++) {
    const idx = i as 0 | 1 | 2;
    const angle = Math.PI / 2 + (i * 2 * Math.PI) / 3;
    const x = R * Math.cos(angle);
    const y = R * Math.sin(angle);
    // Counter-clockwise tangential velocity
    let vx = -v * Math.sin(angle);
    let vy = v * Math.cos(angle);

    // Subtle symmetry-breaking seed (~0.4%) right on the unstable manifold
    if (i === 0) {
      vx += 0.004;
    }

    bodies.push(makeBody(idx, m, x, y, vx, vy));
  }

  return zeroNetMomentum(bodies, true);
}

/**
 * Chaotic Trisolaris Generator
 * Synthesizes randomized unequal masses, non-overlapping positions, and
 * virialized bound velocities (T / |U| ∈ [0.22, 0.52]) with strictly zero
 * net momentum and barycenter pinned to (0, 0).
 */
export function generateChaoticTrisolaris(): BodySnapshot[] {
  // Log-uniform random masses between 0.6 and 12.0 for diverse unequal-mass chaos
  const masses = [0, 1, 2].map(() => {
    const raw = Math.exp(Math.log(0.6) + Math.random() * (Math.log(12.0) - Math.log(0.6)));
    return Math.round(raw * 10) / 10;
  });

  // Sample well-separated positions around three angular sectors so they don't spawn touching
  const baseAngle = Math.random() * Math.PI * 2;
  const positions: Array<{ x: number; y: number }> = [];

  for (let i = 0; i < 3; i++) {
    const sector = baseAngle + (i * 2 * Math.PI) / 3 + (Math.random() - 0.5) * 1.1;
    const radius = 1.4 + Math.random() * 2.4;
    positions.push({
      x: radius * Math.cos(sector),
      y: radius * Math.sin(sector),
    });
  }

  // Ensure minimum pairwise initial separation >= 1.2
  for (let attempt = 0; attempt < 20; attempt++) {
    let ok = true;
    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) {
        const d = Math.hypot(
          positions[j].x - positions[i].x,
          positions[j].y - positions[i].y
        );
        if (d < 1.25) {
          ok = false;
          positions[j].x *= 1.25;
          positions[j].y *= 1.25;
        }
      }
    }
    if (ok) break;
  }

  // Compute gravitational potential energy |U|
  let absU = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = i + 1; j < 3; j++) {
      const d = Math.hypot(
        positions[j].x - positions[i].x,
        positions[j].y - positions[i].y
      );
      absU += (G * masses[i] * masses[j]) / Math.max(d, 0.2);
    }
  }

  // Generate random velocity directions with slight swirling bias for rich choreography
  const swirlSign = Math.random() < 0.5 ? 1 : -1;
  const bodies: BodySnapshot[] = [0, 1, 2].map((i) => {
    const idx = i as 0 | 1 | 2;
    const px = positions[i].x;
    const py = positions[i].y;
    const r = Math.hypot(px, py) || 1;
    const tx = (-py / r) * swirlSign;
    const ty = (px / r) * swirlSign;
    const randAngle = Math.random() * Math.PI * 2;
    const vx = 0.6 * tx + 0.8 * Math.cos(randAngle);
    const vy = 0.6 * ty + 0.8 * Math.sin(randAngle);
    return makeBody(idx, masses[i], px, py, vx, vy);
  });

  // Zero momentum & center positions first
  zeroNetMomentum(bodies, true);

  // Rescale velocities to hit a bound virial ratio T / |U| ∈ [0.22, 0.52]
  let currentT = 0;
  for (let i = 0; i < 3; i++) {
    currentT += 0.5 * bodies[i].mass * (bodies[i].vx ** 2 + bodies[i].vy ** 2);
  }
  const targetVirial = 0.22 + Math.random() * 0.30;
  const targetT = targetVirial * absU;
  const scale = currentT > 1e-9 ? Math.sqrt(targetT / currentT) : 0;

  for (let i = 0; i < 3; i++) {
    bodies[i].vx *= scale;
    bodies[i].vy *= scale;
  }

  return zeroNetMomentum(bodies, true);
}

/**
 * Clean neutral sandbox setup for the Clear button:
 * 3 equal-mass unit stars resting in a clean symmetric layout ready to drag & aim.
 */
export function createCleanSandbox(): BodySnapshot[] {
  return [
    makeBody(0, 1.0, -2.0, 0.0, 0.0, 0.35),
    makeBody(1, 1.0, 2.0, 0.0, 0.0, -0.35),
    makeBody(2, 1.0, 0.0, 1.8, 0.0, 0.0),
  ];
}

export const PRESETS: readonly PresetDefinition[] = [
  {
    id: 'figure-8',
    name: 'Figure-8 Choreography',
    shortName: 'Figure-8',
    category: 'Periodic',
    description:
      'Chenciner–Montgomery (2000) exact zero-angular-momentum periodic braid. Equal masses chase along a single ∞ curve indefinitely.',
    recommendedSpeed: 1.0,
    recommendedZoom: 1.9,
    recommendedTrailLength: 1400,
    radiusScale: STAR_RADIUS_BASE,
    createBodies: createFigureEight,
  },
  {
    id: 'pythagorean',
    name: 'Pythagorean 3-4-5 Free-Fall',
    shortName: 'Burrau 3-4-5',
    category: 'Chaotic',
    description:
      'Burrau’s classic problem: masses 3, 4, 5 dropped from rest at a 3-4-5 triangle. Uses compact stellar scale so its famous t=15.83 near-miss resolves cleanly into hyperbolic ejection of Star α.',
    recommendedSpeed: 2.5,
    recommendedZoom: 5.5,
    recommendedTrailLength: 2400,
    radiusScale: COMPACT_RADIUS_BASE,
    createBodies: createPythagoreanBurrau,
  },
  {
    id: 'heavy-binary-rogue',
    name: 'Heavy Binary + Light Rogue',
    shortName: 'Binary + Rogue',
    category: 'Chaotic',
    description:
      'A tight massive binary (14 & 10) intercepts an intruding rogue star (0.7), triggering three dramatic unequal-mass slingshots before violent hyperbolic ejection.',
    recommendedSpeed: 1.2,
    recommendedZoom: 6.8,
    recommendedTrailLength: 2200,
    radiusScale: STAR_RADIUS_BASE,
    createBodies: createHeavyBinaryRogue,
  },
  {
    id: 'sun-planet-moon',
    name: 'Hierarchical Sun–Planet–Moon',
    shortName: 'Sun–Planet–Moon',
    category: 'Hierarchical',
    description:
      'Massive star (28), planet (1.6), and tightly bound moon (0.12) inside the Hill sphere. Pause & drag the moon’s velocity vector to destabilize it.',
    recommendedSpeed: 1.0,
    recommendedZoom: 6.2,
    recommendedTrailLength: 1800,
    radiusScale: STAR_RADIUS_BASE,
    createBodies: createSunPlanetMoon,
  },
  {
    id: 'lagrange-triangle',
    name: 'Lagrange Rotating Triangle',
    shortName: 'Lagrange Triangle',
    category: 'Unstable',
    description:
      'Equal-mass equilateral equilibrium on the razor edge of Gascheau instability—rotates symmetrically before fracturing into chaos and stellar collision.',
    recommendedSpeed: 1.8,
    recommendedZoom: 3.4,
    recommendedTrailLength: 1800,
    radiusScale: STAR_RADIUS_BASE,
    createBodies: createLagrangeTriangle,
  },
];
