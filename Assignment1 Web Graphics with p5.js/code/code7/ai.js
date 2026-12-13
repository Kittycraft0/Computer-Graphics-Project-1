// 12/12/2026
// ==========================================
// SHIP CONTROLLERS + BOT AI
// ==========================================
// Every ship has a controller with one method, getInput(sim, ship), that returns
// the same kind of input a keyboard produces (see Ship.applyInput):
//   HumanController  - reads the keyboard
//   BotController    - computer pilot with a skill level from 0 (hopeless) to 1 (expert)
//   PilotController  - the player's own ship: autopilot that you can take over at any time
// Bots plan their shots with physics prediction + optimisation (planner.js); skill
// controls how hard they think and how well they execute.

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
// The bot asks ShotPlanner (planner.js) for a plan: which planet, and the exact point W
// where a gravity well should deploy so that the physics carries that planet into this
// team's goal. It then flies to a firing position one well-range from W, aims, and fires
// once the ship's own predicted well stop (the reticle) lands on W. It re-plans regularly
// and right after every shot, since the world has changed.
//
// Skill (s = 0 .. 1) affects both THINKING and EXECUTION:
//   thinking  - planning budget in ShotPlanner (gravity sources modelled 1 -> 8, neighbours
//               tracked 0 -> 2, look-ahead 200 -> 360 frames, planets compared 1 -> 4,
//               optimiser samples/iterations), and re-planning every 90 -> 30 frames
//   execution - reaction time (steering updated every 10 -> 1 frames), top speed 0.7 -> 3.0,
//               aim error 160 -> 5 units, firing tolerance 140 -> 30 units, pause after a shot
//               240 -> 5 frames, and the odd 1-4 s lapse of attention; above 0.4 every shot is
//               double-checked with ShotPlanner.verifyShot() before it is fired
class BotController {
  constructor(skill) {
    this.skill = skill;
    this.plan = null;          // current plan from ShotPlanner
    this.planTimer = floor(random(0, 20)); // stagger first plans between bots
    this.pause = floor(random(30, 90));    // stagger the first shots
    this.lapse = 0;
    this.aimOffset = createVector(0, 0, 0);
    this.held = emptyInput(); // last steering decision, repeated between "reactions"
    this.reactTimer = 0;
    this.lastShot = null;     // { target, willScore, eta, time } - used by the playtest metrics
    this.verifyTimer = 0;     // frames until the next verify-before-fire check is allowed
  }

  // Teammates and the HUD read this to know what the bot is working on
  get target() { return this.plan ? this.plan.target : null; }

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

  newAimError(s) {
    this.aimOffset = p5.Vector.random3D().mult(random(0, lerp(160, 5, s)));
  }

  getInput(sim, ship) {
    let input = emptyInput();
    let s = this.effectiveSkill(sim, ship);

    // Occasional lapse of attention (much rarer for skilled bots)
    if (this.lapse > 0) { this.lapse--; return input; }
    if (random() < (1 - s) * 0.004) { this.lapse = floor(random(60, 240)); return input; }

    // Re-plan when needed. Planning is the expensive part, so at most one bot plans per
    // frame (BotController.planFrame); the others keep following their current plan.
    let stale = !this.plan || !sim.bodies.includes(this.plan.target) || --this.planTimer <= 0;
    if (stale && BotController.planFrame !== sim.timeLeft) {
      BotController.planFrame = sim.timeLeft;
      this.plan = ShotPlanner.plan(sim, ship, s, this.plan);
      this.planTimer = round(lerp(90, 30, s));
      this.newAimError(s);
    }
    if (!this.plan || !sim.bodies.includes(this.plan.target)) return input;

    // The planned well point, plus this bot's aiming error
    let wellPoint = createVector(this.plan.W.x, this.plan.W.y, this.plan.W.z).add(this.aimOffset);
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

    // Fire when the reticle sits on the planned point - but only if the plan predicts the
    // shot actually helps (positive gain over doing nothing)
    if (this.pause > 0) this.pause--;
    if (this.verifyTimer > 0) this.verifyTimer--;
    if (this.readyToFire(sim, ship, wellPoint, s)) {
      input.fire = true;
      this.pause = floor(lerp(240, 5, s));
      this.lastShot = { target: this.plan.target, willScore: this.plan.willScore, eta: this.plan.targetFrame, time: sim.timeLeft };
      this.planTimer = 1; // the world just changed - re-plan next frame
    }
    return input;
  }

  // Fire only when: not pausing, a well is available, the plan beats doing nothing, and the
  // reticle (predicted well stop) is within this bot's tolerance of the planned point.
  // Skilled bots (s > 0.4) then double-check the exact shot with one more physics
  // prediction (ShotPlanner.verifyShot), at most every 4 frames because it costs time.
  readyToFire(sim, ship, wellPoint, s) {
    if (this.pause > 0 || this.plan.gain <= 0 || !sim.canFire(ship)) return false;
    if (ship.predictWellStop(sim.boxSize).dist(wellPoint) >= lerp(140, 30, s)) return false;
    if (s <= 0.4) return true;
    if (this.verifyTimer > 0) return false;
    this.verifyTimer = 4;
    return ShotPlanner.verifyShot(sim, ship, this.plan);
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
