const { loadGame } = require('./headless');
const G = loadGame('../code/code5', 1); const sim = G.newSim();
const s = sim.ship;
console.log('ship thrust accel/frame:', s.accelerationLimit, ' radius:', s.radius, ' mass:', s.mass);
// gravity accel on ship at surface of each body type, and at 100 units
const types = {};
for (const b of sim.bodies) { const a = sim.G*b.mass/Math.max(100,(b.r+s.radius)**2); const a100 = sim.G*b.mass/1e4;
  if (!types[b.type] || types[b.type].m < b.mass) types[b.type] = { m: b.mass, r: b.r.toFixed(0), surfaceAccel: a.toFixed(3), at100: a100.toFixed(4) }; }
console.table(types);
// total gravity on ship from all bodies at random interior points
let over = 0, N = 2000;
for (let i = 0; i < N; i++) { const p = G.Vec.random3D().mult(Math.random()*500); const acc = new G.Vec();
  for (const b of sim.bodies) { const d = b.pos.copy().sub(p); acc.add(d.copy().setMag(sim.G*b.mass/Math.max(100,d.magSq()))); }
  if (acc.mag() > s.accelerationLimit) over++; }
console.log(`fraction of box (r<500) where planet gravity on ship exceeds max thrust: ${(over/N*100).toFixed(0)}%`);
console.log('attractor pull on ship at 10/50/200 units:', [10,50,200].map(d=>(sim.G*80/Math.max(100,d*d)).toFixed(3)).join(' / '));
