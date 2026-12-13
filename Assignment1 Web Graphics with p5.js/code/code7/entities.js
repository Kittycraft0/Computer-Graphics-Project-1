// 9/18/2026 (multiplayer update 12/12/2026)

class Quaternion {
    constructor(w = 1, x = 0, y = 0, z = 0) {
        this.w = w; this.x = x; this.y = y; this.z = z;
    }
    mult(q) {
        return new Quaternion(
            this.w * q.w - this.x * q.x - this.y * q.y - this.z * q.z,
            this.w * q.x + this.x * q.w + this.y * q.z - this.z * q.y,
            this.w * q.y - this.x * q.z + this.y * q.w + this.z * q.x,
            this.w * q.z + this.x * q.y - this.y * q.x + this.z * q.w
        );
    }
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
    toAxisAngle() {
        let angle = 2 * acos(this.w);
        let s = sqrt(1 - this.w*this.w);
        if (s < 0.001) { return { axis: createVector(1, 0, 0), angle: 0 }; }
        return { axis: createVector(this.x/s, this.y/s, this.z/s), angle: angle };
    }
}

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

    update(bSize) {
        // Handle Thruster Particle Logic
        for (let i = this.exhaust.length - 1; i >= 0; i--) {
            this.exhaust[i].update();
            if (this.exhaust[i].life <= 0) this.exhaust.splice(i, 1);
        }

        if (this.activeThrust) {
            // Emits particles in the exact opposite direction of the ship's thrust movement
            let exhaustDir = this.activeThrust.copy().mult(-1);
            let spawnPos = p5.Vector.add(this.pos,this.vel, p5.Vector.mult(exhaustDir, this.radius * 1.5));
            
            for (let i = 0; i < (this.boosting ? 5 : 2); i++) { // denser exhaust while boosting
                let scatter = p5.Vector.random3D().mult(0.5*THRUSTER_PARTICLE_VEL_SCALE);
                let pVel = p5.Vector.add(this.vel.copy(), p5.Vector.mult(exhaustDir, random(2, 5)*THRUSTER_PARTICLE_VEL_SCALE)).add(scatter);
                this.exhaust.push(new ThrusterParticle(spawnPos.x, spawnPos.y, spawnPos.z, pVel, this.color));
            }
        }

        // Apply Flight Dynamics
        this.angularVel.mult(this.angularDrag);
        if (this.angularVel.x !== 0) {
            let qPitch = Quaternion.fromAxisAngle(createVector(1, 0, 0), this.angularVel.x);
            this.orientation = this.orientation.mult(qPitch).normalize();
        }
        if (this.angularVel.y !== 0) {
            let qYaw = Quaternion.fromAxisAngle(createVector(0, 1, 0), this.angularVel.y);
            this.orientation = this.orientation.mult(qYaw).normalize();
        }

        this.vel.mult(this.drag);
        this.vel.add(this.acc);
        this.pos.add(this.vel);
        this.acc.mult(0);

        let halfBox = bSize / 2;
        if (this.pos.x > halfBox - this.radius) { this.pos.x = halfBox - this.radius; this.vel.x *= -0.8; }
        if (this.pos.x < -halfBox + this.radius) { this.pos.x = -halfBox + this.radius; this.vel.x *= -0.8; }
        if (this.pos.y > halfBox - this.radius) { this.pos.y = halfBox - this.radius; this.vel.y *= -0.8; }
        if (this.pos.y < -halfBox + this.radius) { this.pos.y = -halfBox + this.radius; this.vel.y *= -0.8; }
        if (this.pos.z > halfBox - this.radius) { this.pos.z = halfBox - this.radius; this.vel.z *= -0.8; }
        if (this.pos.z < -halfBox + this.radius) { this.pos.z = -halfBox + this.radius; this.vel.z *= -0.8; }
    }

    render() {
        push();
        translate(this.pos.x, this.pos.y, this.pos.z);
        
        let axisAngle = this.orientation.toAxisAngle();
        if (axisAngle.angle !== 0) {
            rotate(axisAngle.angle, axisAngle.axis);
        }

        noStroke();
        fill(200, 200, 220);
        push();
        rotateX(-PI/2); 
        cone(this.radius, this.radius * 2.5);
        pop();

        push();
        translate(0, 0, this.radius * 1.25);
        fill(this.color[0], this.color[1], this.color[2]); // engine block in team colour
        box(this.radius * 1.2);
        pop();
        
        pop();
    }
}


// ==========================================
// THRUSTER PARTICLE CLASS 
// ==========================================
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

class Particle {
    constructor(x, y, z, vel) {
        this.pos = createVector(x, y, z);
        this.vel = vel;
        this.acc = createVector(0, 0, 0);
        this.life = random(10, 30);
        this.maxLife = this.life;
        this.size = random(1, 3);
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
        fill(255, map(this.life, 0, this.maxLife, 50, 255), 0, alpha);
        box(this.size); 
        pop();
    }
}
var CRATER_LIMIT = 200;
var CRATER_REDRAW_INTERVAL = 4;
var num_craters = 0;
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

class CelestialBody extends Entity {
  constructor(x, y, z, m) {
    super(x, y, z, m);
    
    this.r = Math.cbrt(this.mass) * 12; 
    this.vel = p5.Vector.random3D().mult(random(0.1, 0.8));
    this.heat = 0; 
    
    this.spinAxis = p5.Vector.random3D();
    this.spinAngle = random(TWO_PI);
    this.spinRate = random(0.01, 0.04);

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
    
    this.baseTex = createGraphics(this.texWidth, this.texHeight);
    this.generateBaseTexture();
    this.tex = createGraphics(this.texWidth, this.texHeight);
  }

  generateBaseTexture() {
    this.baseTex.colorMode(HSB, 360, 100, 100, 100);
    this.baseTex.noStroke();
    let bx = random(1000); let by = random(1000);

    if (this.type === 'sun') {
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
  }

  drawJaggedShape(gfx, cx, cy, radius, offsets) {
    gfx.beginShape();
    let idx = 0;
    for (let a = 0; a < TWO_PI; a += PI / 4) {
      let r = radius * offsets[idx];
      gfx.vertex(cx + cos(a) * r, cy + sin(a) * r);
      idx++;
    }
    gfx.endShape(CLOSE);
  }

  applyImpact(worldNormal, deltaV) {
    this.heat = constrain(this.heat + deltaV * 40, 0, 255);
    if (this.type === 'gas_giant' || this.type === 'sun') return;

    let localNormal = rotateAroundAxis(worldNormal, this.spinAxis, -this.spinAngle);
    let u = 0.5 - (atan2(localNormal.z, localNormal.x) / TWO_PI);
    let v = 0.5 + (asin(constrain(localNormal.y, -1, 1)) / PI);
    let craterSize = constrain(deltaV * 8, 5, 30); 
    let initialLife = map(craterSize, 5, 30, 300, 800); 

    let offsets = [];
    for (let a = 0; a < TWO_PI; a += PI / 4) offsets.push(random(0.7, 1.3));

    this.baseTex.blendMode(BLEND);
    this.baseTex.noStroke();
    this.baseTex.colorMode(RGB, 255);
    
    let seamOffsets = [0, -this.texWidth, this.texWidth];
    for(let offsetX of seamOffsets) {
        let drawX = (u * this.texWidth) + offsetX;
        let py = v * this.texHeight;
        this.baseTex.fill(15, 10, 10, 180); 
        this.drawJaggedShape(this.baseTex, drawX, py, craterSize * 1.5, offsets);
        this.baseTex.fill(5, 5, 5, 220); 
        this.drawJaggedShape(this.baseTex, drawX, py, craterSize * 0.8, offsets);
    }

    if(num_craters<CRATER_LIMIT){
      num_craters+=1;
      this.craters.push(new Crater(u, v, craterSize, initialLife, offsets));
      this.textureNeedsUpdate = true;
    }
       
  }

  update() {
    this.vel.add(this.acc);
    this.pos.add(this.vel);
    this.acc.mult(0);
    this.spinAngle += this.spinRate;
    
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
            this.tex.blendMode(ADD); 
            this.tex.noStroke();
            this.tex.colorMode(RGB, 255);
            
            for (let c of this.craters) {
                let px = c.u * this.texWidth;
                let py = c.v * this.texHeight;
                let alpha = constrain(map(c.life, 0, c.maxLife, 0, 255), 0, 255);
                
                let seamOffsets = [0, -this.texWidth, this.texWidth];
                for(let offsetX of seamOffsets) {
                    let drawX = px + offsetX;
                    this.tex.fill(255, 60, 0, alpha * 0.8);
                    this.drawJaggedShape(this.tex, drawX, py, c.size * 1.2, c.offsets);
                    this.tex.fill(255, 200, 100, alpha);
                    this.drawJaggedShape(this.tex, drawX, py, c.size * 0.6, c.offsets);
                }
            }
            this.tex.blendMode(BLEND); 
        }
        this.textureNeedsUpdate = hasActiveCraters;
    }
  }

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

  renderSolid() {
    push();
    translate(this.pos.x, this.pos.y, this.pos.z);
    rotate(this.spinAngle, this.spinAxis);
    noStroke();
    if (this.type === 'sun') emissiveMaterial(this.tex.get(128,64)); 
    texture(this.tex);
    sphere(this.r, 24, 24);
    pop();
  }

  renderAtmosphere() {
    if (this.heat > 1) {
      push();
      translate(this.pos.x, this.pos.y, this.pos.z);
      noStroke();
      fill(255, map(this.heat, 0, 255, 150, 50), 0, this.heat * 0.35); 
      sphere(this.r * 1.05, 16, 16);
      pop();
    }

    if (this.type === 'moon' || this.biome === 'venus') return; 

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
