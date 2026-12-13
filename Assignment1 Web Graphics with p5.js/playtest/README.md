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

---

## Multiplayer version (code7)

code7 adds free-for-all and team modes: up to 6 teams, one goal per wall, up to 6 ships per team. Bots use the same strategy as the skilled playtest bot (ported into `code/code7/ai.js`), with a **skill** level from 0 to 1. Run `node league.js ../code/code7 8` to reproduce.

### Making skill matter
The first version of the bot AI had skill ranges that were too narrow. In a 4-ship free-for-all, a skill-20 bot scored about the same as a skill-100 bot (5.0 vs 5.8). Two changes fixed the ordering:
1. **Wider skill effects.** Low skill now means slow reactions (steering updated every 10 frames instead of every frame), up to 160 units of aim error, sloppy firing, long pauses, and frequent 1–4 s lapses.
2. **Avoiding tug-of-war.** A diagnostic showed a lone skill-100 bot sinks 10–19 planets, but only 3–10 when three other bots' wells keep pulling its planets away. Skilled bots now avoid planets an opponent is chasing or that sit near an opponent's well.

| Test (3-minute rounds) | skill 20 | skill 50 | skill 80 | skill 100 |
|---|---|---|---|---|
| Solo autopilot (6 worlds) | 4.7 | 7.8 | 9.8 | 15.7 |
| 4-ship free-for-all, same world (8 worlds) | 3.4 | 5.1 | 5.4 | 5.5 |

Solo scores scale cleanly with skill. In free-for-all the stragglers clearly lose, but the top three bunch up, because mutual interference caps everyone's score. That's close to how a Mario Kart field feels: a tight front pack and stragglers behind.

### Skill spreads
- **Mario Kart Wii style:** one "rival" at base + 0.2 (two rivals with 5+ bots), a pack spreading from base + 0.05 down to base − 0.25, and small random noise. Shuffled across teams.
- **Difficulty base:** 50cc = 0.30, 100cc = 0.55, 150cc = 0.78.
- **Rubber-banding (optional):** a trailing team's bots get up to +0.25 skill, and a clear leader eases off.

These are a feel-based imitation of MKWii CPUs, not data taken from the game.

---

## Physics-predictive AI (code7, `planner.js`)

Section 4 of `league.js` measured how often the old bots' captures were **intended**: the scoring team had fired a well at that exact planet within the previous 8 s. Only **14–23%** were. Most of the old bots' points were side effects and luck. The bots now plan every shot:

1. **Snapshot:** the target planet, its nearest neighbours, the strongest gravity sources, every existing or in-flight well (deploy point and time predicted), and every goal's pull and capture zone.
2. **Predict:** integrate that snapshot forward up to 6 s with the game's own physics (semi-implicit Euler, softening, wall bounces, capture test). Other planets move in straight lines, an approximation that keeps the cost low.
3. **Model timing:** before the well deploys, the ship has to fly into range, turn, and wait for its cooldown and a free well slot, and the well coasts about 44 frames. The planet keeps moving during all of that.
4. **Optimise:** the cross-entropy method searches over 3D well positions. It is seeded with the old heuristic point, the goal mouth, the needed velocity change, and a "fire right now" point on the sphere of spots the ship can currently reach.
5. **Score:** captures into my goal (sooner is better), minus captures handed to rivals. A plan's value is its gain over a "do nothing" baseline.
6. **Verify before firing:** one more prediction using the exact spot and time where this shot's well will land.

Skill sets the thinking budget (gravity sources modelled 1→8, look-ahead 200→360 frames, planets compared 1→4, optimiser samples). Press **P** in game to see each bot's predicted planet path and planned well point.

| 3-minute rounds | Old AI captures/world | Intended | Planner AI captures/world | Intended | Plan accuracy* |
|---|---|---|---|---|---|
| Solo, skill 100 | 14.0 | 23% | **29.0** | **57%** | 83% |
| Solo, skill 50 | 5.3 | 14% | **16.7** | **38%** | 76% |
| FFA, 4 bots (100cc MKWii spread) | 18.3 | 19% | **27.7** | **58%** | 74% |

\*Of the shots where the planner predicted "this planet will go into our goal", the share that did within the predicted time + 2 s. Before verify-before-fire this was 56% (solo) and 48% (FFA). The remaining misses come from the simplifications: straight-line motion for other planets, no planet–planet collisions in the prediction, and other bots acting afterward.

Performance: the first version took 249 ms per plan. Rewriting the rollout as flat typed-array loops with 2-frame steps, and keeping globals out of the inner loop, brought that to about 12 ms in a browser. At most one bot plans per frame.
