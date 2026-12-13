// 12/12/2026
// ==========================================
// HEADLESS GAME LOADER
// ==========================================
// Loads the real game scripts (entities.js + simulation.js) into a Node VM
// with a minimal stand-in for the parts of p5.js they use. Rendering calls are
// no-ops; physics runs exactly as in the browser. This lets bots play
// thousands of frames per second so we can measure how playable the game is.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

// ---------- Seeded RNG (so runs are reproducible) ----------
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Minimal p5.Vector ----------
class Vec {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) {
    if (x instanceof Vec) { this.x = x.x; this.y = x.y; this.z = x.z; return this; }
    this.x = x; this.y = y; this.z = z; return this;
  }
  copy() { return new Vec(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  mult(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  div(s) { this.x /= s; this.y /= s; this.z /= s; return this; }
  magSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  mag() { return Math.sqrt(this.magSq()); }
  normalize() { const m = this.mag(); if (m > 0) this.div(m); return this; }
  setMag(n) { return this.normalize().mult(n); }
  limit(n) { const m = this.mag(); if (m > n) this.mult(n / m); return this; }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  cross(v) {
    return new Vec(this.y * v.z - this.z * v.y, this.z * v.x - this.x * v.z, this.x * v.y - this.y * v.x);
  }
  dist(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
  // p5 1.x static helpers: optional 3rd argument is the target vector
  static add(a, b, t) { t = t ? t.set(a) : a.copy(); return t.add(b); }
  static sub(a, b, t) { t = t ? t.set(a) : a.copy(); return t.sub(b); }
  static mult(a, s, t) { t = t ? t.set(a) : a.copy(); return t.mult(s); }
  static div(a, s, t) { t = t ? t.set(a) : a.copy(); return t.div(s); }
  static dist(a, b) { return a.dist(b); }
  static dot(a, b) { return a.dot(b); }
  static cross(a, b) { return a.cross(b); }
  static lerp(a, b, f) { return new Vec(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, a.z + (b.z - a.z) * f); }
  static random3D() {
    const ang = R() * Math.PI * 2, vz = R() * 2 - 1, m = Math.sqrt(1 - vz * vz);
    return new Vec(m * Math.cos(ang), m * Math.sin(ang), vz);
  }
}

let R = Math.random;

// A graphics buffer / camera stub that silently accepts any method call.
function stub() {
  const fn = function () { return proxy; };
  const proxy = new Proxy(fn, {
    get: (t, k) => (k === 'get' ? () => [255, 255, 255, 255] : proxy),
    apply: () => proxy,
  });
  return proxy;
}

function makeContext(seed) {
  R = mulberry32(seed);
  const keys = new Set();
  const g = {
    console, Math,
    p5: { Vector: Vec },
    createVector: (x = 0, y = 0, z = 0) => new Vec(x, y, z),
    random: (a, b) => {
      if (Array.isArray(a)) return a[Math.floor(R() * a.length)];
      if (a === undefined) return R();
      if (b === undefined) return R() * a;
      return a + R() * (b - a);
    },
    randomGaussian: (mean = 0, sd = 1) => {
      const u = 1 - R(), v = R();
      return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    },
    noise: () => R(),
    noiseDetail: () => {},
    sin: Math.sin, cos: Math.cos, tan: Math.tan, atan2: Math.atan2, asin: Math.asin, acos: Math.acos,
    sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp, floor: Math.floor, ceil: Math.ceil, round: Math.round,
    min: Math.min, max: Math.max, pow: Math.pow, log: Math.log,
    constrain: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    map: (v, a, b, c, d) => c + (d - c) * ((v - a) / (b - a)),
    lerp: (a, b, f) => a + (b - a) * f,
    dist: (...a) => a.length === 4 ? Math.hypot(a[2] - a[0], a[3] - a[1]) : Math.hypot(a[3] - a[0], a[4] - a[1], a[5] - a[2]),
    PI: Math.PI, TWO_PI: Math.PI * 2, HALF_PI: Math.PI / 2,
    UP_ARROW: 38, DOWN_ARROW: 40, LEFT_ARROW: 37, RIGHT_ARROW: 39,
    keyIsDown: (k) => keys.has(k),
    mouseIsPressed: false, mouseX: 0, mouseY: 0,
    windowWidth: 800, windowHeight: 600, width: 800, height: 600,
    frameCount: 0,
    createGraphics: stub, createCamera: stub,
  };
  // Every other p5 drawing global (push, sphere, fill, ...) becomes a no-op.
  const ctx = new Proxy(g, {
    has: () => true,
    get: (t, k) => {
      if (k in t) return t[k];
      if (k === Symbol.unscopables) return undefined;
      if (typeof k === 'string' && /^[A-Z_]+$/.test(k)) return k; // constants like RGB, ADD
      return stub();
    },
  });
  return { ctx: vm.createContext(g), g, keys, proxy: ctx };
}

// Load a code folder (e.g. ../code/code6) and return a fresh game instance.
function loadGame(codeDir, seed = 1) {
  const { ctx, g, keys } = makeContext(seed);
  // Install fallbacks for drawing functions on the real context object.
  const drawFns = ['push', 'pop', 'translate', 'rotate', 'rotateX', 'rotateY', 'rotateZ', 'fill', 'noFill',
    'stroke', 'noStroke', 'strokeWeight', 'sphere', 'box', 'cone', 'plane', 'torus', 'cylinder', 'line', 'texture',
    'emissiveMaterial', 'colorMode', 'blendMode', 'camera', 'perspective', 'ambientLight', 'pointLight',
    'directionalLight', 'noLights', 'resetMatrix', 'imageMode', 'image', 'background', 'createCanvas',
    'resizeCanvas', 'print', 'text', 'textSize', 'textAlign', 'textStyle', 'specularMaterial', 'shininess',
    'ambientMaterial', 'beginShape', 'endShape', 'vertex', 'scale', 'rect', 'ellipse', 'color'];
  for (const f of drawFns) g[f] = () => {};
  g.drawingContext = stub();
  for (const k of ['RGB', 'HSB', 'ADD', 'BLEND', 'CENTER', 'LEFT', 'RIGHT', 'TOP', 'BOTTOM', 'BASELINE', 'BOLD',
    'NORMAL', 'CLOSE', 'WEBGL', 'SCREEN']) g[k] = k;

  // planner.js / ai.js only exist from code7 on (multiplayer bots)
  const files = ['entities.js', 'planner.js', 'ai.js', 'simulation.js'].filter(f => fs.existsSync(path.join(codeDir, f)));
  // Run as one script so top-level classes/consts share a scope; expose sim factory.
  const src = files.map(f => fs.readFileSync(path.join(codeDir, f), 'utf8')).join('\n;\n') +
    '\n;globalThis.__Simulation = Simulation; globalThis.__exports = { Quaternion, PLAYER_SCALE }; CelestialBody.prototype.drawJaggedShape = function(){}; CelestialBody.prototype.generateBaseTexture = function(){ this.sunHue = 0; this.sunSat = 0; };' +
    '\nvar debug = false; var enableCameraShake = false; var firstPerson = false; var allowWallAttractors = false;';
  vm.runInContext(src, ctx, { filename: codeDir });
  return {
    g, keys,
    newSim: (box = 1200, n = 40) => new g.__Simulation(box, n),
    newGame: (config) => new g.__Simulation(config), // code7+: full config object
    tick(sim) { g.frameCount++; sim.update(); },
    Vec,
  };
}

module.exports = { loadGame, Vec };
