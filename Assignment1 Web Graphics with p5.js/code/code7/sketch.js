// 12/13/2026 (12/14/2026: T key for orbit trails)
// ==========================================
// GRAVITY WELL - main entry point (p5.js)
// ==========================================
// Creates the simulation + view, forwards p5's draw loop, keyboard and mouse to them,
// and opens the start menu (menu.js).
//
// Files (loaded in this order by index.html):
//   entities.js   - the objects: ships, planets, goals, gravity wells, particles
//   planner.js    - the bots' physics-predicting shot planner
//   ai.js         - controllers: keyboard, bots with skill levels, autopilot
//   simulation.js - the world: N-body physics, collisions, scoring, round timer
//   view.js       - cameras, drawing and the HUD
//   menu.js       - the start / pause menu
//   sketch.js     - this file: p5's setup()/draw() and all key and mouse input

let sim = null;     // the world (simulation.js)
let view = null;    // cameras + HUD (view.js)
let lastConfig = null;
var debug = false;             // set true in the console for fps / energy readouts
var enableCameraShake = false;
var firstPerson = false;       // set true to sit in the cockpit

function setup() {
  createCanvas(windowWidth, windowHeight, WEBGL);
  noiseDetail(6, 0.5);
  Menu.init(startGame, () => Menu.hide());
  // A slowly turning demo world sits behind the menu until a game starts
  startGame({ role: 'spectate', teams: 4, teamSize: 1, roundSeconds: 900 }, true);
}

function startGame(config, keepMenu = false) {
  // Remember the camera choice between real games (but not from the menu's demo world)
  let keepOutside = lastConfig && view && view.mode === 'outside';
  if (!keepMenu) lastConfig = config;
  sim = new Simulation(config);
  view = new View(sim);
  if (keepOutside && !keepMenu) view.mode = 'outside';
  if (!keepMenu) Menu.hide();
}

function draw() {
  background(5, 5, 12);
  // The world keeps running behind the menu only for the demo (before any game starts)
  if (!Menu.isOpen() || !lastConfig) sim.update();
  view.render();
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  if (view) view.resize();
}

function keyPressed() {
  if (Menu.isOpen()) {
    if (keyCode === ESCAPE && lastConfig) Menu.hide();
    return; // let the form inputs receive the keys normally
  }
  let pilot = sim.playerShip ? sim.playerShip.controller : null;

  // INTERACTION: Spacebar fires a gravity well (rate-limited); it also takes over from autopilot
  if (keyCode === 32 && pilot) { pilot.takeOver(sim); sim.fireAttractor(); }
  // INTERACTION: B toggles your autopilot
  if ((key === 'b' || key === 'B') && pilot) pilot.toggleAutopilot(sim);
  // INTERACTION: camera / spectating
  if (key === 'v' || key === 'V') view.toggleMode();
  if (key === ']' || keyCode === TAB) view.cycleFocus(1);
  if (key === '[') view.cycleFocus(-1);
  if (key === 'f' || key === 'F') view.focusPlayer();
  // INTERACTION: P shows what the bots are planning (predicted planet paths + well points)
  if (key === 'p' || key === 'P') view.showPlans = !view.showPlans;
  // INTERACTION: T shows / hides the orbit trails behind every planet
  if (key === 't' || key === 'T') view.toggleTrails();
  // INTERACTION: R starts a fresh round with the same settings
  if (key === 'r' || key === 'R') startGame(lastConfig);
  if (keyCode === ESCAPE) Menu.show(true);
  return false; // stop the browser from scrolling on Space / arrow keys / Tab
}

// INTERACTION: dragging the mouse orbits the outside camera
function mouseDragged() {
  if (!Menu.isOpen() && view && view.mode === 'outside') view.drag(movedX, movedY);
}

// INTERACTION: scrolling zooms the outside camera
function mouseWheel(event) {
  if (Menu.isOpen() || !view) return;
  view.zoom(event.delta);
  return false;
}
