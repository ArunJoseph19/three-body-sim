# Three-Body Observatory

A high-precision 2D Three-Body Gravitational Simulation built with **Vite + TypeScript + HTML5 Canvas** (zero UI frameworks).

**Live Demo:** https://arunjoseph19.github.io/three-body-sim/

## Highlights
- **Adaptive RKF45 Astrophysics Engine ($G = 1$):** 5th-order local extrapolation Runge-Kutta-Fehlberg integrator (`rtol = 1e-12`, `atol = 1e-13`) achieving `< 10⁻⁸` relative energy drift across dozens of orbits and violent close slingshots.
- **Authentic 3-Body End-State Detection:** Automatically pauses with a HUD overlay banner and canvas highlights on **Hyperbolic Escape** ($R > 18$, $\mathbf{r}\cdot\mathbf{v} > 0$, positive two-body specific energy vs. remaining pair) or **Stellar Collision** ($d_{ij} \le r_i + r_j$, $r_i \propto m_i^{1/3}$) with shockwave animation.
- **Interactive Sandbox:** Pause to drag stars and velocity vector arrowheads directly on the canvas with live numeric readouts, tune masses (`0.1–50`), pin the barycenter (zero net momentum), and press `R` anytime to snap back to your saved starting state.
- **Exact Mathematical Presets:** Chenciner–Montgomery Figure-8 Choreography, Burrau's Pythagorean 3-4-5 Free-Fall, Heavy Binary + Light Rogue, Hierarchical Sun–Planet–Moon, Lagrange Rotating Triangle, and the Chaotic Trisolaris Generator.

## Local Development
```bash
npm install
npm run dev
```

## License
MIT — free for everyone to use, share, and remix.
