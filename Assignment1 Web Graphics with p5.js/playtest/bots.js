// 12/12/2026
// ==========================================
// PLAYTEST BOTS
// ==========================================
// Each bot only "presses keys" (the same keyIsDown codes a human uses) and
// calls sim.fireAttractor() like the spacebar does. It reads the game state
// directly, so the skilled bot behaves like a human with perfect awareness.

const KEY = { W: 87, S: 83, A: 65, D: 68, E: 69, Q: 81, UP: 38, DOWN: 40, LEFT: 37, RIGHT: 39 };

// Convert a world-space vector into the ship's local frame (inverse quaternion rotation).
function toLocal(ship, v) {
  const q = ship.orientation;
  const inv = Object.create(Object.getPrototypeOf(q));
  inv.w = q.w; inv.x = -q.x; inv.y = -q.y; inv.z = -q.z;
  return inv.rotateVector(v);
}

// Turn the ship so its nose (local -Z) points at `target`. Returns aim error in radians.
function steerToward(G, ship, target) {
  const d = toLocal(ship, target.copy().sub(ship.pos)).normalize();
  const yawErr = Math.atan2(-d.x, -d.z);   // + means turn left
  const pitchErr = Math.atan2(d.y, -d.z);  // + means pitch "down" key
  const want = (e) => Math.max(-0.035, Math.min(0.035, e * 0.12));
  const wy = want(yawErr), wp = want(pitchErr);
  if (ship.angularVel.y < wy - 0.002) G.keys.add(KEY.LEFT);
  else if (ship.angularVel.y > wy + 0.002) G.keys.add(KEY.RIGHT);
  if (ship.angularVel.x < wp - 0.002) G.keys.add(KEY.DOWN);
  else if (ship.angularVel.x > wp + 0.002) G.keys.add(KEY.UP);
  return Math.acos(Math.max(-1, Math.min(1, -d.z)));
}

// Thrust so the ship's velocity approaches a desired velocity toward `goal`.
function moveToward(G, ship, goal, maxSpeed = 2.5) {
  const off = goal.copy().sub(ship.pos);
  const dist = off.mag();
  const desired = off.copy().setMag(Math.min(maxSpeed, dist * 0.03));
  const dv = toLocal(ship, desired.sub(ship.vel));
  const th = 0.05;
  if (dv.z < -th) G.keys.add(KEY.W); else if (dv.z > th) G.keys.add(KEY.S);
  if (dv.x < -th) G.keys.add(KEY.A); else if (dv.x > th) G.keys.add(KEY.D);
  if (dv.y < -th) G.keys.add(KEY.E); else if (dv.y > th) G.keys.add(KEY.Q);
  return dist;
}

// ---------- Bots ----------
const idleBot = () => ({ name: 'idle', act() {} });

function randomBot(rng) {
  let held = [], timer = 0;
  const codes = Object.values(KEY);
  return {
    name: 'random',
    act(G, sim) {
      if (--timer <= 0) {
        held = codes.filter(() => rng() < 0.2);
        timer = 10 + Math.floor(rng() * 50);
      }
      held.forEach(k => G.keys.add(k));
      if (rng() < 0.02) sim.fireAttractor();
    },
  };
}

// Skilled bot: pick the planet that is easiest to score, compute a point on the
// planet->hole line just past the planet, get into position, aim, and fire.
function skilledBot() {
  let target = null, retarget = 0;
  return {
    name: 'skilled',
    act(G, sim) {
      const hole = sim.hole.pos, ship = sim.ship;
      if (!target || !sim.bodies.includes(target) || --retarget <= 0) {
        // easiest = closest to the hole, slightly favouring planets near the ship
        target = sim.bodies.reduce((best, b) => {
          const cost = b.pos.dist(hole) + 0.3 * b.pos.dist(ship.pos);
          return !best || cost < best.c ? { b, c: cost } : best;
        }, null)?.b;
        retarget = 240;
      }
      if (!target) return;
      const toHole = hole.copy().sub(target.pos).normalize();
      // Where we want the gravity well: just past the planet, toward the hole.
      const wellPoint = target.pos.copy().add(toHole.copy().mult(target.r + 80));

      let aimErr, ready;
      if (typeof ship.predictWellStop === 'function') {
        // New design: wells stop at a predictable point (shown by the reticle).
        const range = ship.wellRange();
        const fromWell = ship.pos.copy().sub(wellPoint);
        if (fromWell.magSq() < 1) fromWell.set(0, 0, 1);
        const standoff = wellPoint.copy().add(fromWell.setMag(range));
        moveToward(G, ship, standoff);
        aimErr = steerToward(G, ship, wellPoint);
        ready = ship.predictWellStop().dist(wellPoint) < 35 && sim.canFire();
      } else {
        // Original design: wells fly forever, so sit behind the planet and shoot through it at the hole.
        const standoff = target.pos.copy().sub(toHole.copy().mult(target.r + 150));
        const dist = moveToward(G, ship, standoff);
        aimErr = steerToward(G, ship, wellPoint);
        ready = dist < 40 && aimErr < 0.06 && (this.cool = (this.cool || 0) - 1) <= 0;
        if (ready) this.cool = 45;
      }
      if (ready) sim.fireAttractor();
    },
  };
}

module.exports = { idleBot, randomBot, skilledBot, KEY };
