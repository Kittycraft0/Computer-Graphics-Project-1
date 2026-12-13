// 12/12/2026
// ==========================================
// PLAYTEST RUNNER
// ==========================================
// Usage: node run.js [codeDir] [seeds] [minutes]
//   e.g. node run.js ../code/code6 8 3
// Plays every bot on several random worlds and prints how many planets each
// one sank, how fast, and how often the ship crashed into things.

const { loadGame } = require('./headless');
const { idleBot, randomBot, skilledBot } = require('./bots');

const dir = process.argv[2] || '../code/code6';
const seeds = +(process.argv[3] || 6);
const minutes = +(process.argv[4] || 3);
const FRAMES = minutes * 60 * 60; // the game runs at 60 fps
const TUNE = JSON.parse(process.env.TUNE || '{}');

function play(makeBot, seed) {
  const G = loadGame(dir, seed);
  Object.assign(G.g, TUNE); // override tuning vars, e.g. TUNE='{"HOLE_MASS":8}'
  const sim = G.newSim();
  const bot = makeBot(mulberry(seed * 7 + 3));
  let fired = 0, firstScore = null, crashFrames = 0, speedSum = 0;
  const fire = sim.fireAttractor.bind(sim);
  sim.fireAttractor = () => { fired++; return fire(); };

  for (let f = 0; f < FRAMES; f++) {
    G.keys.clear();
    bot.act(G, sim);
    const before = sim.score;
    G.tick(sim);
    if (sim.score > before && firstScore === null) firstScore = f / 60;
    speedSum += sim.ship.vel.mag();
    for (const b of sim.bodies) {
      if (b.pos.dist(sim.ship.pos) < b.r + sim.ship.radius + 0.5) { crashFrames++; break; }
    }
    if (sim.gameOver) break;
  }
  return { score: sim.score, fired, firstScore, crashFrames, avgSpeed: speedSum / FRAMES };
}

function mulberry(seed) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

console.log(`Playtest of ${dir}: ${seeds} worlds x ${minutes} min each ${JSON.stringify(TUNE)}\n`);
for (const make of [idleBot, randomBot, skilledBot]) {
  const rs = [];
  for (let s = 1; s <= seeds; s++) rs.push(play(make, s));
  const avg = (k) => rs.reduce((a, r) => a + r[k], 0) / rs.length;
  const firsts = rs.filter(r => r.firstScore !== null).map(r => r.firstScore);
  console.log(`${make().name.padEnd(8)} score avg ${avg('score').toFixed(1).padStart(5)}  per-world [${rs.map(r => r.score).join(',')}]` +
    `  wells fired ${avg('fired').toFixed(0).padStart(4)}  first score ${firsts.length ? (firsts.reduce((a, b) => a + b) / firsts.length).toFixed(0) + 's' : 'never'}` +
    ` (${firsts.length}/${rs.length} worlds)  crash-frames ${avg('crashFrames').toFixed(0)}  avg ship speed ${avg('avgSpeed').toFixed(2)}`);
}
