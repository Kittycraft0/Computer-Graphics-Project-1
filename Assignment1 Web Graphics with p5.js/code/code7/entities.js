// 9/18/2026 (multiplayer update 12/12/2026, final polish 12/14/2026)
// ==========================================
// ENTITIES: everything that exists in the world
// ==========================================
//   Quaternion      - rotation maths for the ship (no gimbal lock)
//   Entity          - base class: position, velocity, acceleration, mass
//   Ship            - a player or bot ship (flight model, firing, thruster exhaust)
//   ThrusterParticle, Particle - short-lived glowing particles (exhaust, collision ejecta, capture bursts)
//   Crater          - one glowing impact scar on a planet's texture
//   CelestialBody   - a planet / star / moon: procedural texture, craters, heat glow, orbit trail
//   Hole            - a team's goal ring on one wall of the box
//   Attractor       - the gravity well a ship fires
// Physics forces between objects are applied in simulation.js; this file holds each
// object's own state, motion and drawing.

// ==========================================
// QUATERNION
// ==========================================
// A unit quaternion q = (w, x, y, z) represents a rotation by angle a about axis n as
// (cos(a/2), n*sin(a/2)). The ship's orientation is one quaternion; turning multiplies
// it by a small rotation each frame. Unlike pitch/yaw/roll angles this never hits
// gimbal lock, so the ship can loop in any direction.
class Quaternion {
    constructor(w = 1, x = 0, y = 0, z = 0) {
        this.w = w; this.x = x; this.y = y; this.z = z;
    }
    // Hamilton product: (this * q) = apply q first, then this
    mult(q) {
        return new Quaternion(
            this.w * q.w - this.x * q.x - this.y * q.y - this.z * q.z,
            this.w * q.x + this.x * q.w + this.y * q.z - this.z * q.y,
            this.w * q.y - this.x * q.z + this.y * q.w + this.z * q.x,
            this.w * q.z + this.x * q.y - this.y * q.x + this.z * q.w
        );
    }
    // Re-scale to length 1 (repeated multiplication slowly drifts from unit length)
    normalize() {
        let mag = sqrt(this.w*this.w + this.x*this.x + this.y*this.y + this.z*this.z);
        this.w /= mag; this.x /= mag; this.y /= mag; this.z /= mag;
        return this;
    }
    static fromAxisAngle(axis, angle) {
        let halfAngle = angle / 2;
        let s = sin(halfAngle);
        return new Quaternion(cos(halfAngle), axis.x * s, axis.y * s, axis.z * s);
    }
    // Rotates vector v by this quaternion: v' = q * (0, v) * q^-1
    rotateVector(v) {
        let qVec = new Quaternion(0, v.x, v.y, v.z);
        let qInv = new Quaternion(this.w, -this.x, -this.y, -this.z);
        let res = this.mult(qVec).mult(qInv);
        return createVector(res.x, res.y, res.z);
    }
    // Inverse rotation (for unit quaternions the conjugate is the inverse)
    conjugate() {
        return new Quaternion(this.w, -this.x, -this.y, -this.z);
    }
    // Shortest rotation that turns unit vector a into unit vector b
    static fromTo(a, b) {
        let d = constrain(a.dot(b), -1, 1);
        if (d < -0.9999) return Quaternion.fromAxisAngle(createVector(0, 1, 0), PI); // opposite: spin around Y
        let axis = a.copy().cross(b);
        if (axis.magSq() < 1e-10) return new Quaternion();
        return Quaternion.fromAxisAngle(axis.normalize(), acos(d));
    }
    // Converts back to axis + angle, which is what p5's rotate(angle, axis) needs for drawing
    toAxisAngle() {
        let angle = 2 * acos(this.w);
        let s = sqrt(1 - this.w*this.w);
        if (s < 0.001) { return { axis: createVector(1, 0, 0), angle: 0 }; }
        return { axis: createVector(this.x/s, this.y/s, this.z/s), angle: angle };
    }
}

// Rodrigues' rotation formula: rotates vector v by angle theta around unit axis k.
//   v' = v cos(theta) + (k x v) sin(theta) + k (k . v)(1 - cos(theta))
// Used to undo a planet's spin so a collision point can be found on its texture.
function rotateAroundAxis(v, k, theta) {
  let cosT = cos(theta);
  let sinT = sin(theta);
  let term1 = p5.Vector.mult(v, cosT);
  let crossKV = k.copy().cross(v);
  let term2 = p5.Vector.mult(crossKV, sinT);
  let dotKV = k.dot(v);
  let term3 = p5.Vector.mult(k, dotKV * (1 - cosT));
  return p5.Vector.add(term1, p5.Vector.add(term2, term3));
}

// Base class for anything with mass that moves. Forces add up in `acc` during a
// frame (a = F / m); each subclass's update() then integrates and clears it.
class Entity {
  constructor(x, y, z, m) {
    this.pos = createVector(x, y, z);
    this.vel = createVector(0, 0, 0);
    this.acc = createVector(0, 0, 0);
    this.mass = m;
  }
  applyForce(force) {
    this.acc.add(p5.Vector.div(force, this.mass));
  }
}

// Clips the straight path start->end to the inside of the box (half-size `half`).
// Returns { point, hitWall }. Used so the reticle and the real gravity well agree
// on where a well will stop when it would otherwise fly through a wall.
function clipToBox(start, end, half) {
  let t = 1;
  for (let axis of ['x', 'y', 'z']) {
    let d = end[axis] - start[axis];
    if (end[axis] > half) t = min(t, (half - start[axis]) / d);
    if (end[axis] < -half) t = min(t, (-half - start[axis]) / d);
  }
  t = constrain(t, 0, 1);
  return { point: p5.Vector.lerp(start, end, t), hitWall: t < 1 };
}

// ==========================================
// TUNING (declared with var so they can be tweaked from the browser console
// or swept by the headless playtest harness in /playtest)
// ==========================================
var PLAYER_SHIP_MASS = 0.2;
var PLAYER_SCALE = 0.1;
var THRUSTER_PARTICLE_SCALE = PLAYER_SCALE;
var THRUSTER_PARTICLE_VEL_SCALE = PLAYER_SCALE;
var SHIP_THRUST = 0.025;      // acceleration per frame while a move key is held (was 0.008 - too weak to escape planets)
var SHIP_BOOST = 3.0;         // thrust multiplier while SHIFT is held
var WELL_LAUNCH_SPEED = 30;   // forward speed a gravity well is launched with (on top of the ship's own velocity)
var WELL_DRAG = 0.9;          // per-frame velocity multiplier while the well is in flight -> range = speed * drag / (1 - drag)
var WELL_RECOIL = 0.2;        // small kick backward on the ship when firing
var WELL_MASS = 80;           // gravitational mass of a deployed well
var WELL_LIFETIME = 240;      // frames a deployed well keeps pulling (4 s at 60 fps)
// ==========================================
// PLAYER SHIP CLASS
// ==========================================
class Ship extends Entity{
    // opts: { team, name, color: [r,g,b], controller }
    // The controller decides what the ship does each frame: a keyboard player,
    // a bot, or a pilot that can switch between the two (see ai.js).
    constructor(x, y, z, opts = {}) {
        super(x, y, z, PLAYER_SHIP_MASS);
        this.orientation = new Quaternion(); 
        this.radius = 8 * PLAYER_SCALE; 
        
        this.angularVel = createVector(0, 0, 0);
        this.angularAccel = 0.004;
        this.angularDrag = 0.90; 
        
        this.accelerationLimit = SHIP_THRUST;
        this.drag = 1; // no damping: the ship coasts and falls with the planets' gravity
        
        this.exhaust = []; // Array to track thruster particles
        this.activeThrust = null; // Tracks the physical direction of flight input

        this.team = opts.team || 0;
        this.name = opts.name || 'Ship';
        this.color = opts.color || [0, 200, 255];
        this.controller = opts.controller || null;
        this.cooldown = 0; // frames until this ship may fire again
    }

    // Applies one frame of control input. Input values mirror the keys:
    //   pitch: -1 (UP arrow) .. +1 (DOWN arrow)    yaw: +1 (LEFT) .. -1 (RIGHT)
    //   move:  local thrust direction (W = -z, S = +z, A = -x, D = +x, E = -y, Q = +y)
    //   boost: SHIFT held
    applyInput(input) {
        this.angularVel.x += input.pitch * this.angularAccel;
        this.angularVel.y += input.yaw * this.angularAccel;
        this.boosting = input.boost;

        let localMove = createVector(input.move.x, input.move.y, input.move.z);
        if (localMove.magSq() > 0) {
            localMove.normalize();
            let worldDir = this.orientation.rotateVector(localMove);
            let thrust = this.accelerationLimit * (this.boosting ? SHIP_BOOST : 1);
            this.vel.add(worldDir.copy().mult(thrust));
            this.activeThrust = worldDir.copy().normalize();
        } else {
            this.activeThrust = null; // Shut off thrusters if nothing is pressed
        }
    }

    // Points the ship's nose along a world direction (used when spawning)
    faceDirection(dir) {
        this.orientation = Quaternion.fromTo(createVector(0, 0, -1), dir.copy().normalize());
    }

    // Nose direction of the ship in world space (local -Z)
    forward() {
        return this.orientation.rotateVector(createVector(0, 0, -1));
    }

    // Where a newly fired well starts and how fast it is moving
    launchState() {
        let fwd = this.forward();
        let spawnPos = p5.Vector.add(this.pos, p5.Vector.mult(fwd, this.radius * 2.5));
        let launchVel = p5.Vector.add(this.vel, p5.Vector.mult(fwd, WELL_LAUNCH_SPEED));
        return { fwd, spawnPos, launchVel };
    }

    // How far a well travels (relative to the ship) before drag stops it
    wellRange() {
        return WELL_LAUNCH_SPEED * WELL_DRAG / (1 - WELL_DRAG);
    }

    // Predicts exactly where a well fired right now would come to rest.
    // In flight the well's velocity is multiplied by WELL_DRAG every frame, so the
    // total distance is the geometric series v0 * (k + k^2 + ...) = v0 * k / (1 - k).
    // This drives the aiming reticle so the player can see where the well will deploy.
    predictWellStop(boxSize = 1200) {
        let { spawnPos, launchVel } = this.launchState();
        let end = p5.Vector.add(spawnPos, p5.Vector.mult(launchVel, WELL_DRAG / (1 - WELL_DRAG)));
        return clipToBox(spawnPos, end, boxSize / 2).point;
    }

    // INTERACTION: Spacebar launches a gravity well. It inherits the ship's velocity
    // plus a forward push, coasts (inert) until drag stops it, then deploys.
    fire() {
        let { fwd, spawnPos, launchVel } = this.launchState();
        // Small recoil for feel. (The old large recoil only existed to cancel the
        // well's pull on the ship at point-blank range; wells are now inert in flight.)
        this.vel.sub(p5.Vector.mult(fwd, WELL_RECOIL));
        let well = new Attractor(spawnPos.x, spawnPos.y, spawnPos.z, launchVel, this.color);
        well.owner = this;
        return well;
    }

    // One frame of motion: thruster particles, rotation, then position.
    update(bSize) {
        // Age and remove old thruster particles
        for (let i = this.exhaust.length - 1; i >= 0; i--) {
            this.exhaust[i].update();
            if (this.exhaust[i].life <= 0) this.exhaust.splice(i, 1);
        }

        if (this.activeThrust) {
            // Emits particles in the exact opposite direction of the ship's thrust movement,
            // starting just behind the hull (one frame ahead so they don't lag behind the ship)
            let exhaustDir = this.activeThrust.copy().mult(-1);
            let spawnPos = p5.Vector.add(this.pos, this.vel).add(p5.Vector.mult(exhaustDir, this.radius * 1.5));

            for (let i = 0; i < (this.boosting ? 5 : 2); i++) { // denser exhaust while boosting
                let scatter = p5.Vector.random3D().mult(0.5*THRUSTER_PARTICLE_VEL_SCALE);
                let pVel = p5.Vector.add(this.vel.copy(), p5.Vector.mult(exhaustDir, random(2, 5)*THRUSTER_PARTICLE_VEL_SCALE)).add(scatter);
                this.exhaust.push(new ThrusterParticle(spawnPos.x, spawnPos.y, spawnPos.z, pVel, this.color));
            }
        }

        // Rotation: turning keys build up angular velocity, which decays (angularDrag) so
        // turns ease in and out. Each axis is applied as a small quaternion rotation in the
        // ship's LOCAL frame (multiplying on the right), so "pitch up" is always relative to the nose.
        this.angularVel.mult(this.angularDrag);
        if (this.angularVel.x !== 0) {
            let qPitch = Quaternion.fromAxisAngle(createVector(1, 0, 0), this.angularVel.x);
            this.orientation = this.orientation.mult(qPitch).normalize();
        }
        if (this.angularVel.y !== 0) {
            let qYaw = Quaternion.fromAxisAngle(createVector(0, 1, 0), this.angularVel.y);
            this.orientation = this.orientation.mult(qYaw).normalize();
        }

        // Semi-implicit Euler: velocity first (gravity + thrust), then position
        this.vel.mult(this.drag);
        this.vel.add(this.acc);
        this.pos.add(this.vel);
        this.acc.mult(0);

        // Bounce off the walls of the box, losing 20% of the speed
        let halfBox = bSize / 2;
        if (this.pos.x > halfBox - this.radius) { this.pos.x = halfBox - this.radius; this.vel.x *= -0.8; }
        if (this.pos.x < -halfBox + this.radius) { this.pos.x = -halfBox + this.radius; this.vel.x *= -0.8; }
        if (this.pos.y > halfBox - this.radius) { this.pos.y = halfBox - this.radius; this.vel.y *= -0.8; }
        if (this.pos.y < -halfBox + this.radius) { this.pos.y = -halfBox + this.radius; this.vel.y *= -0.8; }
        if (this.pos.z > halfBox - this.radius) { this.pos.z = halfBox - this.radius; this.vel.z *= -0.8; }
        if (this.pos.z < -halfBox + this.radius) { this.pos.z = -halfBox + this.radius; this.vel.z *= -0.8; }
    }

    // Ship model: a silver cone (nose along local -Z) with an engine block in team colour
    render() {
        push();
        translate(this.pos.x, this.pos.y, this.pos.z);

        let axisAngle = this.orientation.toAxisAngle();
        if (axisAngle.angle !== 0) {
            rotate(axisAngle.angle, axisAngle.axis);
        }

        // Both parts glow a little (emissive) so the ship never vanishes into shadow:
        // the chase camera usually sees it from behind, away from the stars' light.
        noStroke();
        push();
        fill(200, 200, 220);
        emissiveMaterial(60, 60, 75);
        rotateX(-PI/2);
        cone(this.radius, this.radius * 2.5);
        pop();

        push();
        translate(0, 0, this.radius * 1.25);
        fill(this.color[0], this.color[1], this.color[2]); // engine block glows in team colour
        emissiveMaterial(this.color[0] * 0.7, this.color[1] * 0.7, this.color[2] * 0.7);
        box(this.radius * 1.2);
        pop();
        
        pop();
    }
}


// ==========================================
// PARTICLES
// ==========================================
// Both kinds drift in a straight line and fade out over their short life. They are
// drawn with additive blending (see view.js), so overlapping particles glow brighter.

// Exhaust puffs behind a thrusting ship, in the ship's team colour
class ThrusterParticle {
    constructor(x, y, z, vel, color = [0, 200, 255]) {
        this.pos = createVector(x, y, z);
        this.vel = vel;
        this.color = color;
        this.acc = createVector(0, 0, 0);
        this.life = random(10, 20);
        this.maxLife = this.life;
        this.size = random(1, 2.5)*THRUSTER_PARTICLE_SCALE;
    }
    update() {
        this.vel.add(this.acc);
        this.pos.add(this.vel);
        this.acc.mult(0);
        this.life--;
    }
    render() {
        push();
        translate(this.pos.x, this.pos.y, this.pos.z);
        noStroke();
        let alpha = map(this.life, 0, this.maxLife, 0, 255);
        fill(this.color[0], this.color[1], this.color[2], alpha); 
        sphere(this.size, 6, 6); // Renders tiny spherical balls
        pop();
    }
}

// Debris. Without a colour it is collision ejecta that cools from yellow to dark red;
// with a colour (a team's) it is part of the burst when a planet is captured.
class Particle {
    constructor(x, y, z, vel, color = null, life = 0, size = 0) {
        this.pos = createVector(x, y, z);
        this.vel = vel;
        this.acc = createVector(0, 0, 0);
        this.color = color;
        this.life = life || random(10, 30);
        this.maxLife = this.life;
        this.size = size || random(1, 3);
    }
    update() {
        this.vel.add(this.acc);
        this.pos.add(this.vel);
        this.acc.mult(0);
        this.life--;
    }
    render() {
        push();
        translate(this.pos.x, this.pos.y, this.pos.z);
        noStroke();
        let alpha = map(this.life, 0, this.maxLife, 0, 255);
        if (this.color) fill(this.color[0], this.color[1], this.color[2], alpha);
        else fill(255, map(this.life, 0, this.maxLife, 50, 255), 0, alpha); // yellow-hot -> red as it cools
        box(this.size);
        pop();
    }
}

// ==========================================
// CRATERS
// ==========================================
var CRATER_LIMIT = 200;          // max glowing craters in the whole world (performance budget)
var CRATER_REDRAW_INTERVAL = 4;  // planets with glowing craters redraw their texture every N frames
var num_craters = 0;             // glowing craters currently alive (shared budget)

// A crater is stored in texture coordinates (u, v in 0..1) so it spins with the planet.
// The dark scar is painted permanently into the base texture when it is made; this object
// only tracks the hot glow on top, which fades out (small craters cool faster).
class Crater {
    constructor(u, v, size, initialLife, offsets) {
        this.u = u;
        this.v = v;
        this.size = size;
        this.life = initialLife; 
        this.maxLife = initialLife;
        this.offsets = offsets;
    }
    update() {
        let fadeRate = map(this.size, 5, 30, 1.5, 0.2); 
        this.life -= fadeRate;
    }
    isDead() {
        return this.life <= 0;
    }
}

// ==========================================
// CELESTIAL BODY (planets, stars, moons)
// ==========================================
var TRAIL_LENGTH = 50;   // points kept in each orbit trail
var TRAIL_EVERY = 3;     // record a trail point every N frames (50 x 3 = the last 2.5 s)

class CelestialBody extends Entity {
  constructor(x, y, z, m) {
    super(x, y, z, m);

    // Radius grows with the cube root of mass (constant density: volume ~ mass)
    this.r = Math.cbrt(this.mass) * 12;
    this.vel = p5.Vector.random3D().mult(random(0.1, 0.8));
    this.heat = 0;   // 0..255, raised by impacts, drawn as an orange glow, cools each frame

    // Each body spins about its own random axis (needed to place craters correctly)
    this.spinAxis = p5.Vector.random3D();
    this.spinAngle = random(TWO_PI);
    this.spinRate = random(0.01, 0.04);

    // Orbit trail: recent positions, drawn as a fading line (T key in view.js)
    this.trail = [];
    this.age = 0;
    this.trailColor = [200, 200, 220]; // replaced with the texture's average colour below
    this.glowColor = [255, 255, 255];  // stars: emissive colour, sampled once from the texture

    // Mass decides the type: stars > 9, gas giants > 4, rocky planets > 1.5, else moons
    if (this.mass > 9) this.type = 'sun';
    else if (this.mass > 4) this.type = 'gas_giant';
    else if (this.mass > 1.5) {
      this.type = 'terrestrial';
      let biomeRoll = random();
      if (biomeRoll < 0.25) this.biome = 'earth';
      else if (biomeRoll < 0.50) this.biome = 'mars';
      else if (biomeRoll < 0.70) this.biome = 'venus';
      else if (biomeRoll < 0.85) this.biome = 'ice';
      else this.biome = 'exotic'; 
    } else {
      this.type = 'moon';
    }

    this.texWidth = 256;
    this.texHeight = 128;
    this.craters = [];
    this.textureNeedsUpdate = true;
    // Craters fade slowly, so the texture only needs redrawing every few frames.
    // Each body gets a random phase so they don't all redraw on the same frame.
    this.texPhase = floor(random(CRATER_REDRAW_INTERVAL));
    
    // Two textures: baseTex = the planet's surface plus its permanent scars;
    // tex = baseTex plus the glowing (fading) craters. tex is what gets drawn.
    this.baseTex = createGraphics(this.texWidth, this.texHeight);
    this.generateBaseTexture();
    this.tex = createGraphics(this.texWidth, this.texHeight);
  }

  // Average colour of a few points around the equator: used for the orbit trail, and
  // for a star's glow (reading pixels back every frame would be slow, so do it once)
  sampleColors() {
    let sum = [0, 0, 0], n = 8;
    for (let i = 0; i < n; i++) {
      let c = this.baseTex.get(floor((i + 0.5) * this.texWidth / n), floor(this.texHeight / 2));
      for (let k = 0; k < 3; k++) sum[k] += c[k] / n;
    }
    this.glowColor = sum;
    // Brighten the trail colour so dark planets still leave a visible trail
    let peak = max(sum[0], sum[1], sum[2], 1);
    this.trailColor = sum.map(v => lerp(v * 255 / peak, 255, 0.25));
  }

  // Paints the body's surface into baseTex with Perlin noise, in 4x4-pixel blocks.
  // Each type and biome maps noise values to its own palette.
  generateBaseTexture() {
    this.baseTex.colorMode(HSB, 360, 100, 100, 100);
    this.baseTex.noStroke();
    let bx = random(1000); let by = random(1000);

    if (this.type === 'sun') {
      // Stars: red dwarf, yellow or blue-white, with a mottled surface
      let starType = random();
      if (starType < 0.3) { this.sunHue = 0; this.sunSat = 60; } 
      else if (starType < 0.6) { this.sunHue = 35; this.sunSat = 40; } 
      else { this.sunHue = 220; this.sunSat = 20; } 

      for (let py = 0; py < this.texHeight; py+=4) {
        for (let px = 0; px < this.texWidth; px+=4) {
          let n = noise(bx + px*0.05, by + py*0.05);
          let b = map(n, 0, 1, 70, 100);
          this.baseTex.fill(this.sunHue, this.sunSat + map(n,0,1,-10,10), b);
          this.baseTex.rect(px, py, 4, 4);
        }
      }
    } else if (this.type === 'gas_giant') {
      // Gas giants: horizontal bands (sine of latitude) warped by turbulence noise
      let baseHue = random(360);
      for (let py = 0; py < this.texHeight; py+=4) {
        for (let px = 0; px < this.texWidth; px+=4) {
          let turb = noise(bx + px*0.02, by + py*0.04);
          let band = sin((py * 0.15) + (turb * 4.0));
          let hOffset = map(turb, 0, 1, -15, 15);
          let finalHue = (baseHue + hOffset + 360) % 360;
          this.baseTex.fill(finalHue, map(band, -1, 1, 40, 90), map(band, -1, 1, 40, 90));
          this.baseTex.rect(px, py, 4, 4);
        }
      }
    } else if (this.type === 'terrestrial') {
      // Rocky planets: noise height thresholds -> ocean / coast / land / mountain (per biome),
      // plus a second noise layer of semi-transparent clouds on some biomes
      this.baseTex.colorMode(RGB, 255);
      for (let py = 0; py < this.texHeight; py+=4) {
        for (let px = 0; px < this.texWidth; px+=4) {
          let n = noise(bx + px*0.03, by + py*0.03);
          
          if (this.biome === 'earth') {
            if (n < 0.55) this.baseTex.fill(15, 45, 80); 
            else if (n < 0.6) this.baseTex.fill(40, 90, 120); 
            else if (n < 0.8) this.baseTex.fill(60, 90, 40); 
            else this.baseTex.fill(180, 170, 160); 
          } 
          else if (this.biome === 'mars') {
            if (n < 0.4) this.baseTex.fill(120, 50, 30); 
            else if (n < 0.8) this.baseTex.fill(180, 80, 50); 
            else this.baseTex.fill(210, 190, 180); 
          }
          else if (this.biome === 'venus') {
            let vClouds = noise(bx + px*0.05, by + py*0.02);
            let c = map(vClouds, 0, 1, 150, 240);
            this.baseTex.fill(c, c*0.9, c*0.6); 
          }
          else if (this.biome === 'ice') {
            let crack = abs(noise(bx + px*0.05, by + py*0.05) - 0.5);
            if (crack < 0.03) this.baseTex.fill(20, 60, 100); 
            else if (n < 0.6) this.baseTex.fill(160, 200, 220); 
            else this.baseTex.fill(220, 240, 255); 
          }
          else if (this.biome === 'exotic') {
            if (n < 0.5) this.baseTex.fill(0, 255, 150); 
            else if (n < 0.75) this.baseTex.fill(30, 10, 50); 
            else this.baseTex.fill(10, 10, 10); 
          }
          this.baseTex.rect(px, py, 4, 4);

          if (this.biome === 'earth' || this.biome === 'mars' || this.biome === 'exotic') {
            let cloudNoise = noise(bx + 100 + px*0.04, by + 100 + py*0.04);
            if (cloudNoise > 0.6) {
              let alpha = map(cloudNoise, 0.6, 1.0, 0, 200);
              let cR = 255, cG = 255, cB = 255;
              if (this.biome === 'mars') { cR = 200; cG = 180; cB = 160; }
              if (this.biome === 'exotic') { cR = 200; cG = 50; cB = 255; } 
              this.baseTex.fill(cR, cG, cB, alpha);
              this.baseTex.rect(px, py, 4, 4);
            }
          }
        }
      }
    } else {
      // Moons: grey rock with darker old-crater lines where a second noise field crosses 0.5
      this.baseTex.colorMode(RGB, 255);
      for (let py = 0; py < this.texHeight; py+=4) {
        for (let px = 0; px < this.texWidth; px+=4) {
          let n = noise(bx + px*0.08, by + py*0.08);
          let crater = abs(noise(bx + 50 + px*0.1, by + 50 + py*0.1) - 0.5);
          let gray = map(n, 0, 1, 60, 140);
          if (crater < 0.1) gray -= 30;
          this.baseTex.fill(gray, gray, gray);
          this.baseTex.rect(px, py, 4, 4);
        }
      }
    }
    this.softenTexture();
    this.sampleColors();
  }

  // The surface is painted in 4x4 blocks (fast), which looks blocky up close. Redrawing the
  // canvas onto itself through the browser's blur filter softens the block edges once,
  // at creation. Done in raw canvas pixels, so the transform is reset for high-DPI screens.
  softenTexture() {
    let ctx = this.baseTex.drawingContext;
    if (!ctx || !ctx.canvas) return;
    let pd = this.baseTex.pixelDensity();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.filter = `blur(${1.6 * pd}px)`;
    ctx.drawImage(ctx.canvas, 0, 0);
    ctx.restore();
  }

  // An irregular blob with one vertex per entry of `offsets` (each one jitters the radius
  // at that angle), so no two craters have the same outline
  // sx widens the shape horizontally (see poleStretch)
  drawJaggedShape(gfx, cx, cy, radius, offsets, sx = 1) {
    gfx.beginShape();
    for (let i = 0; i < offsets.length; i++) {
      let a = i * TWO_PI / offsets.length;
      let r = radius * offsets[i];
      gfx.vertex(cx + cos(a) * r * sx, cy + sin(a) * r);
    }
    gfx.endShape(CLOSE);
  }

  // The texture is a longitude x latitude map: near the poles a whole row of pixels wraps
  // around a tiny circle. Drawing a crater 1/cos(latitude) times wider in the texture
  // keeps it round on the sphere instead of pinching into a wedge.
  poleStretch(v) {
    return min(1 / max(cos((v - 0.5) * PI), 0.01), 8);
  }

  // INTERACTION: called by simulation.js when this body is hit.
  //   worldNormal - unit vector from this body's centre toward the impact point
  //   deltaV      - how much the hit changed this body's speed (light bodies change more)
  // Heats the body, then burns a crater where the hit landed on the spinning surface.
  applyImpact(worldNormal, deltaV) {
    this.heat = constrain(this.heat + deltaV * 40, 0, 255);
    if (this.type === 'gas_giant' || this.type === 'sun') return; // no solid surface to scar

    // Undo the body's current spin so the impact direction is in texture space, then
    // convert that direction to sphere UVs: longitude -> u, latitude -> v.
    // p5 builds sphere() from (u, v) as  x = cos(phi) sin(theta), y = sin(phi), z = cos(phi) cos(theta)
    // with theta = 2*PI*u and phi = PI*v - PI/2, so inverting it gives
    //   u = atan2(x, z) / 2PI   (wrapped into 0..1)      v = 0.5 + asin(y) / PI
    // (12/14/2026: the old formula, 0.5 - atan2(z, x) / 2PI, put every crater a quarter turn
    // away from where the hit actually landed.)
    let localNormal = rotateAroundAxis(worldNormal, this.spinAxis, -this.spinAngle);
    let u = (atan2(localNormal.x, localNormal.z) / TWO_PI + 1) % 1;
    let v = 0.5 + (asin(constrain(localNormal.y, -1, 1)) / PI);
    // Harder hits make bigger craters that glow for longer
    let craterSize = constrain(deltaV * 8, 5, 30);
    let initialLife = map(craterSize, 5, 30, 300, 800);

    let offsets = [];
    for (let i = 0; i < 12; i++) offsets.push(random(0.75, 1.25));

    this.baseTex.blendMode(BLEND);
    this.baseTex.noStroke();
    this.baseTex.colorMode(RGB, 255);

    // Permanent scar: a faint light rim of thrown-out rock, then dark layers that stack up
    // toward the middle, giving a soft-edged bowl instead of a hard blot. Every layer is
    // semi-transparent so older scars show through. It is drawn three times, shifted one
    // texture-width left and right, so a crater on the u=0/1 seam wraps around the sphere
    // instead of being cut in half.
    let layers = [   // [radius factor, r, g, b, alpha]
      [2.0, 150, 135, 120, 30],
      [1.5, 30, 22, 18, 45],
      [1.15, 20, 15, 12, 60],
      [0.8, 10, 8, 8, 80],
      [0.5, 5, 5, 5, 90]];
    let seamOffsets = [0, -this.texWidth, this.texWidth];
    let sx = this.poleStretch(v);
    for (let offsetX of seamOffsets) {
        let drawX = (u * this.texWidth) + offsetX;
        let py = v * this.texHeight;
        for (let [k, r, g, b, a] of layers) {
            this.baseTex.fill(r, g, b, a);
            this.drawJaggedShape(this.baseTex, drawX, py, craterSize * k, offsets, sx);
        }
    }

    // The glowing part, if the world's crater budget allows
    if (num_craters < CRATER_LIMIT) {
      num_craters += 1;
      this.craters.push(new Crater(u, v, craterSize, initialLife, offsets));
      this.textureNeedsUpdate = true;
    }
  }

  update() {
    // Semi-implicit Euler, same as the ship
    this.vel.add(this.acc);
    this.pos.add(this.vel);
    this.acc.mult(0);
    this.spinAngle += this.spinRate;

    // Orbit trail
    if (++this.age % TRAIL_EVERY === 0) {
      this.trail.push([this.pos.x, this.pos.y, this.pos.z]);
      if (this.trail.length > TRAIL_LENGTH) this.trail.shift();
    }

    // Heat cools off exponentially
    if (this.heat > 0.1) this.heat *= 0.985;
    else this.heat = 0;

    let hasActiveCraters = false;
    for (let i = this.craters.length - 1; i >= 0; i--) {
        this.craters[i].update();
        if (this.craters[i].isDead()){
          this.craters.splice(i, 1);
          num_craters-=1
        }
        else hasActiveCraters = true;
    }

    // PERFORMANCE: redrawing glowing craters into the 2D texture was the single most
    // expensive thing per frame, so it is throttled to every CRATER_REDRAW_INTERVAL frames.
    let redrawDue = !hasActiveCraters || (frameCount + this.texPhase) % CRATER_REDRAW_INTERVAL === 0;
    if ((this.textureNeedsUpdate && redrawDue) || (this.craters.length === 0 && frameCount === 1)) {
        this.tex.clear();
        this.tex.image(this.baseTex, 0, 0); 
        
        if (hasActiveCraters) {
            // Glow: orange rim + yellow-white core, added on top (ADD blending) so
            // overlapping hot craters brighten instead of hiding each other
            this.tex.blendMode(ADD);
            this.tex.noStroke();
            this.tex.colorMode(RGB, 255);
            
            for (let c of this.craters) {
                let px = c.u * this.texWidth;
                let py = c.v * this.texHeight;
                let alpha = constrain(map(c.life, 0, c.maxLife, 0, 255), 0, 255);
                
                let seamOffsets = [0, -this.texWidth, this.texWidth];
                let sx = this.poleStretch(c.v);
                for(let offsetX of seamOffsets) {
                    let drawX = px + offsetX;
                    this.tex.fill(255, 60, 0, alpha * 0.8);
                    this.drawJaggedShape(this.tex, drawX, py, c.size * 1.2, c.offsets, sx);
                    this.tex.fill(255, 200, 100, alpha);
                    this.drawJaggedShape(this.tex, drawX, py, c.size * 0.6, c.offsets, sx);
                }
            }
            this.tex.blendMode(BLEND); 
        }
        this.textureNeedsUpdate = hasActiveCraters;
    }
  }

  // Perfectly elastic bounce off the box walls; a hard bounce heats the body up
  checkEdges(bSize) {
    let halfBox = bSize / 2;
    let heatGain = 0;

    if (this.pos.x > halfBox - this.r) { this.pos.x = halfBox - this.r; heatGain = abs(this.vel.x); this.vel.x *= -1; }
    else if (this.pos.x < -halfBox + this.r) { this.pos.x = -halfBox + this.r; heatGain = abs(this.vel.x); this.vel.x *= -1; }
    
    if (this.pos.y > halfBox - this.r) { this.pos.y = halfBox - this.r; heatGain = abs(this.vel.y); this.vel.y *= -1; }
    else if (this.pos.y < -halfBox + this.r) { this.pos.y = -halfBox + this.r; heatGain = abs(this.vel.y); this.vel.y *= -1; }
    
    if (this.pos.z > halfBox - this.r) { this.pos.z = halfBox - this.r; heatGain = abs(this.vel.z); this.vel.z *= -1; }
    else if (this.pos.z < -halfBox + this.r) { this.pos.z = -halfBox + this.r; heatGain = abs(this.vel.z); this.vel.z *= -1; }

    if (heatGain > 0) this.heat = constrain(this.heat + (heatGain * 5), 0, 255);
  }

  // The textured, spinning sphere (stars also glow with their own light)
  renderSolid() {
    push();
    translate(this.pos.x, this.pos.y, this.pos.z);
    rotate(this.spinAngle, this.spinAxis);
    noStroke();
    if (this.type === 'sun') emissiveMaterial(this.glowColor[0], this.glowColor[1], this.glowColor[2]);
    texture(this.tex);
    sphere(this.r, 24, 24);
    pop();
  }

  // Transparent shells drawn after all solid objects (back to front, see view.js):
  //   1. a heat glow just above the surface after impacts
  //   2. a two-layer atmosphere tinted by biome (stars get a corona); it swells and
  //      shifts toward orange while the body is hot
  renderAtmosphere() {
    if (this.heat > 1) {
      push();
      translate(this.pos.x, this.pos.y, this.pos.z);
      noStroke();
      fill(255, map(this.heat, 0, 255, 150, 50), 0, this.heat * 0.35); 
      sphere(this.r * 1.05, 16, 16);
      pop();
    }

    if (this.type === 'moon' || this.biome === 'venus') return; // airless / clouds are the surface

    push();
    translate(this.pos.x, this.pos.y, this.pos.z);
    noStroke();
    
    let heatExpansion = map(this.heat, 0, 255, 0, this.r * 0.5);
    let innerR = (this.type === 'sun' ? this.r * 1.3 : this.r * 1.1) + heatExpansion;
    let outerR = (this.type === 'sun' ? this.r * 1.6 : this.r * 1.25) + heatExpansion;
    let baseR, baseG, baseB, baseAlpha;

    if (this.type === 'sun') {
      colorMode(HSB, 360, 100, 100, 100);
      baseR = this.sunHue; baseG = this.sunSat; baseB = 100; baseAlpha = 30;
      colorMode(RGB, 255);
    } else if (this.type === 'gas_giant') {
      baseR = 255; baseG = 255; baseB = 255; baseAlpha = 20;
    } else if (this.type === 'terrestrial') {
      if (this.biome === 'earth') { baseR=80; baseG=150; baseB=255; baseAlpha=35; }
      else if (this.biome === 'mars') { baseR=200; baseG=100; baseB=50; baseAlpha=15; }
      else if (this.biome === 'ice') { baseR=200; baseG=230; baseB=255; baseAlpha=25; }
      else if (this.biome === 'exotic') { baseR=150; baseG=50; baseB=255; baseAlpha=30; }
    }

    if (this.type !== 'sun' && this.heat > 0) {
      let heatFactor = this.heat / 255;
      baseR = lerp(baseR, 255, heatFactor);
      baseG = lerp(baseG, 100, heatFactor);
      baseB = lerp(baseB, 0, heatFactor);
      baseAlpha = lerp(baseAlpha, 80, heatFactor); 
    }

    if (this.type === 'sun') colorMode(HSB, 360, 100, 100, 100);
    fill(baseR, baseG, baseB, baseAlpha * 1.5);
    sphere(innerR, 16, 16);
    fill(baseR, baseG, baseB, baseAlpha * 0.5);
    sphere(outerR, 16, 16);
    if (this.type === 'sun') colorMode(RGB, 255);
    pop();
  }
}

// ==========================================
// GOAL HOLE (on the back wall)
// ==========================================
var HOLE_RADIUS = 70;        // capture radius on the back wall (tuned with /playtest bots)
var HOLE_MASS = 12;          // weak gravity at the mouth so near-misses can still fall in
var HOLE_PULL_RANGE = 180;   // the hole only pulls bodies closer than this

// Each goal sits in the middle of one wall of the box.
// face = { axis: 'x' | 'y' | 'z', sign: -1 | +1 }  e.g. {axis:'z', sign:-1} is the back wall.
class Hole extends Entity {
  constructor(face, boxSize, r, team = 0, color = [150, 120, 255]) {
    let hs = boxSize / 2 - 1;
    super(face.axis === 'x' ? face.sign * hs : 0,
          face.axis === 'y' ? face.sign * hs : 0,
          face.axis === 'z' ? face.sign * hs : 0, Infinity);
    this.face = face;
    this.r = r;
    this.team = team;
    this.color = color;
    this.flash = 0; // brightens briefly whenever a planet is captured
    // unit vector pointing from the wall into the box (used for the goal light)
    this.inward = createVector(0, 0, 0);
    this.inward[face.axis] = -face.sign;
  }

  // A body is captured when it touches this goal's wall inside the ring.
  checkCapture(b, boxSize) {
    let a = this.face.axis;
    if (b.pos[a] * this.face.sign + b.r < boxSize / 2 - 5) return false; // not touching this wall
    let [u, v] = ['x', 'y', 'z'].filter(k => k !== a); // the two axes lying in the wall
    return dist(b.pos[u], b.pos[v], this.pos[u], this.pos[v]) < this.r;
  }

  // INTERACTION: short-range gravity of the hole, softened like every other force in the game.
  applyPull(body, G) {
    let distVec = p5.Vector.sub(this.pos, body.pos);
    let distSq = distVec.magSq();
    if (distSq > HOLE_PULL_RANGE * HOLE_PULL_RANGE) return;
    let strength = (G * body.mass * HOLE_MASS) / max(distSq, 100);
    body.applyForce(distVec.setMag(strength));
  }

  render() {
    if (this.flash > 0) this.flash *= 0.95;
    let [cr, cg, cb] = this.color;
    push();
    translate(this.pos.x, this.pos.y, this.pos.z);
    // The rings are modelled in the XY plane; turn them to lie flat on this goal's wall
    if (this.face.axis === 'x') rotateY(HALF_PI);
    if (this.face.axis === 'y') rotateX(HALF_PI);
    noStroke();
    fill(0);
    plane(this.r * 1.8);
    strokeWeight(1 + this.flash * 2);
    noFill();
    push();
    rotateZ(frameCount * 0.05);
    stroke(cr, cg, cb, 170 + this.flash * 85);
    torus(this.r, 2, 16, 3);
    pop();
    push();
    rotateZ(-frameCount * 0.03);
    stroke(lerp(cr, 255, 0.4), lerp(cg, 255, 0.4), lerp(cb, 255, 0.4), 150 + this.flash * 105);
    torus(this.r * 0.8, 1, 12, 3);
    pop();
    // faint outer ring showing how far the hole's pull reaches
    stroke(cr, cg, cb, 25 + this.flash * 60);
    ellipse(0, 0, HOLE_PULL_RANGE * 2, HOLE_PULL_RANGE * 2, 48);
    pop();
  }
}

// ==========================================
// GRAVITY WELL (the "attractor" the ship fires)
// ==========================================
// Life cycle:  FLYING  -> drag slows it down; it has no gravity yet (so it can't
//                         yank the ship that just fired it)
//              DEPLOYED -> stops where it came to rest (or where it hit a wall) and
//                         pulls planets AND the ship for WELL_LIFETIME frames.
class Attractor extends Entity {
  constructor(x, y, z, vel, color = [0, 255, 255]) {
    super(x, y, z, WELL_MASS);
    this.color = color;
    this.owner = null; // the ship that fired it (for the per-ship well limit)
    this.vel = vel;
    this.deployed = false;
    this.timer = WELL_LIFETIME;
    this.isDead = false;
  }

  update(boxSize = 1200) {
    if (!this.deployed) {
      this.vel.mult(WELL_DRAG);
      let next = p5.Vector.add(this.pos, this.vel);
      // Stop at a wall instead of flying out of the play area
      let clip = clipToBox(this.pos, next, boxSize / 2);
      this.pos = clip.point;
      if (clip.hitWall || this.vel.mag() < 0.3) {
        this.deployed = true;
        this.vel.mult(0);
      }
      return;
    }
    this.timer--;
    if (this.timer <= 0) this.isDead = true;
  }

  // Newtonian pull with the same softening (min distance 10) used everywhere else
  applyGravity(body, G) {
    if (!this.deployed) return;
    let distVec = p5.Vector.sub(this.pos, body.pos);
    let distSq = distVec.magSq();
    let strength = (G * body.mass * this.mass) / max(distSq, 100);
    body.applyForce(distVec.setMag(strength));
  }

  render() {
    push();
    translate(this.pos.x, this.pos.y, this.pos.z);
    noFill();
    if (!this.deployed) {
      // small bright projectile while in flight
      stroke(this.color[0], this.color[1], this.color[2], 220);
      strokeWeight(2);
      sphere(1.5, 4, 2);
    } else {
      // Pulsing cyan crystal, fading out over its last second. Big enough
      // (radius ~6) to actually see from across the box.
      let fade = constrain(this.timer / 60, 0, 1);
      let pulse = 1 + 0.15 * sin(frameCount * 0.3);
      rotateX(frameCount * 0.05);
      rotateY(frameCount * 0.07);
      stroke(this.color[0], this.color[1], this.color[2], 230 * fade);
      strokeWeight(1.5);
      sphere(6 * pulse, 4, 2);
      stroke(this.color[0], this.color[1], this.color[2], 50 * fade);
      sphere(18, 8, 6); // faint shell hinting at the pull
    }
    pop();
  }
}
