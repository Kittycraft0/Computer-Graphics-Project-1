// 12/12/2026
// ==========================================
// CORE SIMULATION CLASS
// ==========================================
// Owns every object in the world, runs the N-body physics each frame, handles
// scoring / the round timer, and draws the 3D scene plus the 2D HUD.

var ROUND_SECONDS = 180;     // length of one round
var WELL_COOLDOWN = 40;      // frames between shots
var WELL_MAX_ACTIVE = 2;     // at most this many wells in the world at once (stops spam-to-win)

class Simulation {
  constructor(boxSize, initialBodies) {
    this.boxSize = boxSize;
    this.G = 5.0;
    this.score = 0;
    num_craters = 0; // global crater budget resets with the world

    // --- Game loop state ---
    this.timeLeft = ROUND_SECONDS * 60; // in frames
    this.gameOver = false;
    this.fireCooldown = 0;
    this.popups = []; // short floating messages ("Gas giant sunk!")
    this.initialBodies = initialBodies;

    this.shake = 0;

    this.bodies = [];
    this.attractors = [];
    this.particles = [];

    this.hole = new Hole(0, 0, -this.boxSize / 2 + 1, HOLE_RADIUS);
    this.ship = new Ship(0, 0, 0);
    this.hud = createGraphics(windowWidth, windowHeight);
    this.camBasis = null; // camera vectors saved each frame for projecting 3D points onto the HUD

    for (let i = 0; i < initialBodies; i++) {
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

  resizeHUD() {
    this.hud = createGraphics(windowWidth, windowHeight);
  }

  // ---------- Firing ----------
  canFire() {
    return !this.gameOver && this.fireCooldown <= 0 && this.attractors.length < WELL_MAX_ACTIVE;
  }

  // INTERACTION: called by the spacebar (see sketch.js)
  fireAttractor() {
    if (!this.canFire()) return;
    this.attractors.push(this.ship.fire());
    this.fireCooldown = WELL_COOLDOWN;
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
    if (this.fireCooldown > 0) this.fireCooldown--;

    this.ship.handleInput();
    this.ship.update(this.boxSize);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      this.particles[i].update();
      if (this.particles[i].isDead) this.particles.splice(i, 1);
    }
    if (this.particles.length > 150) {
        this.particles.splice(0, this.particles.length - 150);
    }

    // INTERACTION: deployed gravity wells pull every planet and the ship
    for (let i = this.attractors.length - 1; i >= 0; i--) {
      let a = this.attractors[i];
      a.update(this.boxSize);
      if (a.isDead) {
        this.attractors.splice(i, 1);
        continue;
      }
      for (let b of this.bodies) {
        a.applyGravity(b, this.G);
      }
      a.applyGravity(this.ship, this.G);
    }

    // INTERACTION: the goal hole has a weak short-range pull
    for (let b of this.bodies) this.hole.applyPull(b, this.G);

    for (let i = 0; i < this.bodies.length; i++) {
      let b1 = this.bodies[i];

      // --- Ship vs planet: push apart, then bounce (restitution 0.8) ---
      let shipDistVec = p5.Vector.sub(b1.pos, this.ship.pos);
      let shipDist = shipDistVec.mag();
      let shipMinDist = b1.r + this.ship.radius;

      if (shipDist < shipMinDist && shipDist > 0) {
          let overlap = shipMinDist - shipDist;
          let normal = shipDistVec.copy().normalize();

          // heavier object moves less when separating
          let totalMass = this.ship.mass + b1.mass;
          let shipRatio = b1.mass / totalMass;
          let b1Ratio = this.ship.mass / totalMass;

          this.ship.pos.sub(normal.copy().mult(overlap * shipRatio));
          b1.pos.add(normal.copy().mult(overlap * b1Ratio));

          let relativeVel = p5.Vector.sub(b1.vel, this.ship.vel);
          let velAlongNormal = relativeVel.dot(normal);

          if (velAlongNormal < 0) {
              let impulse = -1.8 * velAlongNormal;
              impulse /= (1 / this.ship.mass + 1 / b1.mass);
              let impulseVec = normal.copy().mult(impulse);

              this.ship.vel.sub(p5.Vector.div(impulseVec, this.ship.mass));
              b1.vel.add(p5.Vector.div(impulseVec, b1.mass));

              this.shake = min(this.shake + impulse * 2.0, 25);
          }
      }

      // --- Ship <-> planet gravity (Newton's third law: equal and opposite) ---
      let sdistVec = p5.Vector.sub(this.ship.pos, b1.pos);
      let sdistSq = sdistVec.magSq();
      let sdistForGravity = max(sdistSq, 100); // softening: never closer than 10 units
      let sstrength = (this.G * b1.mass * this.ship.mass) / sdistForGravity;
      let sforce = sdistVec.copy().setMag(sstrength);

      b1.applyForce(sforce);
      this.ship.applyForce(sforce.copy().mult(-1));

      // --- Planet <-> planet gravity and elastic collisions ---
      for (let j = i + 1; j < this.bodies.length; j++) {
        let b2 = this.bodies[j];

        let distVec = p5.Vector.sub(b2.pos, b1.pos);
        let distSq = distVec.magSq();
        let d = sqrt(distSq);

        let distForGravity = max(distSq, 100);
        let strength = (this.G * b1.mass * b2.mass) / distForGravity;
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

          let relativeVel = p5.Vector.sub(b2.vel, b1.vel);
          let velAlongNormal = relativeVel.dot(normal);

          if (velAlongNormal < 0) {
            // Perfectly elastic impulse (coefficient 2.0 = 1 + restitution of 1)
            let impulse = -2.0 * velAlongNormal;
            impulse /= (1 / b1.mass + 1 / b2.mass);
            let impulseVec = normal.copy().mult(impulse);

            // lighter body gets the bigger velocity change -> bigger crater / more heat
            let deltaV1 = impulse / b1.mass;
            let deltaV2 = impulse / b2.mass;

            b1.applyImpact(normal.copy().mult(-1), deltaV1);
            b2.applyImpact(normal.copy(), deltaV2);

            b1.vel.sub(p5.Vector.div(impulseVec, b1.mass));
            b2.vel.add(p5.Vector.div(impulseVec, b2.mass));

            // Ejecta particles spray from the contact point
            let contactPoint = p5.Vector.lerp(b1.pos, b2.pos, b1.r / (b1.r + b2.r));
            let numParticles = constrain(floor(impulse * 1.5), 2, 15);
            for(let p = 0; p < numParticles; p++) {
                let scatter = p5.Vector.random3D().mult(random(1, 4));
                let pVel = p5.Vector.add(normal.copy().mult(random(-2, 2)), scatter);
                this.particles.push(new Particle(contactPoint.x, contactPoint.y, contactPoint.z, pVel));
            }

            this.shake = min(this.shake + impulse * 0.4, 25);
          }
        }
      }
    }

    // --- Integrate planets, check for captures, bounce off walls ---
    for (let i = this.bodies.length - 1; i >= 0; i--) {
      let b = this.bodies[i];
      b.update();
      if (this.hole.checkCapture(b, this.boxSize)) {
        this.bodies.splice(i, 1);
        this.score++;
        this.hole.flash = 1;
        this.popups.push({ text: `${this.typeName(b)} sunk!`, life: 120, max: 120 });
        this.shake = min(this.shake + 5, 15);
        continue;
      }
      b.checkEdges(this.boxSize);
    }
  }

  typeName(b) {
    if (b.type === 'sun') return 'Star';
    if (b.type === 'gas_giant') return 'Gas giant';
    if (b.type === 'moon') return 'Moon';
    return b.biome.charAt(0).toUpperCase() + b.biome.slice(1) + ' planet';
  }

  // ---------- Rendering ----------
  render() {
    let worldFwd = this.ship.forward();
    let worldUp = this.ship.orientation.rotateVector(createVector(0, 1, 0));
    let worldCamPos, lookAtTarget;

    if (firstPerson) {
        worldCamPos = p5.Vector.add(this.ship.pos, p5.Vector.mult(worldFwd, this.ship.radius));
        lookAtTarget = p5.Vector.add(worldCamPos, worldFwd);
    } else {
        // chase camera: behind and slightly above the ship, in the ship's own frame
        let camDist = 80 * PLAYER_SCALE;
        let camHeight = 25 * PLAYER_SCALE;
        let worldCamOffset = this.ship.orientation.rotateVector(createVector(0, -camHeight, camDist));
        worldCamPos = p5.Vector.add(this.ship.pos, worldCamOffset);
        lookAtTarget = this.ship.pos.copy();
    }

    if (enableCameraShake && this.shake > 0.5) {
      worldCamPos.add(p5.Vector.random3D().mult(this.shake));
    }
    if (this.shake > 0) this.shake *= 0.9;

    camera(
        worldCamPos.x, worldCamPos.y, worldCamPos.z,
        lookAtTarget.x, lookAtTarget.y, lookAtTarget.z,
        worldUp.x, worldUp.y, worldUp.z
    );
    perspective(PI / 3, width / height, 1, 10000);

    // Save the camera basis so the HUD can project world points to the screen.
    // (Same convention p5 uses: right = forward x up, and "up" points DOWN the screen.)
    let F = p5.Vector.sub(lookAtTarget, worldCamPos).normalize();
    let Rt = F.copy().cross(worldUp).normalize();
    let U = Rt.copy().cross(F).normalize();
    this.camBasis = { eye: worldCamPos.copy(), F, R: Rt, U };

    ambientLight(25);
    let lightCount = 0;
    for (let b of this.bodies) {
      if (b.type === 'sun' && lightCount < 3) {
        colorMode(HSB, 360, 100, 100);
        pointLight(b.sunHue, b.sunSat, 100, b.pos.x, b.pos.y, b.pos.z);
        colorMode(RGB, 255);
        lightCount++;
      }
    }
    if (lightCount === 0) {
      directionalLight(220, 215, 210, 1, 0.5, -1);
    }
    pointLight(150, 50, 255, this.hole.pos.x, this.hole.pos.y, this.hole.pos.z + 50);

    this.drawWireframeBox();
    this.hole.render();

    if (!firstPerson) {
        this.ship.render();
    }

    for (let b of this.bodies) b.renderSolid();
    for (let a of this.attractors) a.render();
    if (!this.gameOver) this.drawReticle();

    drawingContext.depthMask(false);
    noLights();

    blendMode(ADD);
    for (let p of this.particles) p.render();
    for (let p of this.ship.exhaust) p.render(); // ship thruster exhaust
    blendMode(BLEND);

    // Atmospheres are transparent, so draw them back-to-front
    let camPos = worldCamPos;
    let sortedBodies = [...this.bodies].sort((a, b) => {
        return p5.Vector.dist(camPos, b.pos) - p5.Vector.dist(camPos, a.pos);
    });
    for (let b of sortedBodies) b.renderAtmosphere();
    drawingContext.depthMask(true);

    this.drawHUD();
  }

  // Aiming reticle: a marker at the exact spot the next well will deploy,
  // joined to the ship's nose by a faint guide line.
  drawReticle() {
    let stop = this.ship.predictWellStop(this.boxSize);
    let ready = this.canFire();
    push();
    stroke(0, 255, 255, ready ? 90 : 30);
    strokeWeight(1);
    line(this.ship.pos.x, this.ship.pos.y, this.ship.pos.z, stop.x, stop.y, stop.z);
    translate(stop.x, stop.y, stop.z);
    noFill();
    stroke(0, 255, 255, ready ? 200 : 60);
    strokeWeight(1.5);
    rotateX(frameCount * 0.02);
    rotateY(frameCount * 0.03);
    box(8);
    pop();
  }

  // Faint outline of the play area (p5 draws only the 12 edges of a stroked box)
  drawWireframeBox() {
    push();
    stroke(80, 100, 150, 60);
    strokeWeight(1);
    noFill();
    box(this.boxSize);
    pop();
  }

  // Projects a world point to HUD pixel coordinates.
  // Returns null if the point is behind the camera.
  projectToScreen(p) {
    if (!this.camBasis) return null;
    let { eye, F, R, U } = this.camBasis;
    let v = p5.Vector.sub(p, eye);
    let depth = v.dot(F);
    if (depth <= 0.01) return null;
    let d = (height / 2) / tan(PI / 6); // matches perspective(PI / 3, ...)
    return { x: width / 2 + d * v.dot(R) / depth, y: height / 2 + d * v.dot(U) / depth };
  }

  // ---------- 2D overlay ----------
  drawHUD() {
    let h = this.hud;
    h.clear();
    h.noStroke();

    // Score + timer (top left)
    let secs = max(0, ceil(this.timeLeft / 60));
    h.fill(255);
    h.textAlign(LEFT, TOP);
    h.textStyle(BOLD); h.textSize(22);
    h.text(`Sunk: ${this.score} / ${this.initialBodies}`, 20, 18);
    h.textSize(18);
    h.fill(secs <= 20 ? color(255, 120, 90) : color(255));
    h.text(`Time  ${floor(secs / 60)}:${nf(secs % 60, 2)}`, 20, 48);

    // Gravity well charges (one pip per available well) + cooldown bar
    h.textStyle(NORMAL); h.textSize(14); h.fill(180, 230, 255);
    h.text('Wells', 20, 78);
    for (let i = 0; i < WELL_MAX_ACTIVE; i++) {
      let free = i < WELL_MAX_ACTIVE - this.attractors.length;
      h.fill(free ? color(0, 255, 255) : color(0, 255, 255, 40));
      h.circle(75 + i * 18, 86, 12);
    }
    h.fill(0, 255, 255, 40); h.rect(20, 100, 100, 4);
    h.fill(0, 255, 255); h.rect(20, 100, 100 * (1 - this.fireCooldown / WELL_COOLDOWN), 4);
    if (this.ship.boosting) { h.fill(255, 200, 80); h.text('BOOST', 20, 110); }

    // Controls (top right)
    h.textAlign(RIGHT, TOP); h.fill(200); h.textSize(13);
    h.text('Turn: Arrows   Move: W S A D E Q   Boost: Shift', width - 20, 18);
    h.text('Fire gravity well: Space   Restart: R', width - 20, 36);
    h.fill(150);
    h.text('Wells stop at the cyan marker, then pull planets (and you).', width - 20, 58);
    h.text('Drop them so planets fall into the ringed hole on the back wall.', width - 20, 74);

    this.drawGoalMarker(h);

    // Floating messages
    h.textAlign(CENTER, CENTER); h.textStyle(BOLD);
    this.popups.forEach((p, i) => {
      let a = 255 * p.life / p.max;
      h.fill(150, 255, 200, a); h.textSize(26);
      h.text(p.text, width / 2, height * 0.25 - i * 32 - (p.max - p.life) * 0.3);
    });

    if (debug) this.drawDebug(h);

    if (this.gameOver) {
      h.fill(0, 0, 0, 160); h.rect(0, 0, width, height);
      h.fill(255); h.textAlign(CENTER, CENTER); h.textStyle(BOLD); h.textSize(48);
      h.text(this.bodies.length === 0 ? 'System cleared!' : "Time's up!", width / 2, height / 2 - 50);
      h.textSize(28);
      h.text(`You sank ${this.score} planet${this.score === 1 ? '' : 's'}`, width / 2, height / 2 + 10);
      h.textStyle(NORMAL); h.textSize(18); h.fill(200);
      h.text('Press R to play again', width / 2, height / 2 + 55);
    }
    h.textAlign(LEFT, BASELINE);

    // Draw the HUD as a flat overlay. Depth testing is switched off so 3D objects
    // close to the camera (like the ship) can't hide the text.
    push();
    resetMatrix();
    camera(0, 0, (height / 2.0) / tan(PI * 30.0 / 180.0), 0, 0, 0, 0, 1, 0);
    drawingContext.disable(drawingContext.DEPTH_TEST);
    noLights(); imageMode(CENTER); image(this.hud, 0, 0);
    drawingContext.enable(drawingContext.DEPTH_TEST);
    pop();
  }

  // Brackets the goal when it's on screen; otherwise an arrow on the screen edge
  // points toward it, so the player never loses track of where to send planets.
  drawGoalMarker(h) {
    let s = this.projectToScreen(this.hole.pos);
    let margin = 40;
    let onScreen = s && s.x > margin && s.x < width - margin && s.y > margin && s.y < height - margin;
    h.push();
    if (onScreen) {
      h.noFill(); h.stroke(200, 140, 255, 200); h.strokeWeight(2);
      let r = 16;
      for (let k = 0; k < 4; k++) { // four corner brackets
        let sx = k % 2 ? 1 : -1, sy = k < 2 ? 1 : -1;
        h.line(s.x + sx * r, s.y + sy * r, s.x + sx * (r - 7), s.y + sy * r);
        h.line(s.x + sx * r, s.y + sy * r, s.x + sx * r, s.y + sy * (r - 7));
      }
      h.noStroke(); h.fill(200, 140, 255); h.textAlign(CENTER, TOP); h.textSize(12);
      h.text('GOAL', s.x, s.y + r + 4);
    } else {
      // Direction of the goal in screen space (works even when it is behind us)
      let { eye, R, U } = this.camBasis;
      let v = p5.Vector.sub(this.hole.pos, eye);
      let ang = atan2(v.dot(U), v.dot(R));
      let cx = width / 2, cy = height / 2;
      let rx = width / 2 - margin, ry = height / 2 - margin;
      let k = min(rx / max(abs(cos(ang)), 1e-6), ry / max(abs(sin(ang)), 1e-6));
      h.translate(cx + cos(ang) * k, cy + sin(ang) * k);
      h.rotate(ang);
      h.noStroke(); h.fill(200, 140, 255, 220);
      h.triangle(12, 0, -8, -8, -8, 8);
      h.rotate(-ang);
      h.textAlign(CENTER, CENTER); h.textSize(11);
      h.text('GOAL', -cos(ang) * 22, -sin(ang) * 22);
    }
    h.pop();
  }

  drawDebug(h) {
    let totKE = 0; let totPE = 0;
    for (let i = 0; i < this.bodies.length; i++) {
      let bi = this.bodies[i];
      totKE += 0.5 * bi.mass * bi.vel.magSq();
      for (let j = i + 1; j < this.bodies.length; j++) {
        let bj = this.bodies[j];
        let d = max(10, p5.Vector.dist(bi.pos, bj.pos));
        totPE += -(this.G * bi.mass * bj.mass) / d;
      }
    }
    h.textAlign(LEFT, TOP); h.textStyle(NORMAL); h.textSize(13); h.fill(255, 255, 150);
    h.text(`[debug] fps ${frameRate().toFixed(0)}  KE ${totKE.toFixed(0)}  PE ${totPE.toFixed(0)}  E ${(totKE + totPE).toFixed(0)}`, 20, height - 40);
    h.text(`ship speed ${this.ship.vel.mag().toFixed(2)}  craters ${num_craters}  particles ${this.particles.length}`, 20, height - 22);
  }
}
