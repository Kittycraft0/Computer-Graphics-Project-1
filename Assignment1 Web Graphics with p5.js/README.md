## 🎨 Title
Gravity Well: Planet Pool in Zero-G

![Four bots competing, seen from outside the box, with orbit trails and AI plans](screenshots/outside-ffa.png)

---

## ✨ Description
My final project extends my first assignment, **Gravity Well: Exoplanet Simulator**: a 3D N-body
gravity simulation in p5.js with 40 procedurally textured planets, stars and moons that attract,
collide, heat up and scar each other with glowing craters. That version was a beautiful simulation, but a
weak game. You could fly a ship and fire gravity wells, but getting a planet into the goal was nearly
impossible. For the final I wanted to turn it into something you can actually **play, compete in and
watch**.

I chose this because orbital mechanics is the thing I keep coming back to. I spent years trying to
get stable close orbits in my own simulators. It also felt like the best way to combine
everything from the semester: procedural textures, lighting and transparency, 3D cameras and
quaternions, physics, and interaction.

### What the final version adds
- **A playable objective.** Fire gravity wells to pull planets into your goal on the wall of the box.
  Wells now coast, slow down and deploy where a **reticle** predicts, so aiming matters. The ship got enough
  thrust (plus a Shift boost) to escape a planet's pull. Rounds have a timer, score popups and a results screen.
- **Competitive modes.** Free-for-all (up to 6 ships, one goal per wall) and **Teams** (up to 6 teams × 6
  ships). Bot skill can be **50cc / 100cc / 150cc** with a **Mario Kart Wii-style spread** (a rival or two,
  a mid pack and stragglers) and optional rubber-banding.
- **Watch or play.** Fly your ship, let an **autopilot** fly it and grab the controls at any time, or just
  spectate. Watch from behind any ship, or from the **outside view** that orbits the whole box.
- **AI that actually plans.** Bots don't fire at random. For each shot they simulate the future with the
  game's own physics, then use the **cross-entropy method** (an optimisation technique) to choose the exact
  3D point for their well, and they re-check the shot before firing. Press **P** to see each bot's
  predicted planet path and planned well.
- **New graphics.** A procedurally generated **nebula and starfield sky**, fading **orbit trails** behind
  every body (T), **team-coloured capture bursts**, softer layered **crater scars**, and glowing team-coloured ships.

| Teams game, chasing my ship on autopilot | Same moment with the AI plans shown (P) |
|---|---|
| ![Chase view](screenshots/chase-teams.png) | ![AI plans](screenshots/chase-plans.png) |

---

## ⚙️ Setup
1. Open **`code/code7/index.html`** in a modern browser (Chrome, Edge or Firefox). No server or install
   is needed. p5.js loads from a CDN, so you need an internet connection the first time.
2. Choose a mode in the menu and press **Start**.

![Start menu](screenshots/menu.png)

### Controls
| Key | Action |
|---|---|
| Arrow keys | Turn the ship (pitch / yaw, quaternion-based, so there is no gimbal lock) |
| W S A D E Q | Thrust forward / back / left / right / up / down |
| Shift | Boost (×3 thrust) |
| Space | Fire a gravity well (it deploys at the reticle) |
| B | Autopilot on/off (any flight key also takes over from the autopilot) |
| V | Chase camera ↔ outside view (drag to orbit, scroll to zoom) |
| [ ] or Tab | Watch another ship · **F** back to your own ship |
| P | Show the bots' plans · **T** orbit trails on/off |
| R | Restart · **Esc** menu |

### Folder layout
- `code/code7/`: **the final project.** Split into `entities.js` (objects), `planner.js` (AI shot
  planning), `ai.js` (keyboard, bots, autopilot), `simulation.js` (physics and rules), `view.js` (cameras,
  sky, HUD), `menu.js` and `sketch.js` (p5 entry point and input).
- `code/code6/`: the first playable single-player version.
- `code/code1`–`code5/`: Assignment 1 iterations. `code5` is exactly what I submitted for Assignment 1
  (also tagged `assignment1-submission` in git).
- `playtest/`: a headless test harness that runs the real game code in Node.js so bots can play
  thousands of rounds. See [`playtest/README.md`](playtest/README.md) for the full analysis.
  Run it with `node run.js ../code/code7 6 3` or `node league.js ../code/code7 8`.
- `sources/`: `prompts.txt` (Assignment 1 prompts, Google Gemini) and `prompt2.txt` (Final Project
  prompts, Claude Code).
- `screenshots/`: captured from the running game.

### Technologies and tools
- **p5.js 1.9 (WEBGL)**: rendering, lighting, textures, `createGraphics` for procedural planet textures,
  the sky and the HUD.
- **Node.js**: headless playtesting (the game scripts run in a `vm` sandbox with a small p5 stand-in).
- **AI tools:** **Google Gemini** (Assignment 1, see `sources/prompts.txt`) and **Claude Code**
  (Anthropic, Claude Opus 5.5) for the final (see `sources/prompt2.txt`). I wrote the prompts and directed
  the design: the gameplay, the modes, the Mario Kart-style skill spread, the outside view and the "use real
  math so the AI scores on purpose" goal. The AI tools wrote most of the code, and I tested it and pushed back
  where it fell short.

---

## 🔍 Reflection

### My process
1. **Measure before changing.** Instead of guessing why the game wasn't fun, we built a headless
   harness where scripted bots (idle, random key-mashing, skilled) play the real code. In the original version
   the *skilled* bot scored **0.5** planets per round, worse than random spam (2.1). The numbers explained it:
   ship thrust was 5–10× weaker than a planet's surface gravity, and wells flew straight through at constant speed, so
   their pull cancelled out. After the fixes the skilled bot sinks **13.1** planets and spamming scores 3.9,
   so skill pays.
2. **Make skill matter in multiplayer.** In early free-for-all tests a skill-20 bot scored about the same as a
   skill-100 bot. Widening reaction time and aim error, and making strong bots avoid tug-of-wars over the same
   planet, fixed the ordering.
3. **Make the AI score on purpose.** I measured how many of the old bots' captures were *intended* (the scoring team had
   fired at that planet in the last 8 s): only **14–23%**. The new planner predicts the physics up to 6 s ahead,
   models how long the ship needs to get into position, and optimises the well position. Intended captures rose to
   **38–58%**, solo captures roughly doubled (14 → 29 per round at top skill), and 74–83% of "this will score"
   predictions came true. The first planner took 249 ms per plan. Rewriting it with typed arrays and flat loops got
   it to about 12 ms, fast enough to run inside the game.
4. **Polish the graphics, checked with screenshots.** I captured screenshots from headless Chrome to check each visual change.
   This exposed a bug that had been there since Assignment 1: craters were drawn **a quarter turn away** from where the hit
   landed, because the UV formula didn't match how p5 builds `sphere()`. I'd suspected it back then but couldn't
   prove it. A numeric test now confirms impact → texture → rendered sphere lands exactly on the hit (dot product 1.0000).
   I also found that dead particles were never removed: `isDead` didn't exist, so up to 150 invisible particles were
   drawn every frame.

### Challenges
- **Playability vs. physics.** I didn't want damping or fake forces, so every fix had to keep the ship and
  planets under real gravity: drag only acts on wells in flight, and the goal's pull is weak and short-range
  (sweeping its strength with the bots showed that a stronger pull let an *idle* player win).
- **Performance.** 40 bodies with mutual gravity, live crater textures, transparency sorting and several AI planners
  all compete for one frame. Crater redraws are throttled, only one bot plans per frame, the sky is a static
  `p5.Image` (p5 re-uploads `p5.Graphics` textures to the GPU every frame), and the planner avoids allocating
  objects in its inner loop.
- **Transparency in WebGL.** Atmospheres must be drawn far-to-near with depth writes off, and glowing effects
  use additive blending, or they flicker and cut into each other.
- **My laptop.** My Framework 16 kept overheating and crashing during long test runs, so the tests were kept
  short and light.

### How I could improve or extend it
- **Sound:** engine hum, a deep "thoom" when a well deploys, impact crunches, a chime on capture.
- **A real ship model** made in Blender instead of a cone and a box, plus a GLSL shader for atmospheres
  (a rim-lit glow instead of stacked transparent spheres).
- **Planets merging** on slow collisions instead of always bouncing, and a slider for the gravitational constant.
- **A smarter planner:** predict planet–planet collisions and other bots' future shots, and let teammates
  coordinate two wells on one planet.
- **Learning agents:** I originally wanted to test playability with **DreamerV3** (a reinforcement-learning agent
  that learns by playing). It needs a CUDA GPU and millions of steps, which this laptop can't do, so I used scripted
  bots instead. A GPU machine could train one and compare it with the planner.
- **Online multiplayer**, since the controller design already treats keyboard, bot and autopilot the same way.

### Critiques and suggestions for the assignment
The open-ended final was great: it let me take one idea much further than a single assignment allows. A
suggestion: encourage **playtesting with real people (or bots)** as part of the rubric for interactive projects.
Measuring my game changed it more than any visual feature did. I'd also like an option to submit a short
screen recording, since a 3D simulation like this is hard to appreciate from still images.
