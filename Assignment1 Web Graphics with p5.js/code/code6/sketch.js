// 12/12/2026
// Gravity Well - Main Entry Point
// Creates the simulation and forwards p5's draw loop and key events to it.

let sim;
var debug = false;             // set true in the console for fps / energy readouts
var enableCameraShake = false;
var firstPerson = false;       // set true to sit in the cockpit

const BOX_SIZE = 1200;
const NUM_BODIES = 40;

function setup() {
  createCanvas(windowWidth, windowHeight, WEBGL);
  noiseDetail(6, 0.5);
  sim = new Simulation(BOX_SIZE, NUM_BODIES);
}

function draw() {
  background(5, 5, 12);
  sim.update();
  sim.render();
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  if (sim) sim.resizeHUD();
}

function keyPressed() {
  // INTERACTION: Spacebar fires a gravity well (rate-limited inside the simulation)
  if (keyCode === 32) sim.fireAttractor();
  // INTERACTION: R starts a fresh round with a newly generated system
  if (key === 'r' || key === 'R') sim = new Simulation(BOX_SIZE, NUM_BODIES);
  return false; // stop the browser from scrolling on Space / arrow keys
}
