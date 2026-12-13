// 12/13/2026
// ==========================================
// LEAGUE TEST for the multiplayer version (code7+)
// ==========================================
// Usage: node league.js [codeDir] [seeds]
// 1. Solo: the in-game autopilot at several skill levels (does skill change the score?)
// 2. Free-for-all: four bots with skills 20 / 50 / 80 / 100 in one world (does the
//    better bot win, and are the goals on different walls fair?)
// 3. Teams: 3 teams x 2 ships with the Mario-Kart-style skill spread (does it run, and
//    how spread out are the scores?)

const { loadGame } = require('./headless');
const dir = process.argv[2] || '../code/code7';
const seeds = +(process.argv[3] || 4);
const only = process.argv[4] || '1234'; // which sections to run, e.g. '2'
const FRAMES = 3 * 60 * 60; // 3-minute rounds

// Plays one round and measures INTENT: a capture counts as intended when the scoring
// team fired a well at that exact planet (its target at the moment of firing) within the
// previous 480 frames. It also checks PLAN ACCURACY for planner bots: of the shots whose
// plan predicted "this planet will go into our goal", how many actually did (within the
// predicted time + 2 s)?
function playRound(seed, config, setup) {
  const G = loadGame(dir, seed);
  const sim = G.newGame(Object.assign({ role: 'spectate', roundSeconds: 180 }, config));
  if (setup) setup(sim);
  const shots = []; // { team, target, time, willScore, eta, hit }
  const fire = sim.tryFire.bind(sim);
  sim.tryFire = (ship) => {
    const before = sim.attractors.length;
    fire(ship);
    if (sim.attractors.length > before && ship.controller) {
      const c = ship.controller, plan = c.plan;
      shots.push({ team: ship.team, target: c.target, time: sim.timeLeft,
        willScore: plan ? plan.willScore : undefined, eta: plan ? plan.targetFrame : -1, hit: false });
    }
  };
  let total = 0, intended = 0;
  const t0 = Date.now();
  for (let f = 0; f < FRAMES && !sim.gameOver; f++) {
    const bodiesBefore = sim.bodies.slice(), scores = sim.teams.map(t => t.score);
    G.tick(sim);
    const gone = bodiesBefore.filter(b => !sim.bodies.includes(b));
    if (!gone.length) continue;
    const scorers = sim.teams.filter((t, i) => t.score > scores[i]).map(t => t.id);
    for (const b of gone) {
      // which goal took it: the scoring goal nearest to the planet
      const team = scorers.length === 1 ? scorers[0] :
        scorers.map(id => [id, sim.goals[id].pos.dist(b.pos)]).sort((a, c) => a[1] - c[1])[0][0];
      total++;
      const recent = shots.filter(sh => sh.team === team && sh.target === b && sh.time - sim.timeLeft <= 480);
      if (recent.length) intended++;
      for (const sh of shots) if (sh.target === b && sh.team === team && sh.time - sim.timeLeft <= sh.eta + 120) sh.hit = true;
    }
  }
  const predicted = shots.filter(sh => sh.willScore);
  return { sim, ms: Date.now() - t0, total, intended, shots: shots.length,
    predicted: predicted.length, predictedHit: predicted.filter(sh => sh.hit).length };
}

const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;

console.log(`League test of ${dir}, ${seeds} worlds per row, 3-minute rounds\n`);

if (only.includes('1')) {
console.log('1) Solo autopilot by skill');
for (const skill of [0.2, 0.5, 0.8, 1.0]) {
  const scores = [];
  for (let s = 1; s <= seeds; s++) scores.push(playRound(s, { teams: 1, teamSize: 1, autopilotSkill: skill }).sim.score);
  console.log(`   skill ${String(skill * 100).padStart(3)}: avg ${avg(scores).toFixed(1).padStart(4)}  [${scores.join(',')}]`);
}

}
if (only.includes('2')) {
console.log('\n2) Free-for-all, 4 ships, skills 20/50/80/100 (goal walls rotated each world for fairness)');
const ffaSkills = [0.2, 0.5, 0.8, 1.0];
const bySkill = ffaSkills.map(() => []);
let wins = ffaSkills.map(() => 0);
for (let s = 1; s <= seeds; s++) {
  const rot = (s - 1) % 4; // which team slot gets which skill rotates, so no skill always has the same wall
  const { sim } = playRound(s, { teams: 4, teamSize: 1, rubberBand: false }, (sim) => {
    sim.ships.forEach((ship, i) => { ship.controller.skill = ffaSkills[(i + rot) % 4]; });
  });
  const scores = sim.teams.map(t => t.score);
  sim.ships.forEach((ship, i) => bySkill[(i + rot) % 4].push(scores[ship.team]));
  const best = Math.max(...scores);
  sim.ships.forEach((ship, i) => { if (scores[ship.team] === best) wins[(i + rot) % 4]++; });
}
ffaSkills.forEach((sk, i) => console.log(`   skill ${String(sk * 100).padStart(3)}: avg ${avg(bySkill[i]).toFixed(1).padStart(4)}  [${bySkill[i].join(',')}]  wins/ties ${wins[i]}`));

}
if (only.includes('3')) {
console.log('\n3) Teams 3x2, 100cc, Mario Kart Wii spread, rubber-banding on');
for (let s = 1; s <= seeds; s++) {
  const { sim, ms } = playRound(s, { teams: 3, teamSize: 2, difficulty: '100cc', distribution: 'mkwii', rubberBand: true });
  const rows = sim.teams.map(t => `${t.name} ${t.score} (` +
    sim.ships.filter(x => x.team === t.id).map(x => Math.round(x.controller.skill * 100)).join('/') + ')');
  console.log(`   world ${s}: ${rows.join('   ')}   [${(FRAMES / ms * 1000).toFixed(0)} frames/s]`);
}
}
if (only.includes('4')) {
  console.log('\n4) Intent: share of captures that came from a shot aimed at that exact planet');
  const rows = [['solo, skill 100', { teams: 1, teamSize: 1, autopilotSkill: 1.0 }],
                ['solo, skill 50', { teams: 1, teamSize: 1, autopilotSkill: 0.5 }],
                ['FFA 4 ships, 100cc MKWii spread', { teams: 4, teamSize: 1, rubberBand: false }]];
  for (const [label, cfg] of rows) {
    let total = 0, intended = 0, shots = 0, pred = 0, predHit = 0, scored = 0;
    for (let s = 1; s <= seeds; s++) {
      const r = playRound(s, cfg);
      total += r.total; intended += r.intended; shots += r.shots; pred += r.predicted; predHit += r.predictedHit;
    }
    const acc = pred ? `  plan accuracy ${(100 * predHit / pred).toFixed(0)}% of ${pred} predicted-scoring shots` : '';
    console.log(`   ${label.padEnd(32)} captures ${String(total).padStart(3)}  intended ${(100 * intended / Math.max(1, total)).toFixed(0).padStart(3)}%  shots ${shots}${acc}`);
  }
}
