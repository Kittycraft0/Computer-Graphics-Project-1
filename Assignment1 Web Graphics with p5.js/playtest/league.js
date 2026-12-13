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
const only = process.argv[4] || '123'; // which sections to run, e.g. '2'
const FRAMES = 3 * 60 * 60; // 3-minute rounds

function playRound(seed, config, setup) {
  const G = loadGame(dir, seed);
  const sim = G.newGame(Object.assign({ role: 'spectate', roundSeconds: 180 }, config));
  if (setup) setup(sim);
  const t0 = Date.now();
  for (let f = 0; f < FRAMES && !sim.gameOver; f++) G.tick(sim);
  return { sim, ms: Date.now() - t0 };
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
