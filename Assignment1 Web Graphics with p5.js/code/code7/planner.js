// 12/13/2026
// ==========================================
// SHOT PLANNER - physics-predictive aiming for bots
// ==========================================
// The bots no longer guess "put a well just past the planet". For every shot they:
//
//  1. SNAPSHOT the part of the world that matters for one target planet: the target, its
//     nearest neighbours (which a well will also drag), the strongest gravity sources acting
//     on it, every existing or still-flying gravity well (with its predicted deploy point and
//     time), and every goal (its short-range pull and its capture zone).
//
//  2. PREDICT the future by integrating that snapshot forward frame by frame with the same
//     semi-implicit Euler step, softening (min distance 10), wall bounces and capture test
//     the real game uses - written with plain numbers instead of p5.Vectors so it is fast.
//     Other planets are treated as moving in straight lines (a "ballistic" approximation),
//     which keeps the cost linear in the number of tracked bodies.
//
//  3. MODEL TIMING. A well placed at W cannot exist yet: the ship must fly to a firing
//     position one well-range away, turn to face W, wait out its cooldown / free well slot,
//     and the well then coasts ~44 frames before it deploys. executionDelay() estimates all
//     of that so the prediction lets the planet keep moving in the meantime.
//
//  4. OPTIMISE W with the cross-entropy method (CEM): evaluate a population of candidate
//     points, keep the best quarter ("elites"), refit a Gaussian (mean + spread) to them,
//     sample again around it, repeat. Seeds include the old heuristic point, the goal mouth,
//     a point along the velocity change the planet needs, and a "fire right now" point on
//     the sphere of spots the ship can currently reach.
//
//  5. SCORE = (captures into my goal, earlier is better) - (captures into enemy goals),
//     minus a little for how far the target ends from my goal. The plan's value is its
//     GAIN over a "do nothing" baseline, so bots spend shots where they change the outcome
//     instead of on planets that would (or would never) go in anyway.
//
// Skill controls the planning budget: how many gravity sources are modelled, how many
// neighbours are tracked, how far ahead it looks, how many planets and samples it tries.

var PLAN_MAX_HORIZON = 360; // frames (6 s) - enough for travel + flight + a well's 4 s life
var PLAN_DT = 2;            // prediction step in frames (accurate enough: planets move ~1-3 units/frame)

var ShotPlanner = {
  // Frames a freshly fired well coasts before drag slows it below 0.3 and it deploys
  flightFrames() {
    return ceil(log(0.3 / WELL_LAUNCH_SPEED) / log(WELL_DRAG));
  },

  // Same maths as clipToBox() in entities.js, on plain numbers
  clipSegment(x0, y0, z0, x1, y1, z1, h) {
    let t = 1;
    let s = [x0, y0, z0], e = [x1, y1, z1];
    for (let i = 0; i < 3; i++) {
      let d = e[i] - s[i];
      if (e[i] > h) t = min(t, (h - s[i]) / d);
      if (e[i] < -h) t = min(t, (-h - s[i]) / d);
    }
    t = constrain(t, 0, 1);
    return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, z: z0 + (z1 - z0) * t, hit: t < 1 };
  },

  // Replays an in-flight well's drag + wall clipping to find where and when it will deploy
  predictFlyingWell(a, half) {
    let x = a.pos.x, y = a.pos.y, z = a.pos.z, vx = a.vel.x, vy = a.vel.y, vz = a.vel.z;
    for (let n = 1; n < 200; n++) {
      vx *= WELL_DRAG; vy *= WELL_DRAG; vz *= WELL_DRAG;
      let c = this.clipSegment(x, y, z, x + vx, y + vy, z + vz, half);
      x = c.x; y = c.y; z = c.z;
      if (c.hit || Math.hypot(vx, vy, vz) < 0.3) return { x, y, z, start: n, end: n + WELL_LIFETIME };
    }
    return { x, y, z, start: 200, end: 200 + WELL_LIFETIME };
  },

  // Everything the prediction needs, copied into plain numbers
  snapshot(sim, ship, target, fid) {
    let half = sim.boxSize / 2;
    let pick = (b, isTarget) => ({ x: b.pos.x, y: b.pos.y, z: b.pos.z, vx: b.vel.x, vy: b.vel.y, vz: b.vel.z, m: b.mass, r: b.r, isTarget });
    let others = sim.bodies.filter(b => b !== target);
    // neighbours: the closest planets, which a well near the target will also move
    others.sort((a, b) => a.pos.dist(target.pos) - b.pos.dist(target.pos));
    let neighbours = others.slice(0, fid.neighbours).filter(b => b.pos.dist(target.pos) < 250);
    let tracked = [pick(target, true), ...neighbours.map(b => pick(b, false))];
    // influencers: strongest pull on the target (mass / distance^2)
    let rest = others.filter(b => !neighbours.includes(b));
    let pullOn = (b) => b.mass / max(100, p5.Vector.sub(b.pos, target.pos).magSq());
    rest.sort((a, b) => pullOn(b) - pullOn(a));
    let influencers = rest.slice(0, fid.influencers).map(b => pick(b, false));
    // wells near the target (deployed ones keep their remaining time; flying ones are predicted)
    let wells = [];
    for (let a of sim.attractors) {
      if (a.pos.dist(target.pos) > 700) continue;
      if (a.deployed) wells.push({ x: a.pos.x, y: a.pos.y, z: a.pos.z, start: 0, end: a.timer });
      else wells.push(this.predictFlyingWell(a, half));
    }
    let goals = sim.goals.map(g => {
      let [u, v] = ['x', 'y', 'z'].filter(k => k !== g.face.axis);
      return { x: g.pos.x, y: g.pos.y, z: g.pos.z, axis: g.face.axis, sign: g.face.sign, u, v, r: g.r, team: g.team };
    });
    let own = sim.goals[ship.team];
    return { G: sim.G, half, horizon: fid.horizon, team: ship.team, tracked, influencers, wells, goals,
      ownGoal: { x: own.pos.x, y: own.pos.y, z: own.pos.z } };
  },

  // Integrates the snapshot forward. `well` = {x, y, z, deploy} or null for the baseline.
  // Written as flat loops over typed arrays (no objects or closures in the inner loop),
  // and stepping PLAN_DT frames at a time: v += a*dt, x += v*dt. Profiling showed the
  // first, object-based version took 3.4 ms per rollout; this one is >20x faster.
  rollout(snap, well, recordPath = false) {
    const G = snap.G, half = snap.half, H = snap.horizon, DT = PLAN_DT;
    const sqrt = Math.sqrt, hypot = Math.hypot; // local copies: global lookups are slow in hot loops
    const inf = snap.influencers, wells = snap.wells, goals = snap.goals, og = snap.ownGoal;
    const nT = snap.tracked.length, nI = inf.length, nW = wells.length;
    // tracked bodies (these move under every force)
    const x = new Float64Array(nT), y = new Float64Array(nT), z = new Float64Array(nT);
    const vx = new Float64Array(nT), vy = new Float64Array(nT), vz = new Float64Array(nT);
    const ax = new Float64Array(nT), ay = new Float64Array(nT), az = new Float64Array(nT);
    const m = new Float64Array(nT), r = new Float64Array(nT), alive = new Uint8Array(nT).fill(1);
    snap.tracked.forEach((b, i) => { x[i] = b.x; y[i] = b.y; z[i] = b.z; vx[i] = b.vx; vy[i] = b.vy; vz[i] = b.vz; m[i] = b.m; r[i] = b.r; });
    // gravity sources for the current step: influencers, active wells, candidate well, then tracked bodies
    const cap = nI + nW + 1 + nT;
    const sx = new Float64Array(cap), sy = new Float64Array(cap), sz = new Float64Array(cap), sgm = new Float64Array(cap);
    const gAxis = goals.map(g => 'xyz'.indexOf(g.axis)), gU = goals.map(g => 'xyz'.indexOf(g.u)), gV = goals.map(g => 'xyz'.indexOf(g.v));
    const gPos = goals.map(g => [g.x, g.y, g.z]);
    const wStart = well ? well.deploy : Infinity, wEnd = well ? well.deploy + WELL_LIFETIME : -1;
    const pull2 = HOLE_PULL_RANGE * HOLE_PULL_RANGE, GW = G * WELL_MASS, GH = G * HOLE_MASS;
    let score = 0, targetFrame = -1, targetTeam = -1, minGoalDist = Infinity;
    let path = recordPath ? [] : null;
    const p = [0, 0, 0];

    for (let t = 0; t < H; t += DT) {
      // --- collect the sources active at time t ---
      let n = 0;
      for (let j = 0; j < nI; j++) {
        const o = inf[j];
        sx[n] = o.x + o.vx * t; sy[n] = o.y + o.vy * t; sz[n] = o.z + o.vz * t; sgm[n++] = G * o.m;
      }
      for (let j = 0; j < nW; j++) {
        const w = wells[j];
        if (t >= w.start && t < w.end) { sx[n] = w.x; sy[n] = w.y; sz[n] = w.z; sgm[n++] = GW; }
      }
      if (t >= wStart && t < wEnd) { sx[n] = well.x; sy[n] = well.y; sz[n] = well.z; sgm[n++] = GW; }
      const base = n; // tracked bodies start here, so body i can skip itself
      for (let i = 0; i < nT; i++) { sx[n] = x[i]; sy[n] = y[i]; sz[n] = z[i]; sgm[n++] = alive[i] ? G * m[i] : 0; }

      // --- accelerations: G*m / max(d^2, 100) along the unit vector to each source ---
      for (let i = 0; i < nT; i++) {
        if (!alive[i]) continue;
        let axi = 0, ayi = 0, azi = 0;
        const xi = x[i], yi = y[i], zi = z[i];
        for (let j = 0; j < n; j++) {
          if (j === base + i || sgm[j] === 0) continue;
          const dx = sx[j] - xi, dy = sy[j] - yi, dz = sz[j] - zi;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < 1e-6) continue;
          const f = sgm[j] / ((d2 > 100 ? d2 : 100) * sqrt(d2));
          axi += dx * f; ayi += dy * f; azi += dz * f;
        }
        for (let g = 0; g < gPos.length; g++) { // goal pull (short range only)
          const dx = gPos[g][0] - xi, dy = gPos[g][1] - yi, dz = gPos[g][2] - zi;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= pull2 || d2 < 1e-6) continue;
          const f = GH / ((d2 > 100 ? d2 : 100) * sqrt(d2));
          axi += dx * f; ayi += dy * f; azi += dz * f;
        }
        ax[i] = axi; ay[i] = ayi; az[i] = azi;
      }

      // --- integrate, capture, bounce (same order as the game) ---
      for (let i = 0; i < nT; i++) {
        if (!alive[i]) continue;
        vx[i] += ax[i] * DT; vy[i] += ay[i] * DT; vz[i] += az[i] * DT;
        x[i] += vx[i] * DT; y[i] += vy[i] * DT; z[i] += vz[i] * DT;
        p[0] = x[i]; p[1] = y[i]; p[2] = z[i];
        for (let g = 0; g < goals.length; g++) {
          const gp = gPos[g];
          if (p[gAxis[g]] * goals[g].sign + r[i] < half - 5) continue;
          const du = p[gU[g]] - gp[gU[g]], dv = p[gV[g]] - gp[gV[g]];
          if (du * du + dv * dv >= goals[g].r * goals[g].r) continue;
          alive[i] = 0;
          if (goals[g].team === snap.team) score += 1 - 0.4 * t / H; // sooner is better
          else score -= 0.7;                                          // handing a point to a rival
          if (i === 0) { targetFrame = t; targetTeam = goals[g].team; }
          break;
        }
        if (!alive[i]) continue;
        const lim = half - r[i];
        if (x[i] > lim) { x[i] = lim; vx[i] = -vx[i]; } else if (x[i] < -lim) { x[i] = -lim; vx[i] = -vx[i]; }
        if (y[i] > lim) { y[i] = lim; vy[i] = -vy[i]; } else if (y[i] < -lim) { y[i] = -lim; vy[i] = -vy[i]; }
        if (z[i] > lim) { z[i] = lim; vz[i] = -vz[i]; } else if (z[i] < -lim) { z[i] = -lim; vz[i] = -vz[i]; }
        if (i === 0) {
          const d = hypot(x[0] - og.x, y[0] - og.y, z[0] - og.z);
          if (d < minGoalDist) minGoalDist = d;
        }
      }
      if (recordPath && alive[0] && t % 6 === 0) path.push([x[0], y[0], z[0]]);
    }
    if (recordPath && targetFrame >= 0) path.push([x[0], y[0], z[0]]);
    // shaping term so the optimiser can tell "nearly" from "nowhere close"
    if (targetFrame < 0) score -= 0.25 * (minGoalDist < 800 ? minGoalDist / 800 : 1);
    return { score, targetFrame, targetTeam, path };
  },

  // Frames until a well aimed at W could actually be deployed by this ship
  executionDelay(sim, ship, W, s) {
    let k = WELL_DRAG / (1 - WELL_DRAG);
    // A well fired now stops at range R from (pos + vel*k), so the ship can already hit
    // any point on that sphere; otherwise it has to fly the difference first.
    let cx = ship.pos.x + ship.vel.x * k, cy = ship.pos.y + ship.vel.y * k, cz = ship.pos.z + ship.vel.z * k;
    let dx = W.x - cx, dy = W.y - cy, dz = W.z - cz;
    let d = Math.hypot(dx, dy, dz) || 1;
    let reach = abs(d - ship.wellRange());
    let travel = reach < 15 ? 0 : reach / (lerp(0.7, 3.0, s) * 0.7) + 25;
    let f = ship.forward();
    let turn = acos(constrain((f.x * dx + f.y * dy + f.z * dz) / d, -1, 1)) / 0.03;
    let wait = ship.cooldown;
    let mine = sim.attractors.filter(a => a.owner === ship);
    if (mine.length >= WELL_MAX_ACTIVE) {
      wait = max(wait, min(...mine.map(a => a.deployed ? a.timer : 44 + WELL_LIFETIME)));
    }
    return round(max(travel, turn, wait) + this.flightFrames());
  },

  // Cross-entropy method over the 3D well position
  optimise(sim, ship, s, snap, seeds, iters, samples) {
    let lim = snap.half - 8;
    let evalW = (p) => {
      let W = { x: constrain(p.x, -lim, lim), y: constrain(p.y, -lim, lim), z: constrain(p.z, -lim, lim) };
      let deploy = this.executionDelay(sim, ship, W, s);
      let r = this.rollout(snap, { x: W.x, y: W.y, z: W.z, deploy });
      return { W, deploy, score: r.score, targetFrame: r.targetFrame, targetTeam: r.targetTeam };
    };
    let pop = seeds.map(evalW).sort((a, b) => b.score - a.score);
    let mean = pop[0].W, sigma = 140;
    for (let it = 0; it < iters; it++) {
      for (let i = 0; i < samples; i++) {
        pop.push(evalW({ x: mean.x + randomGaussian() * sigma, y: mean.y + randomGaussian() * sigma, z: mean.z + randomGaussian() * sigma }));
      }
      pop.sort((a, b) => b.score - a.score);
      let elites = pop.slice(0, max(3, floor(samples / 4)));
      mean = {
        x: elites.reduce((a, e) => a + e.W.x, 0) / elites.length,
        y: elites.reduce((a, e) => a + e.W.y, 0) / elites.length,
        z: elites.reduce((a, e) => a + e.W.z, 0) / elites.length,
      };
      let spread = Math.sqrt(elites.reduce((a, e) =>
        a + (e.W.x - mean.x) ** 2 + (e.W.y - mean.y) ** 2 + (e.W.z - mean.z) ** 2, 0) / (3 * elites.length));
      sigma = max(15, spread);
      pop = elites;
    }
    return pop[0];
  },

  // Starting guesses for the optimiser
  seeds(sim, ship, target, goal, prevW) {
    let toGoal = p5.Vector.sub(goal.pos, target.pos).normalize();
    let ahead = target.pos.copy().add(toGoal.copy().mult(target.r + 80));        // old heuristic
    let mouth = goal.pos.copy().add(goal.inward.copy().mult(30));                // right at my goal
    let dv = toGoal.copy().mult(2).sub(target.vel);                               // velocity change needed
    let along = target.pos.copy().add(dv.setMag(target.r + 80));
    let k = WELL_DRAG / (1 - WELL_DRAG);                                         // "fire now" point
    let c = p5.Vector.add(ship.pos, p5.Vector.mult(ship.vel, k));
    let now = c.copy().add(p5.Vector.sub(ahead, c).setMag(ship.wellRange()));
    let list = [ahead, mouth, along, now];
    if (prevW) list.push(createVector(prevW.x, prevW.y, prevW.z));
    return list.map(v => ({ x: v.x, y: v.y, z: v.z }));
  },

  // Full plan: choose a planet and a well position. Returns null if there are no planets.
  plan(sim, ship, s, prev) {
    if (sim.bodies.length === 0) return null;
    let fid = {
      influencers: round(lerp(1, 8, s)),
      neighbours: s > 0.5 ? 2 : (s > 0.3 ? 1 : 0),
      horizon: round(lerp(200, PLAN_MAX_HORIZON, s)),
    };
    let goal = sim.goals[ship.team];
    // teammates spread out over different planets
    let taken = new Set(sim.ships
      .filter(o => o !== ship && o.team === ship.team && o.controller && o.controller.target)
      .map(o => o.controller.target));
    let enemyTargets = new Set(sim.ships
      .filter(o => o.team !== ship.team && o.controller && o.controller.target)
      .map(o => o.controller.target));
    let options = sim.bodies.filter(b => !taken.has(b));
    if (options.length === 0) options = sim.bodies.slice();
    options.sort((a, b) => (a.pos.dist(goal.pos) + 0.3 * a.pos.dist(ship.pos)) - (b.pos.dist(goal.pos) + 0.3 * b.pos.dist(ship.pos)));
    let count = round(lerp(1, 4, s));
    let candidates = options.slice(0, count);
    // weak bots sometimes fixate on a random planet instead
    if (random() < (1 - s) * 0.3) candidates = [random(options.slice(0, 10))];
    if (prev && prev.target && options.includes(prev.target) && !candidates.includes(prev.target)) candidates.push(prev.target);

    let quickIters = s > 0.6 ? 2 : 1, quickSamples = round(lerp(4, 10, s));
    let best = null;
    for (let target of candidates) {
      let snap = this.snapshot(sim, ship, target, fid);
      let base = this.rollout(snap, null);
      let prevW = prev && prev.target === target ? prev.W : null;
      let res = this.optimise(sim, ship, s, snap, this.seeds(sim, ship, target, goal, prevW), quickIters, quickSamples);
      res.gain = res.score - base.score - (enemyTargets.has(target) ? 0.3 * s : 0);
      res.target = target; res.snap = snap; res.baseScore = base.score;
      if (!best || res.gain > best.gain) best = res;
    }
    // Skilled bots polish the winning plan with a longer optimisation
    if (s > 0.5) {
      let refined = this.optimise(sim, ship, s, best.snap, [best.W, ...this.seeds(sim, ship, best.target, goal, null)], 2, round(lerp(8, 16, s)));
      let gain = refined.score - best.baseScore;
      if (gain > best.gain) Object.assign(best, refined, { gain });
    }
    // Record the predicted path of the target for the "P" visualisation
    best.path = this.rollout(best.snap, { x: best.W.x, y: best.W.y, z: best.W.z, deploy: best.deploy }, true).path;
    best.willScore = best.targetFrame >= 0 && best.targetTeam === ship.team;
    best.fid = fid;
    delete best.snap;
    return best;
  },

  // VERIFY BEFORE FIRING: the bot fires when its reticle is merely close to the planned
  // point. Re-run the prediction with where and when THIS shot's well will really deploy
  // (its true launch velocity replayed through drag + wall clipping) and only approve the
  // shot if it still beats doing nothing. Updates the plan with the verified prediction.
  verifyShot(sim, ship, plan) {
    let { spawnPos, launchVel } = ship.launchState();
    let landing = this.predictFlyingWell({ pos: spawnPos, vel: launchVel }, sim.boxSize / 2);
    let snap = this.snapshot(sim, ship, plan.target, plan.fid);
    let base = this.rollout(snap, null);
    let shot = this.rollout(snap, { x: landing.x, y: landing.y, z: landing.z, deploy: landing.start });
    plan.willScore = shot.targetFrame >= 0 && shot.targetTeam === ship.team;
    plan.targetFrame = shot.targetFrame;
    return shot.score - base.score > 0;
  },
};
