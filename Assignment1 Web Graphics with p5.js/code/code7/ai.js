// 12/12/2026
// ==========================================
// SHIP CONTROLLERS + BOT AI
// ==========================================
// Every ship has a controller with one method, getInput(sim, ship), that returns
// the same kind of input a keyboard produces (see Ship.applyInput):
//   HumanController  - reads the keyboard
//   BotController    - computer pilot with a skill level from 0 (hopeless) to 1 (expert)
//   PilotController  - the player's own ship: autopilot that you can take over at any time
// The bot logic is a port of the "skilled" bot from /playtest/bots.js, with skill
// controlling how fast, accurate, and attentive it is.

// Base bot skill for each difficulty, named after Mario Kart engine classes
var BOT_DIFFICULTIES = { '50cc': 0.3, '100cc': 0.55, '150cc': 0.78 };

function emptyInput() {
  return { pitch: 0, yaw: 0, move: { x: 0, y: 0, z: 0 }, boost: false, fire: false };
}

// Fisher-Yates shuffle using p5's random() so seeded runs stay reproducible
function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    let j = floor(random(i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Produces `n` bot skills.
//   'mkwii' - modelled on how Mario Kart Wii CPUs feel in a race: one strong "rival"
//             (two in bigger lobbies) well above the difficulty's base level, a mid pack
//             around it, and a few stragglers trailing behind. Shuffled so the rival
//             can end up on any team.
//   'even'  - everybody near the base level with a little random variation
//   'fixed' - everybody exactly `fixedSkill`
function assignSkills(n, difficulty = '100cc', distribution = 'mkwii', fixedSkill = 0.6) {
  let base = BOT_DIFFICULTIES[difficulty] !== undefined ? BOT_DIFFICULTIES[difficulty] : 0.55;
  let skills = [];
  for (let rank = 0; rank < n; rank++) {
    let s;
    if (distribution === 'fixed') s = fixedSkill;
    else if (distribution === 'even') s = base + randomGaussian(0, 0.06);
    else {
      if (rank === 0) s = base + 0.2;                         // the rival
      else if (rank === 1 && n >= 5) s = base + 0.12;         // second rival in big lobbies
      else {
        let t = n <= 2 ? 0 : (rank - 1) / (n - 2);            // 0 = front of pack, 1 = last
        s = base + 0.05 - 0.3 * t;                            // pack spreads down to stragglers
      }
      s += randomGaussian(0, 0.03);
    }
    skills.push(constrain(s, 0.05, 1));
  }
  return distribution === 'mkwii' ? shuffleInPlace(skills) : skills;
}

// ---------- Keyboard ----------
var FLIGHT_KEYS = [87, 83, 65, 68, 69, 81, 37, 38, 39, 40]; // WSADEQ + arrows

class HumanController {
  getInput(sim, ship) {
    let input = emptyInput();
    if (keyIsDown(UP_ARROW)) input.pitch -= 1;
    if (keyIsDown(DOWN_ARROW)) input.pitch += 1;
    if (keyIsDown(LEFT_ARROW)) input.yaw += 1;
    if (keyIsDown(RIGHT_ARROW)) input.yaw -= 1;
    if (keyIsDown(87)) input.move.z -= 1; // W
    if (keyIsDown(83)) input.move.z += 1; // S
    if (keyIsDown(65)) input.move.x -= 1; // A
    if (keyIsDown(68)) input.move.x += 1; // D
    if (keyIsDown(69)) input.move.y -= 1; // E
    if (keyIsDown(81)) input.move.y += 1; // Q
    input.boost = keyIsDown(16);          // SHIFT
    // Firing is handled by the spacebar event in sketch.js (one shot per press)
    return input;
  }
  static anyFlightKey() {
    return FLIGHT_KEYS.some(k => keyIsDown(k));
  }
}

// ---------- The player's ship: autopilot with manual override ----------
class PilotController {
  constructor(autopilotSkill, startOnAutopilot) {
    this.human = new HumanController();
    this.bot = new BotController(autopilotSkill);
    this.autopilot = startOnAutopilot;
  }
  get skill() { return this.bot.skill; }
  get target() { return this.autopilot ? this.bot.target : null; }

  // INTERACTION: touching any flight key while on autopilot hands control to the player
  takeOver(sim) {
    if (!this.autopilot) return;
    this.autopilot = false;
    sim.popup('Manual control  (B = autopilot)', [255, 255, 255]);
  }
  toggleAutopilot(sim) {
    this.autopilot = !this.autopilot;
    sim.popup(this.autopilot ? 'Autopilot engaged' : 'Manual control  (B = autopilot)', [255, 255, 255]);
  }
  getInput(sim, ship) {
    if (this.autopilot && HumanController.anyFlightKey()) this.takeOver(sim);
    return this.autopilot ? this.bot.getInput(sim, ship) : this.human.getInput(sim, ship);
  }
}

// ---------- Computer pilot ----------
// Strategy (same as the playtest bot): pick a planet that is cheap to score, work out a
// point just past it on the planet->goal line, fly to where a well fired at that point
// would stop exactly there, aim, and fire. The planet then falls through the well and
// keeps going toward the goal.
//
// How skill changes the bot (s = 0 .. 1). The ranges were widened after the league
// test in /playtest showed that narrower ones let luck outweigh skill:
//   - reaction time: steering is only updated every 10 -> 1 frames
//   - top speed while positioning      0.7 -> 3.0
//   - aim error added to the well point 160 -> 5 units
//   - how close the reticle must be before firing  140 -> 30 units
//   - pause after each shot             240 -> 5 frames
//   - chance to pick a worse planet, and to "zone out" for 1-4 s, both shrink with skill
class BotController {
  constructor(skill) {
    this.skill = skill;
    this.target = null;
    this.retarget = 0;
    this.pause = floor(random(30, 90)); // stagger the first shots
    this.lapse = 0;
    this.aimOffset = createVector(0, 0, 0);
    this.held = emptyInput(); // last steering decision, repeated between "reactions"
    this.reactTimer = 0;
  }

  // Rubber-banding (optional, like Mario Kart CPUs): trailing teams play a bit better,
  // a team that is clearly in front eases off.
  effectiveSkill(sim, ship) {
    if (!sim.config.rubberBand || sim.teams.length < 2) return this.skill;
    let mine = sim.teams[ship.team].score;
    let others = sim.teams.filter(t => t.id !== ship.team).map(t => t.score);
    let bestOther = max(...others);
    let adj = 0;
    if (mine < bestOther) adj = min(0.25, (bestOther - mine) * 0.05);
    else if (mine - bestOther >= 2) adj = -min(0.2, (mine - bestOther - 1) * 0.04);
    return constrain(this.skill + adj, 0.05, 1);
  }

  chooseTarget(sim, ship, s) {
    let goal = sim.goals[ship.team];
    // Teammates spread out: skip planets a teammate is already working on
    let taken = new Set(sim.ships
      .filter(o => o !== ship && o.team === ship.team && o.controller && o.controller.target)
      .map(o => o.controller.target));
    let options = sim.bodies.filter(b => !taken.has(b));
    if (options.length === 0) options = sim.bodies.slice();
    if (options.length === 0) { this.target = null; return; }
    // Contested planets: an opponent is going after it, or an opponent's well is nearby.
    // Skilled bots avoid these tug-of-wars; weak bots barely notice them.
    let enemyTargets = new Set(sim.ships
      .filter(o => o.team !== ship.team && o.controller && o.controller.target)
      .map(o => o.controller.target));
    let enemyWells = sim.attractors.filter(a => a.owner && a.owner.team !== ship.team);
    let cost = (b) => {
      let c = b.pos.dist(goal.pos) + 0.3 * b.pos.dist(ship.pos);
      if (enemyTargets.has(b)) c += 350 * s;
      if (enemyWells.some(a => a.pos.dist(b.pos) < 250)) c += 250 * s;
      return c;
    };
    let costs = new Map(options.map(b => [b, cost(b)]));
    options.sort((a, b) => costs.get(a) - costs.get(b));
    // Skewed pick: experts nearly always take the best option, beginners often don't
    let idx = floor(pow(random(), 1 + 6 * s) * min(options.length, 10));
    this.target = options[idx];
    this.retarget = floor(lerp(400, 120, s)); // skilled bots re-think more often
    this.newAimError(s);
  }

  newAimError(s) {
    this.aimOffset = p5.Vector.random3D().mult(random(0, lerp(160, 5, s)));
  }

  getInput(sim, ship) {
    let input = emptyInput();
    let s = this.effectiveSkill(sim, ship);

    // Occasional lapse of attention (much rarer for skilled bots)
    if (this.lapse > 0) { this.lapse--; return input; }
    if (random() < (1 - s) * 0.004) { this.lapse = floor(random(60, 240)); return input; }

    if (!this.target || !sim.bodies.includes(this.target) || --this.retarget <= 0) {
      this.chooseTarget(sim, ship, s);
    }
    if (!this.target) return input;

    // Where we want the well: just past the planet on the way to our goal (kept inside the box)
    let goal = sim.goals[ship.team];
    let toGoal = p5.Vector.sub(goal.pos, this.target.pos).normalize();
    let wellPoint = this.target.pos.copy().add(toGoal.mult(this.target.r + 80)).add(this.aimOffset);
    let lim = sim.boxSize / 2 - 5;
    wellPoint.set(constrain(wellPoint.x, -lim, lim), constrain(wellPoint.y, -lim, lim), constrain(wellPoint.z, -lim, lim));

    // Stand off exactly one well-range away from that point, on our side of it
    let fromWell = p5.Vector.sub(ship.pos, wellPoint);
    if (fromWell.magSq() < 1) fromWell.set(0, 0, 1);
    let standoff = wellPoint.copy().add(fromWell.setMag(ship.wellRange()));

    // Slow reactions: only re-decide steering every few frames, holding the old keys meanwhile
    if (--this.reactTimer <= 0) {
      this.reactTimer = round(lerp(10, 1, s));
      this.held = emptyInput();
      this.moveToward(ship, standoff, lerp(0.7, 3.0, s), this.held);
      this.steerToward(ship, wellPoint, this.held);
    }
    input.pitch = this.held.pitch; input.yaw = this.held.yaw;
    input.move = Object.assign({}, this.held.move);

    // Boost out of a planet's grip (beginners forget to)
    if (s > 0.25 && input.move.x + input.move.y + input.move.z !== 0) {
      input.boost = sim.bodies.some(b => b.pos.dist(ship.pos) - b.r < 15);
    }

    if (this.pause > 0) this.pause--;
    else if (ship.predictWellStop(sim.boxSize).dist(wellPoint) < lerp(140, 30, s) && sim.canFire(ship)) {
      input.fire = true;
      this.pause = floor(lerp(240, 5, s));
      this.newAimError(s);
    }
    return input;
  }

  // World vector -> ship's local frame
  toLocal(ship, v) {
    return ship.orientation.conjugate().rotateVector(v);
  }

  // Rotate so the nose (local -Z) points at target. Holds the "key" only while the
  // turn rate is below the rate we want, so it doesn't overshoot.
  steerToward(ship, target, input) {
    let d = this.toLocal(ship, p5.Vector.sub(target, ship.pos)).normalize();
    let yawErr = atan2(-d.x, -d.z);  // + means turn left
    let pitchErr = atan2(d.y, -d.z); // + means pitch with the DOWN arrow
    let wantY = constrain(yawErr * 0.12, -0.035, 0.035);
    let wantP = constrain(pitchErr * 0.12, -0.035, 0.035);
    if (ship.angularVel.y < wantY - 0.002) input.yaw = 1;
    else if (ship.angularVel.y > wantY + 0.002) input.yaw = -1;
    if (ship.angularVel.x < wantP - 0.002) input.pitch = 1;
    else if (ship.angularVel.x > wantP + 0.002) input.pitch = -1;
  }

  // Thrust so the velocity approaches a desired velocity aimed at goal
  moveToward(ship, goal, maxSpeed, input) {
    let off = p5.Vector.sub(goal, ship.pos);
    let desired = off.copy().setMag(min(maxSpeed, off.mag() * 0.03));
    let dv = this.toLocal(ship, desired.sub(ship.vel));
    let th = 0.05;
    if (dv.z < -th) input.move.z = -1; else if (dv.z > th) input.move.z = 1;
    if (dv.x < -th) input.move.x = -1; else if (dv.x > th) input.move.x = 1;
    if (dv.y < -th) input.move.y = -1; else if (dv.y > th) input.move.y = 1;
  }
}
