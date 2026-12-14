// 12/12/2026
// ==========================================
// CORE SIMULATION CLASS
// ==========================================
// Owns every object in the world: planets, ships, goals, gravity wells and
// particles. Runs the N-body physics each frame and keeps score per team.
// Drawing lives in view.js; ship decision-making lives in ai.js.

var ROUND_SECONDS = 180;     // default length of one round
var WELL_COOLDOWN = 40;      // frames between shots (per ship)
var WELL_MAX_ACTIVE = 2;     // wells one ship may have in the world at once (stops spam-to-win)
var MAX_TEAMS = 6;           // one goal per wall of the box

var TEAM_NAMES = ['Cyan', 'Orange', 'Magenta', 'Lime', 'Gold', 'Crimson'];
var TEAM_COLORS = [[0, 220, 255], [255, 150, 40], [255, 80, 210], [120, 255, 90], [255, 225, 60], [255, 70, 70]];
// Goal walls in the order teams get them: back, front, left, right, top, bottom
var GOAL_FACES = [
  { axis: 'z', sign: -1 }, { axis: 'z', sign: 1 }, { axis: 'x', sign: -1 },
  { axis: 'x', sign: 1 }, { axis: 'y', sign: -1 }, { axis: 'y', sign: 1 }];
var CALLSIGNS = ['Vega', 'Rigel', 'Nova', 'Lyra', 'Orion', 'Kepler', 'Halley', 'Sirius', 'Deneb', 'Altair',
  'Pulsar', 'Quasar', 'Comet', 'Zenith', 'Nebula', 'Castor', 'Pollux', 'Electra', 'Atlas', 'Hubble',
  'Juno', 'Titan', 'Io', 'Ceres'];

// Settings for one game (the start menu fills these in; see menu.js)
var DEFAULT_CONFIG = {
  boxSize: 1200,
  bodies: 40,
  teams: 1,              // number of teams (each gets its own goal)
  teamSize: 1,           // ships per team
  role: 'pilot',         // 'pilot' = you fly, 'autopilot' = a bot flies your ship until you touch the keys, 'spectate'
  difficulty: '100cc',   // bot base skill (see BOT_DIFFICULTIES in ai.js)
  distribution: 'mkwii', // how skill is spread across bots: 'mkwii' | 'even' | 'fixed'
  fixedSkill: 0.6,
  autopilotSkill: 0.85,  // skill of your autopilot (and of the bot in solo spectate)
  rubberBand: true,      // trailing teams' bots get a little better
  roundSeconds: ROUND_SECONDS,
};

class Simulation {
  // Accepts a config object. The old (boxSize, bodyCount) form still works so the
  // headless playtest harness can run every version of the game.
  constructor(config = {}, legacyBodyCount) {
    if (typeof config === 'number') config = { boxSize: config, bodies: legacyBodyCount };
    this.config = Object.assign({}, DEFAULT_CONFIG, config);
    let cfg = this.config;
    cfg.teams = constrain(floor(cfg.teams), 1, MAX_TEAMS);
    cfg.teamSize = constrain(floor(cfg.teamSize), 1, 6);

    this.boxSize = cfg.boxSize;
    this.G = 5.0;
    num_craters = 0; // global crater budget resets with the world

    // --- Game loop state ---
    this.timeLeft = cfg.roundSeconds * 60; // in frames
    this.gameOver = false;
    this.popups = []; // short floating messages ("Orange scores!")
    this.initialBodies = cfg.bodies;
    this.shake = 0;

    this.bodies = [];
    this.attractors = [];
    this.particles = [];

    this.createTeamsAndShips();
    // Shortcuts kept for single-player code and the playtest harness
    this.ship = this.playerShip || this.ships[0];
    this.hole = this.goals[0];

    for (let i = 0; i < cfg.bodies; i++) {
      // The first four bodies guarantee one of each type (sun, gas giant, terrestrial, moon);
      // the rest come from a right-skewed log-normal so most bodies are small.
      let m;
      if (i === 0) m = 12;
      else if (i === 1) m = 6;
      else if (i === 2) m = 2.5;
      else if (i === 3) m = 0.8;
      else {
        m = 0.5 + exp(randomGaussian(0.4, 0.7));
        m = constrain(m, 0.5, 20);
      }
      let x = random(-this.boxSize / 3, this.boxSize / 3);
      let y = random(-this.boxSize / 3, this.boxSize / 3);
      let z = random(-this.boxSize / 3, this.boxSize / 3);
      this.bodies.push(new CelestialBody(x, y, z, m));
    }
  }

  // One goal per team, then the ships. Each team spawns a little way from the
  // centre toward its own goal, facing it.
  createTeamsAndShips() {
    let cfg = this.config;
    this.teams = [];
    this.goals = [];
    this.ships = [];
    this.playerShip = null;

    let totalShips = cfg.teams * cfg.teamSize;
    let hasHuman = cfg.role !== 'spectate';
    let botCount = totalShips - (hasHuman ? 1 : 0);
    // A lone bot (solo spectate) uses the autopilot skill slider; otherwise use the distribution
    let skills = (totalShips === 1)
      ? [cfg.autopilotSkill]
      : assignSkills(botCount, cfg.difficulty, cfg.distribution, cfg.fixedSkill);
    let names = shuffleInPlace(CALLSIGNS.slice());

    for (let t = 0; t < cfg.teams; t++) {
      let color = TEAM_COLORS[t];
      this.teams.push({ id: t, name: TEAM_NAMES[t], color, score: 0 });
      let goal = new Hole(GOAL_FACES[t], this.boxSize, HOLE_RADIUS, t, color);
      this.goals.push(goal);

      // Spawn point: 150 units from the centre toward the goal, ships side by side
      let toGoal = goal.inward.copy().mult(-1);
      let side = toGoal.y !== 0 ? createVector(1, 0, 0) : createVector(0, 1, 0);
      let side2 = toGoal.copy().cross(side);
      for (let k = 0; k < cfg.teamSize; k++) {
        let offset = (k - (cfg.teamSize - 1) / 2) * 25;
        let p = toGoal.copy().mult(150).add(side2.copy().mult(offset));
        let isHuman = hasHuman && t === 0 && k === 0;
        let controller = isHuman
          ? new PilotController(cfg.autopilotSkill, cfg.role === 'autopilot')
          : new BotController(skills.pop());
        let ship = new Ship(p.x, p.y, p.z, {
          team: t, color, controller,
          name: isHuman ? 'You' : names.pop(),
        });
        ship.faceDirection(toGoal);
        if (isHuman) this.playerShip = ship;
        this.ships.push(ship);
      }
    }
  }

  // Solo score (team 0) - used by the playtest harness
  get score() { return this.teams[0].score; }

  popup(text, color = [150, 255, 200]) {
    this.popups.push({ text, color, life: 120, max: 120 });
    if (this.popups.length > 4) this.popups.shift();
  }

  // ---------- Firing ----------
  canFire(ship = this.ship) {
    if (!ship || this.gameOver || ship.cooldown > 0) return false;
    let active = 0;
    for (let a of this.attractors) if (a.owner === ship) active++;
    return active < WELL_MAX_ACTIVE;
  }

  tryFire(ship) {
    if (!this.canFire(ship)) return;
    this.attractors.push(ship.fire());
    ship.cooldown = WELL_COOLDOWN;
  }

  // INTERACTION: called by the spacebar for the player's ship (see sketch.js)
  fireAttractor() {
    this.tryFire(this.ship);
  }

  // ---------- Per-frame physics ----------
  update() {
    // Popups keep fading even after the round ends
    for (let i = this.popups.length - 1; i >= 0; i--) {
      if (--this.popups[i].life <= 0) this.popups.splice(i, 1);
    }
    if (this.gameOver) return; // world freezes on the results screen

    // Round timer: the round ends when time runs out or every planet is sunk
    this.timeLeft--;
    if (this.timeLeft <= 0 || this.bodies.length === 0) {
      this.gameOver = true;
      return;
    }

    // INTERACTION: every ship asks its controller (keyboard or AI) what to do
    for (let ship of this.ships) {
      if (ship.cooldown > 0) ship.cooldown--;
      let input = ship.controller ? ship.controller.getInput(this, ship) : emptyInput();
      ship.applyInput(input);
      if (input.fire) this.tryFire(ship);
      ship.update(this.boxSize);
    }

    // Particles: age them, drop dead ones, and cap the total (oldest go first)
    for (let i = this.particles.length - 1; i >= 0; i--) {
      this.particles[i].update();
      if (this.particles[i].life <= 0) this.particles.splice(i, 1);
    }
    if (this.particles.length > 200) {
        this.particles.splice(0, this.particles.length - 200);
    }

    // INTERACTION: deployed gravity wells pull every planet and every ship
    for (let i = this.attractors.length - 1; i >= 0; i--) {
      let a = this.attractors[i];
      a.update(this.boxSize);
      if (a.isDead) {
        this.attractors.splice(i, 1);
        continue;
      }
      for (let b of this.bodies) a.applyGravity(b, this.G);
      for (let s of this.ships) a.applyGravity(s, this.G);
    }

    // INTERACTION: each goal has a weak short-range pull
    for (let g of this.goals) {
      for (let b of this.bodies) g.applyPull(b, this.G);
    }

    for (let i = 0; i < this.bodies.length; i++) {
      let b1 = this.bodies[i];
      for (let ship of this.ships) this.shipPlanetInteraction(ship, b1);

      // --- Planet <-> planet gravity and elastic collisions ---
      for (let j = i + 1; j < this.bodies.length; j++) {
        this.planetPlanetInteraction(b1, this.bodies[j]);
      }
    }

    // --- Integrate planets, check every goal for captures, bounce off walls ---
    for (let i = this.bodies.length - 1; i >= 0; i--) {
      let b = this.bodies[i];
      b.update();
      let goal = this.goals.find(g => g.checkCapture(b, this.boxSize));
      if (goal) {
        this.bodies.splice(i, 1);
        let team = this.teams[goal.team];
        team.score++;
        goal.flash = 1;
        this.captureBurst(b, goal, team.color);
        let what = this.typeName(b);
        this.popup(this.teams.length === 1 ? `${what} sunk!` : `${team.name} scores! (${what})`, team.color);
        this.shake = min(this.shake + 5, 15);
        continue;
      }
      b.checkEdges(this.boxSize);
    }
  }

  // Ship vs planet: mutual gravity, plus push-apart and bounce (restitution 0.8) on contact
  shipPlanetInteraction(ship, b1) {
    let shipDistVec = p5.Vector.sub(b1.pos, ship.pos);
    let shipDist = shipDistVec.mag();
    let shipMinDist = b1.r + ship.radius;

    if (shipDist < shipMinDist && shipDist > 0) {
        let overlap = shipMinDist - shipDist;
        let normal = shipDistVec.copy().normalize();

        // heavier object moves less when separating
        let totalMass = ship.mass + b1.mass;
        ship.pos.sub(normal.copy().mult(overlap * b1.mass / totalMass));
        b1.pos.add(normal.copy().mult(overlap * ship.mass / totalMass));

        let velAlongNormal = p5.Vector.sub(b1.vel, ship.vel).dot(normal);
        if (velAlongNormal < 0) {
            let impulse = -1.8 * velAlongNormal;
            impulse /= (1 / ship.mass + 1 / b1.mass);
            let impulseVec = normal.copy().mult(impulse);
            ship.vel.sub(p5.Vector.div(impulseVec, ship.mass));
            b1.vel.add(p5.Vector.div(impulseVec, b1.mass));
            if (ship === this.playerShip) this.shake = min(this.shake + impulse * 2.0, 25);
        }
    }

    // Gravity (Newton's third law: equal and opposite), softened to a minimum distance of 10
    let sdistVec = p5.Vector.sub(ship.pos, b1.pos);
    let sstrength = (this.G * b1.mass * ship.mass) / max(sdistVec.magSq(), 100);
    let sforce = sdistVec.setMag(sstrength);
    b1.applyForce(sforce);
    ship.applyForce(sforce.copy().mult(-1));
  }

  // Planet vs planet: Newtonian gravity both ways, then (if overlapping) push apart and
  // apply a perfectly elastic collision impulse along the line between the centres.
  planetPlanetInteraction(b1, b2) {
    let distVec = p5.Vector.sub(b2.pos, b1.pos);
    let distSq = distVec.magSq();
    let d = sqrt(distSq);

    let strength = (this.G * b1.mass * b2.mass) / max(distSq, 100);
    let force = distVec.copy().setMag(strength);
    b1.applyForce(force);
    b2.applyForce(force.copy().mult(-1));

    let minDist = b1.r + b2.r;
    if (d < minDist && d > 0) {
      let overlap = minDist - d;
      let normal = distVec.copy().normalize();

      let correction = normal.copy().mult(overlap / 2);
      b1.pos.sub(correction);
      b2.pos.add(correction);

      let velAlongNormal = p5.Vector.sub(b2.vel, b1.vel).dot(normal);
      if (velAlongNormal < 0) {
        // Perfectly elastic impulse (coefficient 2.0 = 1 + restitution of 1)
        let impulse = -2.0 * velAlongNormal;
        impulse /= (1 / b1.mass + 1 / b2.mass);
        let impulseVec = normal.copy().mult(impulse);

        // lighter body gets the bigger velocity change -> bigger crater / more heat
        b1.applyImpact(normal.copy().mult(-1), impulse / b1.mass);
        b2.applyImpact(normal.copy(), impulse / b2.mass);

        b1.vel.sub(p5.Vector.div(impulseVec, b1.mass));
        b2.vel.add(p5.Vector.div(impulseVec, b2.mass));

        // Ejecta particles spray from the contact point
        let contactPoint = p5.Vector.lerp(b1.pos, b2.pos, b1.r / (b1.r + b2.r));
        let numParticles = constrain(floor(impulse * 1.5), 2, 15);
        for (let p = 0; p < numParticles; p++) {
            let scatter = p5.Vector.random3D().mult(random(1, 4));
            let pVel = p5.Vector.add(normal.copy().mult(random(-2, 2)), scatter);
            this.particles.push(new Particle(contactPoint.x, contactPoint.y, contactPoint.z, pVel));
        }
        this.shake = min(this.shake + impulse * 0.4, 25);
      }
    }
  }

  // A captured planet bursts into team-coloured sparks that spray back out of the goal
  // (in a cone around the wall's inward direction), so captures are easy to spot from anywhere.
  captureBurst(b, goal, color) {
    let count = constrain(floor(b.r), 12, 40);
    for (let k = 0; k < count; k++) {
      let v = p5.Vector.random3D().mult(random(1, 3)).add(goal.inward.copy().mult(random(1, 5)));
      this.particles.push(new Particle(b.pos.x, b.pos.y, b.pos.z, v, color, random(40, 80), random(2, 5)));
    }
  }

  // Friendly name for popups and the HUD ("Mars planet", "Gas giant", ...)
  typeName(b) {
    if (b.type === 'sun') return 'Star';
    if (b.type === 'gas_giant') return 'Gas giant';
    if (b.type === 'moon') return 'Moon';
    return b.biome.charAt(0).toUpperCase() + b.biome.slice(1) + ' planet';
  }

  // Teams sorted best-first (ties keep team order)
  standings() {
    return this.teams.slice().sort((a, b) => b.score - a.score || a.id - b.id);
  }
}
