/**
 * Exact Mathematical Three-Body Presets & Chaotic Trisolaris Generator
 *
 * Includes 11 verified Eternal / Screensaver-safe choreographies (Chenciner–
 * Montgomery 2000, Šuvakov–Dmitrašinović 2013, Circumbinary, Trojan L4,
 * Hierarchical & Counter-Spin) plus classic Chaotic & Slingshot lab setups.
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
  { name: 'Beta', symbol: 'β', color: '#fbbf24' }, // Stellar Gold
  { name: 'Gamma', symbol: 'γ', color: '#fb7185' }, // Solar Rose
] as const;

export interface PresetDefinition {
  id: string;
  name: string;
  shortName: string;
  category: 'Periodic' | 'Eternal' | 'Hierarchical' | 'Chaotic' | 'Unstable';
  /** True for long-lived screensaver-safe orbits that loop cleanly without ejecting */
  eternal: boolean;
  description: string;
  recommendedSpeed: number;
  recommendedZoom: number; // world units visible across the shorter viewport half-extent
  recommendedTrailLength: number;
  radiusScale: number;
  /** Exact mathematical period T for periodic choreographies (enables eternal phase-locked loops) */
  exactPeriod?: number;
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

/** Helper for Šuvakov–Dmitrašinović (2013) equal-mass Euler-collinear periodic orbits */
function makeCollinearChoreography(vx: number, vy: number): BodySnapshot[] {
  return [
    makeBody(0, 1.0, -1.0, 0.0, vx, vy),
    makeBody(1, 1.0, 1.0, 0.0, vx, vy),
    makeBody(2, 1.0, 0.0, 0.0, -2 * vx, -2 * vy),
  ];
}

// ============================================================================
// ETERNAL & PERIODIC CHOREOGRAPHIES (Screensaver-Safe)
// ============================================================================

/** 1. Figure-8 Choreography (Chenciner & Montgomery, 2000; Moore, 1993) */
function createFigureEight(): BodySnapshot[] {
  const vx3 = -0.93240737;
  const vy3 = -0.86473146;
  return [
    makeBody(0, 1.0, 0.97000436, -0.24308753, -vx3 / 2, -vy3 / 2),
    makeBody(1, 1.0, -0.97000436, 0.24308753, -vx3 / 2, -vy3 / 2),
    makeBody(2, 1.0, 0.0, 0.0, vx3, vy3),
  ];
}

/** 2. Moth I (Šuvakov & Dmitrašinović, 2013 — Class I.A.4, refined to 1e-11 closure) */
function createMothOne(): BodySnapshot[] {
  return makeCollinearChoreography(0.464445172818368, 0.396060014653075);
}

/** 3. Butterfly I (Šuvakov & Dmitrašinović, 2013 — Class I.A.1, refined to 1e-11 closure) */
function createButterflyOne(): BodySnapshot[] {
  return makeCollinearChoreography(0.306893420544924, 0.125506566998827);
}

/** 4. Dragonfly (Šuvakov & Dmitrašinović, 2013 — Class I.B.3, refined to 1e-10 closure) */
function createDragonfly(): BodySnapshot[] {
  return makeCollinearChoreography(0.080584225539824, 0.588836089777279);
}

/** 5. Bumblebee (Šuvakov & Dmitrašinović, 2013 — Class I.A.3, refined to 1e-10 closure) */
function createBumblebee(): BodySnapshot[] {
  return makeCollinearChoreography(0.184278499139558, 0.587188172195722);
}

/** 6. Yarn Knot (Šuvakov & Dmitrašinović, 2013 — Class II.B.1, refined to 1e-9 closure) */
function createYarnKnot(): BodySnapshot[] {
  return makeCollinearChoreography(0.55906425449082, 0.349191564834086);
}

/** 7. Yin-Yang I (Šuvakov & Dmitrašinović, 2013 — Class II.C.2a, refined to 1e-10 closure) */
function createYinYang(): BodySnapshot[] {
  return makeCollinearChoreography(0.513938537473159, 0.304735919345471);
}

/** 8. Circumbinary "Tatooine" (Twin suns waltzing inside a planet's outer ring) */
function createCircumbinaryTatooine(): BodySnapshot[] {
  const m1 = 10.0;
  const m2 = 9.0;
  const mBin = m1 + m2;
  const sep = 1.4;
  const vBin = Math.sqrt((G * mBin) / sep);
  const r1 = (m2 / mBin) * sep;
  const r2 = (m1 / mBin) * sep;

  const rPlanet = 5.4;
  const mPlanet = 0.4;
  const vPlanet = Math.sqrt((G * (mBin + mPlanet)) / rPlanet);

  const bodies: BodySnapshot[] = [
    makeBody(0, m1, -r1, 0.0, 0.0, -(m2 / mBin) * vBin),
    makeBody(1, m2, r2, 0.0, 0.0, (m1 / mBin) * vBin),
    makeBody(2, mPlanet, rPlanet, 0.0, 0.0, vPlanet),
  ];
  return zeroNetMomentum(bodies, true);
}

/** 9. Trojan L4 Lagrange (Exact Gascheau-stable equilateral triad) */
function createTrojanLagrange(): BodySnapshot[] {
  const m1 = 25.0;
  const m2 = 0.5;
  const m3 = 0.08;
  const side = 4.0;
  const totalM = m1 + m2 + m3;
  const omega = Math.sqrt((G * totalM) / (side * side * side));

  const rawPos = [
    { x: 0, y: 0 },
    { x: side, y: 0 },
    { x: side * 0.5, y: (side * Math.sqrt(3)) / 2 },
  ];
  const masses = [m1, m2, m3];

  const cmx =
    (m1 * rawPos[0].x + m2 * rawPos[1].x + m3 * rawPos[2].x) / totalM;
  const cmy =
    (m1 * rawPos[0].y + m2 * rawPos[1].y + m3 * rawPos[2].y) / totalM;

  return [0, 1, 2].map((i) => {
    const idx = i as 0 | 1 | 2;
    const rx = rawPos[i].x - cmx;
    const ry = rawPos[i].y - cmy;
    return makeBody(idx, masses[i], rx, ry, -omega * ry, omega * rx);
  });
}

/** 10. Hierarchical Sun–Planet–Moon (Stable Hill-sphere epicycles) */
function createSunPlanetMoon(): BodySnapshot[] {
  const mSun = 28.0;
  const mPlanet = 1.6;
  const mMoon = 0.12;

  const rPlanet = 4.6;
  const vPlanet = Math.sqrt((G * (mSun + mPlanet)) / rPlanet);

  const rMoon = 0.44;
  const vMoonRel = Math.sqrt((G * (mPlanet + mMoon)) / rMoon);

  const bodies: BodySnapshot[] = [
    makeBody(0, mSun, 0.0, 0.0, 0.0, 0.0),
    makeBody(1, mPlanet, rPlanet, 0.0, 0.0, vPlanet),
    makeBody(2, mMoon, rPlanet + rMoon, 0.0, 0.0, vPlanet + vMoonRel),
  ];
  return zeroNetMomentum(bodies, true);
}

/** 11. Counter-Spin Dual Planets (Opposite-orbiting twin planetary rings) */
function createCounterSpinDual(): BodySnapshot[] {
  const mSun = 28.0;
  const mInner = 0.5;
  const mOuter = 0.5;
  const rInner = 2.1;
  const rOuter = 4.4;
  const vInner = Math.sqrt((G * (mSun + mInner)) / rInner);
  const vOuter = -Math.sqrt((G * (mSun + mInner + mOuter)) / rOuter);

  const bodies: BodySnapshot[] = [
    makeBody(0, mSun, 0.0, 0.0, 0.0, 0.0),
    makeBody(1, mInner, rInner, 0.0, 0.0, vInner),
    makeBody(2, mOuter, rOuter, 0.0, 0.0, vOuter),
  ];
  return zeroNetMomentum(bodies, true);
}

// ============================================================================
// CHAOTIC & SLINGSHOT LAB PRESETS (Ejections & Collisions)
// ============================================================================

/** 12. Pythagorean 3-4-5 Free-Fall (Burrau's Problem, 1913) */
function createPythagoreanBurrau(): BodySnapshot[] {
  return [
    makeBody(0, 3.0, 1.0, 3.0, 0.0, 0.0),
    makeBody(1, 4.0, -2.0, -1.0, 0.0, 0.0),
    makeBody(2, 5.0, 1.0, -1.0, 0.0, 0.0),
  ];
}

/** 13. Heavy Binary + Light Rogue (Dramatic Unequal-Mass Slingshots) */
function createHeavyBinaryRogue(): BodySnapshot[] {
  const m1 = 14.0;
  const m2 = 10.0;
  const mBin = m1 + m2;
  const sep = 2.4;

  const vOrb = Math.sqrt((G * mBin) / sep);
  const r1 = (m2 / mBin) * sep;
  const r2 = (m1 / mBin) * sep;

  const v1 = 0.92 * (m2 / mBin) * vOrb;
  const v2 = 0.92 * (m1 / mBin) * vOrb;

  const bodies: BodySnapshot[] = [
    makeBody(0, m1, -r1, 0.0, 0.0, -v1),
    makeBody(1, m2, r2, 0.0, 0.0, v2),
    makeBody(2, 0.7, 5.4, 3.2, -1.5, -0.7),
  ];
  return zeroNetMomentum(bodies, true);
}

/** 14. Lagrange Rotating Triangle (Equal Masses on the Verge of Instability) */
function createLagrangeTriangle(): BodySnapshot[] {
  const m = 2.0;
  const R = 1.65;
  const side = Math.sqrt(3) * R;
  const v = Math.sqrt((G * m) / side);

  const bodies: BodySnapshot[] = [];
  for (let i = 0; i < 3; i++) {
    const idx = i as 0 | 1 | 2;
    const angle = Math.PI / 2 + (i * 2 * Math.PI) / 3;
    const x = R * Math.cos(angle);
    const y = R * Math.sin(angle);
    let vx = -v * Math.sin(angle);
    const vy = v * Math.cos(angle);
    if (i === 0) vx += 0.004;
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
  const masses = [0, 1, 2].map(() => {
    const raw = Math.exp(
      Math.log(0.6) + Math.random() * (Math.log(12.0) - Math.log(0.6))
    );
    return Math.round(raw * 10) / 10;
  });

  const baseAngle = Math.random() * Math.PI * 2;
  const positions: Array<{ x: number; y: number }> = [];

  for (let i = 0; i < 3; i++) {
    const sector =
      baseAngle + (i * 2 * Math.PI) / 3 + (Math.random() - 0.5) * 1.1;
    const radius = 1.4 + Math.random() * 2.4;
    positions.push({
      x: radius * Math.cos(sector),
      y: radius * Math.sin(sector),
    });
  }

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

  zeroNetMomentum(bodies, true);

  let currentT = 0;
  for (let i = 0; i < 3; i++) {
    currentT +=
      0.5 * bodies[i].mass * (bodies[i].vx ** 2 + bodies[i].vy ** 2);
  }
  const targetVirial = 0.22 + Math.random() * 0.3;
  const targetT = targetVirial * absU;
  const scale = currentT > 1e-9 ? Math.sqrt(targetT / currentT) : 0;

  for (let i = 0; i < 3; i++) {
    bodies[i].vx *= scale;
    bodies[i].vy *= scale;
  }

  return zeroNetMomentum(bodies, true);
}

/** Clean neutral sandbox setup for the Clear button */
export function createCleanSandbox(): BodySnapshot[] {
  return [
    makeBody(0, 1.0, -2.0, 0.0, 0.0, 0.35),
    makeBody(1, 1.0, 2.0, 0.0, 0.0, -0.35),
    makeBody(2, 1.0, 0.0, 1.8, 0.0, 0.0),
  ];
}

export const PRESETS: readonly PresetDefinition[] = [
  // --- Eternal & Periodic Screensaver Orbits ---
  {
    id: 'figure-8',
    name: 'Figure-8 Choreography',
    shortName: 'Figure-8',
    category: 'Periodic',
    eternal: true,
    description:
      'Chenciner–Montgomery (2000) exact zero-angular-momentum periodic braid. Equal masses chase along a single ∞ curve indefinitely.',
    recommendedSpeed: 1.0,
    recommendedZoom: 1.85,
    recommendedTrailLength: 1600,
    radiusScale: STAR_RADIUS_BASE,
    exactPeriod: 6.32591398,
    createBodies: createFigureEight,
  },
  {
    id: 'moth-1',
    name: 'Moth I Choreography',
    shortName: 'Moth I',
    category: 'Periodic',
    eternal: true,
    description:
      'Šuvakov–Dmitrašinović (2013) Class I.A periodic orbit tracing luminous sweeping moth wings across the barycenter.',
    recommendedSpeed: 1.15,
    recommendedZoom: 1.9,
    recommendedTrailLength: 2200,
    radiusScale: COMPACT_RADIUS_BASE,
    exactPeriod: 14.8943051752523,
    createBodies: createMothOne,
  },
  {
    id: 'butterfly-1',
    name: 'Butterfly I Choreography',
    shortName: 'Butterfly I',
    category: 'Periodic',
    eternal: true,
    description:
      'Classic Šuvakov–Dmitrašinović butterfly knot—three equal stars weave symmetrical looping wings in perpetual motion.',
    recommendedSpeed: 1.0,
    recommendedZoom: 2.1,
    recommendedTrailLength: 2000,
    radiusScale: COMPACT_RADIUS_BASE,
    exactPeriod: 6.2346748395217,
    createBodies: createButterflyOne,
  },
  {
    id: 'dragonfly',
    name: 'Dragonfly Choreography',
    shortName: 'Dragonfly',
    category: 'Periodic',
    eternal: true,
    description:
      'Soaring symmetric periodic weave from Class I.B—fast central crossings flanked by graceful wide arcs.',
    recommendedSpeed: 1.2,
    recommendedZoom: 1.85,
    recommendedTrailLength: 2400,
    radiusScale: COMPACT_RADIUS_BASE,
    exactPeriod: 21.2723373954979,
    createBodies: createDragonfly,
  },
  {
    id: 'bumblebee',
    name: 'Bumblebee Choreography',
    shortName: 'Bumblebee',
    category: 'Periodic',
    eternal: true,
    description:
      'Long-period (T ≈ 63.5) intricate 3-body dance weaving dense symmetrical rosettes across space.',
    recommendedSpeed: 1.4,
    recommendedZoom: 1.9,
    recommendedTrailLength: 2800,
    radiusScale: COMPACT_RADIUS_BASE,
    exactPeriod: 63.5343533441791,
    createBodies: createBumblebee,
  },
  {
    id: 'yarn',
    name: 'Cosmic Yarn Knot',
    shortName: 'Yarn Knot',
    category: 'Periodic',
    eternal: true,
    description:
      'Class II.B periodic choreography spinning an ornate, softly tangled ball of luminous orbital threads.',
    recommendedSpeed: 1.5,
    recommendedZoom: 2.2,
    recommendedTrailLength: 3200,
    radiusScale: COMPACT_RADIUS_BASE,
    exactPeriod: 55.5024233920394,
    createBodies: createYarnKnot,
  },
  {
    id: 'yin-yang',
    name: 'Yin-Yang I Braid',
    shortName: 'Yin-Yang',
    category: 'Periodic',
    eternal: true,
    description:
      'Swirling complementary arcs where pairs briefly trade partners in a rhythmic eternal Yin-Yang symmetry.',
    recommendedSpeed: 1.15,
    recommendedZoom: 2.1,
    recommendedTrailLength: 2400,
    radiusScale: COMPACT_RADIUS_BASE,
    exactPeriod: 17.328834019858,
    createBodies: createYinYang,
  },
  {
    id: 'tatooine',
    name: 'Circumbinary "Tatooine"',
    shortName: 'Twin Suns',
    category: 'Eternal',
    eternal: true,
    description:
      'Two glowing suns waltz in a tight central binary while an outer world traces a calm golden halo around both.',
    recommendedSpeed: 1.0,
    recommendedZoom: 6.4,
    recommendedTrailLength: 2200,
    radiusScale: STAR_RADIUS_BASE,
    createBodies: createCircumbinaryTatooine,
  },
  {
    id: 'trojan-l4',
    name: 'Trojan L₄ Lagrange',
    shortName: 'Trojan L₄',
    category: 'Eternal',
    eternal: true,
    description:
      'Gascheau-stable unequal-mass equilateral equilibrium—just like Jupiter and its Trojan asteroids.',
    recommendedSpeed: 1.2,
    recommendedZoom: 5.2,
    recommendedTrailLength: 1800,
    radiusScale: STAR_RADIUS_BASE,
    createBodies: createTrojanLagrange,
  },
  {
    id: 'sun-planet-moon',
    name: 'Hierarchical Sun–Planet–Moon',
    shortName: 'Sun–Planet–Moon',
    category: 'Hierarchical',
    eternal: true,
    description:
      'Massive star (28), planet (1.6), and tightly bound moon (0.12) inside the Hill sphere weaving delicate epicycles.',
    recommendedSpeed: 1.0,
    recommendedZoom: 6.2,
    recommendedTrailLength: 2000,
    radiusScale: STAR_RADIUS_BASE,
    createBodies: createSunPlanetMoon,
  },
  {
    id: 'counter-spin',
    name: 'Counter-Spin Dual Planets',
    shortName: 'Counter-Spin',
    category: 'Eternal',
    eternal: true,
    description:
      'Two worlds orbiting a heavy central sun in opposite directions—hypnotic phase alignments every pass.',
    recommendedSpeed: 1.1,
    recommendedZoom: 5.6,
    recommendedTrailLength: 2200,
    radiusScale: STAR_RADIUS_BASE,
    createBodies: createCounterSpinDual,
  },

  // --- Chaotic & Slingshot Lab Presets ---
  {
    id: 'pythagorean',
    name: 'Pythagorean 3-4-5 Free-Fall',
    shortName: 'Burrau 3-4-5',
    category: 'Chaotic',
    eternal: false,
    description:
      'Burrau’s classic problem: masses 3, 4, 5 dropped from rest at a 3-4-5 triangle. Violent close slingshots end in hyperbolic ejection of Star α.',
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
    eternal: false,
    description:
      'A tight massive binary (14 & 10) intercepts an intruding rogue star (0.7), triggering three dramatic unequal-mass slingshots before ejection.',
    recommendedSpeed: 1.2,
    recommendedZoom: 6.8,
    recommendedTrailLength: 2200,
    radiusScale: STAR_RADIUS_BASE,
    createBodies: createHeavyBinaryRogue,
  },
  {
    id: 'lagrange-triangle',
    name: 'Lagrange Rotating Triangle',
    shortName: 'Lagrange Unstable',
    category: 'Unstable',
    eternal: false,
    description:
      'Equal-mass equilateral equilibrium on the razor edge of Gascheau instability—rotates symmetrically before fracturing into chaos and collision.',
    recommendedSpeed: 1.8,
    recommendedZoom: 3.4,
    recommendedTrailLength: 1800,
    radiusScale: STAR_RADIUS_BASE,
    createBodies: createLagrangeTriangle,
  },
];

export const ETERNAL_PRESETS: readonly PresetDefinition[] = PRESETS.filter(
  (p) => p.eternal
);
