# 🤖 Automated Playtesting

Bots play the real game code (`code/codeN/entities.js` + `simulation.js`) headlessly in Node.js to measure whether the objective — sinking planets into the hole on the back wall — is actually achievable.

## How it works
- `headless.js` loads the game scripts into a Node `vm` with a tiny stand-in for p5.js (vectors, math, `keyIsDown`). Drawing calls are no-ops, so the physics is identical to the browser but runs ~2000 frames/s.
- `bots.js` has three players. They only "press keys" and fire, like a human:
  - **idle** – never touches anything (does the game play itself?)
  - **random** – mashes random keys and fires constantly (can you win by spamming?)
  - **skilled** – picks the planet closest to the goal, flies into position, aims with the arrow keys using a feedback controller, and fires (can a good player win?)
- `run.js` plays each bot on several random worlds for a full 3-minute round.
- `diag.js` compares ship thrust with the gravitational pulls acting on the ship.

```
node run.js ../code/code6 8 3                         # 8 worlds, 3 minutes each
TUNE='{"HOLE_MASS":0}' node run.js ../code/code6 6 3  # try different tuning values
```

## Why not DreamerV3?
DreamerV3 needs a CUDA GPU and millions of environment steps. This laptop (Framework 16, Ryzen 7 7840HS, integrated Radeon 780M, no discrete GPU) would take weeks on the CPU, especially rendering the game in a browser. Scripted bots answer the same question ("can the goals be done, and does skill matter?") in minutes.

## Results (8 worlds × 3 min, planets sunk)

| Bot | code5 (original) | code6 (after changes) |
|---|---|---|
| idle | 0.1 | 0.9 |
| random | 2.1 | 3.9 |
| skilled | **0.5** | **13.1** |

### What was wrong in code5
1. **Ship thrust (0.008/frame) was 5–10× weaker than a planet's surface gravity (0.035–0.075).** Once near a planet the ship was stuck: the skilled bot spent ~2,600 frames (about 45 s) touching planets and could only fire one well.
2. **Wells flew straight through at constant speed** (20 units/frame for 3,600 units in a 1,200-unit box). A passing mass pulls a planet backward on approach and forward after it passes, so these cancel. The only net effect was sideways, so aiming didn't help and **random spam beat skilled play**.
3. A just-fired well pulled the ship at **4.0/frame** (500× thrust), which is why the large recoil hack was needed.
4. Wells were 1.5 units across, too small to see once they were far away.

### What changed in code6 (and why)
- Wells are **inert in flight**, slowed by drag (range = speed·k/(1−k) = 270), and **deploy where they stop** (or at a wall) for 4 s. A **reticle** shows the exact landing point.
- Thrust 0.008 → 0.025, plus **Shift boost ×3** to escape planets. The ship still has no damping and still falls with gravity.
- **Max 2 wells + cooldown**, so spamming loses to aiming (skilled ≈ 3.4× random).
- Goal hole: radius 60 → 70 with a weak short-range pull. Values were picked by sweeping with the bots: a stronger pull let the idle bot score 7.8 just by waiting.
- 3-minute round timer, score popups, a GOAL marker / off-screen arrow, results screen, R to restart.
- Fixed the HUD being hidden behind nearby 3D objects (depth test is now off while drawing the HUD).
- Crater textures redraw every 4th frame instead of every frame. Profiling showed this was the biggest per-frame cost.

The skilled bot has perfect information, so ~13 is roughly a ceiling. Expect a human to score less, especially at first.
