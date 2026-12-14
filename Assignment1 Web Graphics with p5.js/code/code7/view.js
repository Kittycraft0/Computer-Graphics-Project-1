// 12/13/2026 (starfield + orbit trails 12/14/2026)
// ==========================================
// VIEW: cameras, 3D scene drawing and the HUD
// ==========================================
// Two camera modes (V toggles):
//   'chase'   - behind whichever ship is focused (your own, or any bot you switch to with [ / ])
//   'outside' - the old "look in from outside the box" orbit view: drag to orbit, scroll to zoom,
//               slowly auto-rotates when you leave the mouse alone
// Keeping drawing here means simulation.js only deals with physics and rules.
//
// Draw order each frame (it matters for transparency in WebGL):
//   1. sky sphere (no depth writes, so it is always "behind everything")
//   2. solid objects with lighting: box edges, goals, ships, planets, wells, reticle, AI plans
//   3. glowing things with additive blending and no depth writes: trails, particles, ship glows
//   4. transparent atmospheres, sorted far -> near
//   5. the 2D HUD on top

var SKY_RADIUS = 9000; // must stay inside the camera's far plane (12000)

class View {
  constructor(sim) {
    this.sim = sim;
    this.mode = sim.playerShip ? 'chase' : 'outside';
    this.focus = sim.playerShip || sim.ships[0];
    this.orbit = { theta: 0.7, phi: 1.15, radius: 2100, idle: 0 };
    this.hud = createGraphics(windowWidth, windowHeight);
    this.camBasis = null; // camera vectors saved each frame for projecting 3D points onto the HUD
    this.showPlans = false; // P key: draw the bots' predicted paths and planned wells
    this.showTrails = View.trailsOn; // T key: orbit trails (remembered between rounds)
    if (!View.sky) View.sky = View.buildSky(); // built once, reused by every game
  }

  // ---------- Background sky ----------
  // Paints an equirectangular (longitude x latitude) image of a faint nebula and ~2500
  // stars, then wraps it on a huge sphere around the camera.
  //  - The nebula is 3D Perlin noise sampled at each pixel's direction on the unit sphere,
  //    so the image has no seam where its left and right edges meet. It is computed at low
  //    resolution and scaled up, which smooths it for free.
  //  - Stars are placed uniformly on the sphere (cos(latitude) uniform), and stretched
  //    sideways near the poles to undo the squeeze the sphere mapping applies there.
  // It is converted to a p5.Image at the end: p5 re-uploads a p5.Graphics texture to the
  // GPU every frame, but uploads an Image only once.
  static buildSky() {
    // 4096 px around: the 60-degree view shows ~1/6 of that across the screen, so a
    // texel stays close to a screen pixel and stars stay sharp points
    let W = 4096, H = 2048;
    let g = createGraphics(W, H);
    g.pixelDensity(1);
    g.background(2, 3, 9);

    let NW = 256, NH = 128;
    let n = createGraphics(NW, NH);
    n.pixelDensity(1);
    n.loadPixels();
    for (let y = 0; y < NH; y++) {
      let lat = (y + 0.5) / NH * PI;
      for (let x = 0; x < NW; x++) {
        let lon = (x + 0.5) / NW * TWO_PI;
        let dx = sin(lat) * cos(lon), dy = cos(lat), dz = sin(lat) * sin(lon);
        let a = pow(noise(dx * 1.6 + 10, dy * 1.6 + 20, dz * 1.6 + 30), 3);  // violet clouds
        let b = pow(noise(dx * 2.4 + 50, dy * 2.4 + 60, dz * 2.4 + 70), 4);  // teal wisps
        let i = 4 * (y * NW + x);
        n.pixels[i] = 2 + 150 * a + 20 * b;
        n.pixels[i + 1] = 3 + 40 * a + 110 * b;
        n.pixels[i + 2] = 9 + 210 * a + 140 * b;
        n.pixels[i + 3] = 255;
      }
    }
    n.updatePixels();
    g.image(n, 0, 0, W, H);
    n.remove();

    g.noStroke();
    for (let i = 0; i < 4000; i++) {
      let lon = random(TWO_PI), lat = acos(random(-1, 1));
      let x = lon / TWO_PI * W, y = lat / PI * H;
      let size = 1 + pow(random(), 8) * 2.5;          // mostly tiny, a few bright ones
      let stretch = 1 / max(sin(lat), 0.08);
      let tint = random();                            // a few warm and cool stars among white
      let c = tint < 0.15 ? [255, 210, 170] : tint < 0.3 ? [180, 200, 255] : [235, 235, 255];
      let bright = random(90, 255);
      if (size > 2.6) {                               // faint halo around the very brightest
        g.fill(c[0], c[1], c[2], 22);
        g.ellipse(x, y, size * 2.5 * stretch, size * 2.5);
      }
      g.fill(c[0], c[1], c[2], bright);
      g.ellipse(x, y, size * stretch, size);
    }
    let img = g.get();
    g.remove();
    return img;
  }

  // The sky sphere is centred on the camera, so it never gets closer: it looks
  // infinitely far away and only turns when the camera turns.
  drawSky(eye) {
    push();
    translate(eye.x, eye.y, eye.z);
    noStroke();
    texture(View.sky);
    drawingContext.depthMask(false);
    sphere(SKY_RADIUS, 48, 24);
    drawingContext.depthMask(true);
    pop();
  }

  // Fading line behind every body showing where it has been: drawn in three pieces,
  // oldest the faintest. Additive blending makes crossing trails glow.
  drawTrails() {
    noFill();
    strokeWeight(this.mode === 'outside' ? 1.5 : 1);
    for (let b of this.sim.bodies) {
      let t = b.trail, n = t.length;
      if (n < 4) continue;
      let [r, g, bl] = b.trailColor;
      let cuts = [0, floor(n / 3), floor(2 * n / 3), n - 1];
      let alphas = [18, 40, 75];
      for (let s = 0; s < 3; s++) {
        stroke(r, g, bl, alphas[s]);
        beginShape();
        for (let i = cuts[s]; i <= cuts[s + 1]; i++) vertex(t[i][0], t[i][1], t[i][2]);
        if (s === 2) vertex(b.pos.x, b.pos.y, b.pos.z); // join the trail to the body
        endShape();
      }
    }
  }

  // INTERACTION: T key
  toggleTrails() {
    this.showTrails = View.trailsOn = !this.showTrails;
  }

  resize() {
    this.hud = createGraphics(windowWidth, windowHeight);
  }

  // ---------- Camera controls ----------
  toggleMode() {
    this.mode = this.mode === 'chase' ? 'outside' : 'chase';
  }
  cycleFocus(dir) {
    let ships = this.sim.ships;
    let i = ships.indexOf(this.focus);
    this.focus = ships[(i + dir + ships.length) % ships.length];
    this.mode = 'chase';
  }
  focusPlayer() {
    if (this.sim.playerShip) { this.focus = this.sim.playerShip; this.mode = 'chase'; }
  }
  // INTERACTION: mouse drag orbits the outside camera
  drag(dx, dy) {
    this.orbit.theta -= dx * 0.005;
    this.orbit.phi = constrain(this.orbit.phi - dy * 0.005, 0.1, PI - 0.1);
    this.orbit.idle = 0;
  }
  // INTERACTION: mouse wheel zooms the outside camera
  zoom(delta) {
    this.orbit.radius = constrain(this.orbit.radius * (1 + delta * 0.001), 700, 4500);
    this.orbit.idle = 0;
  }

  // Sets the camera for this frame and returns { eye, target, up }
  placeCamera() {
    let eye, target, up;
    let ship = this.focus;
    if (this.mode === 'outside' || !ship) {
      let o = this.orbit;
      if (++o.idle > 180) o.theta += 0.0015; // gentle auto-rotate when idle
      // Spherical coordinates around the box centre (negative y is "up" on screen in p5)
      eye = createVector(o.radius * sin(o.phi) * sin(o.theta), -o.radius * cos(o.phi), o.radius * sin(o.phi) * cos(o.theta));
      target = createVector(0, 0, 0);
      up = createVector(0, 1, 0);
    } else {
      let fwd = ship.forward();
      up = ship.orientation.rotateVector(createVector(0, 1, 0));
      if (firstPerson) {
        eye = p5.Vector.add(ship.pos, p5.Vector.mult(fwd, ship.radius));
        target = p5.Vector.add(eye, fwd);
      } else {
        // chase camera: behind and slightly above the ship, in the ship's own frame
        let offset = ship.orientation.rotateVector(createVector(0, -25 * PLAYER_SCALE, 80 * PLAYER_SCALE));
        eye = p5.Vector.add(ship.pos, offset);
        target = ship.pos.copy();
      }
      let sim = this.sim;
      if (enableCameraShake && sim.shake > 0.5) eye.add(p5.Vector.random3D().mult(sim.shake));
    }
    if (this.sim.shake > 0) this.sim.shake *= 0.9;

    camera(eye.x, eye.y, eye.z, target.x, target.y, target.z, up.x, up.y, up.z);
    perspective(PI / 3, width / height, 1, 12000);

    // Same convention p5 uses: right = forward x up, and "up" points DOWN the screen.
    let F = p5.Vector.sub(target, eye).normalize();
    let R = F.copy().cross(up).normalize();
    let U = R.copy().cross(F).normalize();
    this.camBasis = { eye: eye.copy(), F, R, U };
    return eye;
  }

  // ---------- 3D scene ----------
  render() {
    let sim = this.sim;
    if (!sim.ships.includes(this.focus)) this.focus = sim.playerShip || sim.ships[0];
    let eye = this.placeCamera();
    let outside = this.mode === 'outside';

    // Sky first, before any light is set, so it is drawn unlit at full brightness
    this.drawSky(eye);

    ambientLight(outside ? 45 : 25);
    let lightCount = 0;
    for (let b of sim.bodies) {
      if (b.type === 'sun' && lightCount < 3) {
        colorMode(HSB, 360, 100, 100);
        pointLight(b.sunHue, b.sunSat, 100, b.pos.x, b.pos.y, b.pos.z);
        colorMode(RGB, 255);
        lightCount++;
      }
    }
    if (lightCount === 0) directionalLight(220, 215, 210, 1, 0.5, -1);
    // Only the focused team's goal gets a light (WebGL has a small light budget)
    let myGoal = sim.goals[this.focus ? this.focus.team : 0];
    let [gr, gg, gb] = myGoal.color;
    pointLight(gr * 0.6, gg * 0.6, gb * 0.6, myGoal.pos.x + myGoal.inward.x * 50, myGoal.pos.y + myGoal.inward.y * 50, myGoal.pos.z + myGoal.inward.z * 50);

    this.drawWireframeBox();
    for (let g of sim.goals) g.render();
    for (let s of sim.ships) {
      if (s === this.focus && firstPerson && !outside) continue;
      s.render();
    }
    for (let b of sim.bodies) b.renderSolid();
    for (let a of sim.attractors) a.render();
    if (!sim.gameOver && !outside && this.focus) this.drawReticle(this.focus);
    if (this.showPlans) this.drawPlans(outside);

    drawingContext.depthMask(false);
    noLights();
    blendMode(ADD);
    if (this.showTrails) this.drawTrails();
    for (let p of sim.particles) p.render();
    for (let s of sim.ships) for (let p of s.exhaust) p.render();
    // Ships are tiny, so give every ship a soft team-coloured glow to make it findable.
    // From outside the box the glow is much bigger.
    for (let s of sim.ships) {
      if (s === this.focus && !outside) continue;
      push();
      translate(s.pos.x, s.pos.y, s.pos.z);
      noStroke();
      fill(s.color[0], s.color[1], s.color[2], 120);
      sphere(outside ? 9 : 2.5, 8, 6);
      pop();
    }
    blendMode(BLEND);

    // Atmospheres are transparent, so draw them back-to-front
    let sorted = [...sim.bodies].sort((a, b) => p5.Vector.dist(eye, b.pos) - p5.Vector.dist(eye, a.pos));
    for (let b of sorted) b.renderAtmosphere();
    drawingContext.depthMask(true);

    this.drawHUD();
  }

  // Aiming reticle: a marker at the exact spot the focused ship's next well will
  // deploy, joined to the ship by a faint guide line.
  drawReticle(ship) {
    let stop = ship.predictWellStop(this.sim.boxSize);
    let ready = this.sim.canFire(ship);
    let [r, g, b] = ship.color;
    push();
    stroke(r, g, b, ready ? 90 : 30);
    strokeWeight(1);
    line(ship.pos.x, ship.pos.y, ship.pos.z, stop.x, stop.y, stop.z);
    translate(stop.x, stop.y, stop.z);
    noFill();
    stroke(r, g, b, ready ? 200 : 60);
    strokeWeight(1.5);
    rotateX(frameCount * 0.02);
    rotateY(frameCount * 0.03);
    box(8);
    pop();
  }

  // The plan a bot is following (from planner.js), or null
  planOf(ship) {
    let c = ship.controller;
    if (c instanceof BotController) return c.plan;
    if (c instanceof PilotController && c.autopilot) return c.bot.plan;
    return null;
  }

  // INTERACTION (P key): show what the AI is thinking - the planet path its physics
  // prediction expects, and the point where it wants its gravity well. Bright = the plan
  // predicts a goal; dim = best effort without a predicted goal.
  drawPlans(outside) {
    let ships = outside ? this.sim.ships : [this.focus];
    for (let ship of ships) {
      let plan = ship && this.planOf(ship);
      if (!plan || !this.sim.bodies.includes(plan.target)) continue;
      let [r, g, b] = ship.color;
      let a = plan.willScore ? 200 : 70;
      push();
      noFill();
      stroke(r, g, b, a);
      strokeWeight(1.5);
      // predicted path of the target planet
      for (let i = 1; i < plan.path.length; i++) {
        let p0 = plan.path[i - 1], p1 = plan.path[i];
        line(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]);
      }
      // planned well position, linked to the planet it is meant to move
      stroke(r, g, b, a * 0.5);
      line(plan.target.pos.x, plan.target.pos.y, plan.target.pos.z, plan.W.x, plan.W.y, plan.W.z);
      translate(plan.W.x, plan.W.y, plan.W.z);
      stroke(r, g, b, a);
      rotateY(frameCount * 0.04);
      sphere(7, 4, 2);
      pop();
    }
  }

  // Faint outline of the play area (p5 draws only the 12 edges of a stroked box)
  drawWireframeBox() {
    push();
    stroke(80, 100, 150, this.mode === 'outside' ? 110 : 60);
    strokeWeight(1);
    noFill();
    box(this.sim.boxSize);
    pop();
  }

  // Projects a world point to HUD pixel coordinates (null if behind the camera)
  projectToScreen(p) {
    if (!this.camBasis) return null;
    let { eye, F, R, U } = this.camBasis;
    let v = p5.Vector.sub(p, eye);
    let depth = v.dot(F);
    if (depth <= 0.01) return null;
    let d = (height / 2) / tan(PI / 6); // matches perspective(PI / 3, ...)
    return { x: width / 2 + d * v.dot(R) / depth, y: height / 2 + d * v.dot(U) / depth, depth };
  }

  // ---------- 2D overlay ----------
  drawHUD() {
    let sim = this.sim, h = this.hud;
    h.clear();
    h.noStroke();
    h.textFont('sans-serif');

    this.drawShipLabels(h);
    this.drawGoalMarkers(h);
    this.drawScoreboard(h);
    this.drawFocusPanel(h);
    this.drawControls(h);

    // Floating messages
    h.textAlign(CENTER, CENTER); h.textStyle(BOLD); h.textSize(24);
    sim.popups.forEach((p, i) => {
      let a = 255 * p.life / p.max;
      h.fill(p.color[0], p.color[1], p.color[2], a);
      h.text(p.text, width / 2, height * 0.22 + i * 30 - (p.max - p.life) * 0.2);
    });

    if (debug) this.drawDebug(h);
    if (sim.gameOver) this.drawResults(h);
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

  timeString() {
    let secs = max(0, ceil(this.sim.timeLeft / 60));
    return `${floor(secs / 60)}:${nf(secs % 60, 2)}`;
  }

  // Top-left: time, planets left, and one row per team (leader first)
  drawScoreboard(h) {
    let sim = this.sim;
    let secs = ceil(sim.timeLeft / 60);
    h.textAlign(LEFT, TOP); h.textStyle(BOLD);
    h.textSize(20); h.fill(secs <= 20 ? color(255, 120, 90) : color(255));
    h.text(this.timeString(), 20, 16);
    h.textStyle(NORMAL); h.textSize(13); h.fill(170);
    h.text(`${sim.bodies.length} planets left`, 80, 21);

    let y = 48;
    if (sim.teams.length === 1) {
      h.textStyle(BOLD); h.textSize(20); h.fill(255);
      h.text(`Sunk: ${sim.score} / ${sim.initialBodies}`, 20, y);
      return;
    }
    for (let team of sim.standings()) {
      let [r, g, b] = team.color;
      h.fill(r, g, b); h.rect(20, y + 3, 12, 12, 2);
      h.textStyle(BOLD); h.textSize(16); h.fill(255);
      h.text(team.score, 40, y);
      h.fill(r, g, b); h.text(team.name, 70, y);
      // members with their skill (0-100) so you can see who the rivals are
      let members = sim.ships.filter(s => s.team === team.id)
        .map(s => s.controller instanceof PilotController ? 'You' : `${s.name} ${round(s.controller.skill * 100)}`);
      h.textStyle(NORMAL); h.textSize(12); h.fill(190);
      h.text(members.join(' · '), 140, y + 3);
      y += 22;
    }
  }

  // Below the scoreboard: who you are looking at, their wells and status
  drawFocusPanel(h) {
    let sim = this.sim, ship = this.focus;
    let y = sim.teams.length === 1 ? 80 : 56 + sim.teams.length * 22;
    h.textAlign(LEFT, TOP); h.textSize(13); h.textStyle(NORMAL);
    if (this.mode === 'outside') {
      h.fill(200); h.text('Outside view', 20, y);
      return;
    }
    if (!ship) return;
    let c = ship.controller;
    let who;
    if (c instanceof PilotController) who = c.autopilot ? 'You — AUTOPILOT (touch any flight key to take over)' : 'You — manual (B = autopilot)';
    else who = `Watching ${ship.name} (${sim.teams[ship.team].name}) — skill ${round(c.skill * 100)}`;
    h.fill(ship.color[0], ship.color[1], ship.color[2]); h.text(who, 20, y);
    // What the AI's physics prediction expects from its current plan
    let plan = this.planOf(ship);
    if (plan && sim.bodies.includes(plan.target)) {
      h.fill(190);
      h.text(plan.willScore
        ? `Plan: ${sim.typeName(plan.target)} -> goal in ~${(plan.targetFrame / 60).toFixed(1)} s`
        : `Plan: nudging a ${sim.typeName(plan.target).toLowerCase()} toward the goal`, 20, y + 54);
    }

    // Well charges + cooldown bar for the focused ship
    let used = sim.attractors.filter(a => a.owner === ship).length;
    h.fill(180, 230, 255); h.text('Wells', 20, y + 20);
    for (let i = 0; i < WELL_MAX_ACTIVE; i++) {
      let free = i < WELL_MAX_ACTIVE - used;
      h.fill(ship.color[0], ship.color[1], ship.color[2], free ? 255 : 45);
      h.circle(75 + i * 18, y + 28, 12);
    }
    h.fill(ship.color[0], ship.color[1], ship.color[2], 45); h.rect(20, y + 42, 100, 4);
    h.fill(ship.color[0], ship.color[1], ship.color[2]); h.rect(20, y + 42, 100 * (1 - ship.cooldown / WELL_COOLDOWN), 4);
    if (ship.boosting) { h.fill(255, 200, 80); h.text('BOOST', 130, y + 36); }
  }

  // Top-right: controls that apply right now
  drawControls(h) {
    let sim = this.sim;
    let lines = [];
    if (sim.playerShip) {
      lines.push('Turn: Arrows   Move: W S A D E Q   Boost: Shift   Fire: Space');
      lines.push('B: autopilot on/off   F: back to your ship');
    }
    lines.push('V: chase / outside view   [ ]: watch another ship');
    lines.push('P: show AI plans   T: orbit trails');
    if (this.mode === 'outside') lines.push('Drag: orbit   Scroll: zoom');
    lines.push('R: restart   Esc: menu');
    h.textAlign(RIGHT, TOP); h.textSize(13); h.textStyle(NORMAL); h.fill(200);
    lines.forEach((l, i) => h.text(l, width - 20, 16 + i * 18));
  }

  // Name tags over ships that are on screen
  drawShipLabels(h) {
    h.textAlign(CENTER, BOTTOM); h.textSize(11); h.textStyle(BOLD);
    for (let s of this.sim.ships) {
      if (s === this.focus && this.mode === 'chase') continue;
      let p = this.projectToScreen(s.pos);
      if (!p || p.x < 0 || p.x > width || p.y < 0 || p.y > height) continue;
      h.fill(s.color[0], s.color[1], s.color[2], 220);
      h.text(s.name, p.x, p.y - 10);
    }
  }

  // The focused team's goal gets brackets when visible or an edge arrow when not;
  // other goals get small labels when visible.
  drawGoalMarkers(h) {
    let sim = this.sim;
    let myTeam = this.focus ? this.focus.team : -1;
    let margin = 40;
    for (let goal of sim.goals) {
      let team = sim.teams[goal.team];
      let [r, g, b] = team.color;
      let mine = goal.team === myTeam && this.mode === 'chase';
      let label = sim.teams.length === 1 ? 'GOAL' : (mine ? 'YOUR GOAL' : team.name.toUpperCase());
      let s = this.projectToScreen(goal.pos);
      let onScreen = s && s.x > margin && s.x < width - margin && s.y > margin && s.y < height - margin;
      h.push();
      if (onScreen) {
        h.noFill(); h.stroke(r, g, b, mine ? 230 : 150); h.strokeWeight(2);
        let k = mine ? 16 : 11;
        for (let c = 0; c < 4; c++) { // four corner brackets
          let sx = c % 2 ? 1 : -1, sy = c < 2 ? 1 : -1;
          h.line(s.x + sx * k, s.y + sy * k, s.x + sx * (k - 6), s.y + sy * k);
          h.line(s.x + sx * k, s.y + sy * k, s.x + sx * k, s.y + sy * (k - 6));
        }
        h.noStroke(); h.fill(r, g, b, mine ? 255 : 170); h.textAlign(CENTER, TOP); h.textSize(12);
        h.text(label, s.x, s.y + k + 4);
      } else if (mine && this.camBasis) {
        // Direction of the goal in screen space (works even when it is behind us)
        let { eye, R, U } = this.camBasis;
        let v = p5.Vector.sub(goal.pos, eye);
        let ang = atan2(v.dot(U), v.dot(R));
        let rx = width / 2 - margin, ry = height / 2 - margin;
        let t = min(rx / max(abs(cos(ang)), 1e-6), ry / max(abs(sin(ang)), 1e-6));
        h.translate(width / 2 + cos(ang) * t, height / 2 + sin(ang) * t);
        h.noStroke(); h.fill(r, g, b, 230);
        h.rotate(ang); h.triangle(12, 0, -8, -8, -8, 8); h.rotate(-ang);
        h.textAlign(CENTER, CENTER); h.textSize(11);
        h.text(label, -cos(ang) * 26, -sin(ang) * 26);
      }
      h.pop();
    }
  }

  drawResults(h) {
    let sim = this.sim;
    h.fill(0, 0, 0, 170); h.rect(0, 0, width, height);
    h.textAlign(CENTER, CENTER); h.textStyle(BOLD); h.fill(255);
    let cy = height / 2;
    if (sim.teams.length === 1) {
      h.textSize(48);
      h.text(sim.bodies.length === 0 ? 'System cleared!' : "Time's up!", width / 2, cy - 50);
      h.textSize(28);
      h.text(`${sim.playerShip ? 'You' : sim.ships[0].name} sank ${sim.score} planet${sim.score === 1 ? '' : 's'}`, width / 2, cy + 10);
    } else {
      let order = sim.standings();
      let winners = order.filter(t => t.score === order[0].score);
      h.textSize(44);
      h.fill(winners.length > 1 ? color(255) : color(...winners[0].color));
      h.text(winners.length > 1 ? "It's a tie!" : `${winners[0].name} wins!`, width / 2, cy - 40 - order.length * 14);
      h.textSize(20);
      order.forEach((t, i) => {
        h.fill(...t.color);
        h.text(`${i + 1}.  ${t.name}  —  ${t.score}`, width / 2, cy + 5 + (i - order.length / 2) * 28 + order.length * 4);
      });
      cy += order.length * 14;
    }
    h.textStyle(NORMAL); h.textSize(17); h.fill(200);
    h.text('R: play again   Esc: menu   V / [ ]: look around', width / 2, cy + 70);
  }

  // Console `debug = true`: frame rate, total energy (kinetic + softened potential)
  // and object counts
  drawDebug(h) {
    let sim = this.sim;
    let totKE = 0, totPE = 0;
    for (let i = 0; i < sim.bodies.length; i++) {
      let bi = sim.bodies[i];
      totKE += 0.5 * bi.mass * bi.vel.magSq();
      for (let j = i + 1; j < sim.bodies.length; j++) {
        let bj = sim.bodies[j];
        totPE += -(sim.G * bi.mass * bj.mass) / max(10, p5.Vector.dist(bi.pos, bj.pos));
      }
    }
    h.textAlign(LEFT, TOP); h.textStyle(NORMAL); h.textSize(13); h.fill(255, 255, 150);
    h.text(`[debug] fps ${frameRate().toFixed(0)}  KE ${totKE.toFixed(0)}  PE ${totPE.toFixed(0)}  E ${(totKE + totPE).toFixed(0)}`, 20, height - 40);
    h.text(`ships ${sim.ships.length}  wells ${sim.attractors.length}  craters ${num_craters}  particles ${sim.particles.length}`, 20, height - 22);
  }
}

// Settings shared by every View (they survive pressing R / starting a new round)
View.sky = null;       // the sky image, built the first time a View is made
View.trailsOn = true;  // orbit trails start on