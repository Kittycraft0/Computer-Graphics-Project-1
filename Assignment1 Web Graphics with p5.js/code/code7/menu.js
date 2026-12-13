// 12/13/2026
// ==========================================
// START / PAUSE MENU
// ==========================================
// Reads the HTML form in index.html into a game config (see DEFAULT_CONFIG in
// simulation.js) and shows only the options that matter for the chosen mode.

const Menu = {
  el: (id) => document.getElementById(id),

  init(onStart, onResume) {
    // Show/hide rows whenever a choice changes
    for (let id of ['mode', 'role', 'distribution']) this.el(id).addEventListener('change', () => this.refresh());
    for (let id of ['autoSkill', 'fixedSkill']) {
      this.el(id).addEventListener('input', () => { this.el(id + 'Val').textContent = this.el(id).value; });
    }
    this.el('start').addEventListener('click', () => onStart(this.readConfig()));
    this.el('resume').addEventListener('click', onResume);
    this.refresh();
  },

  refresh() {
    let mode = this.el('mode').value, role = this.el('role').value, dist = this.el('distribution').value;
    let show = (sel, on) => document.querySelectorAll(sel).forEach(e => e.classList.toggle('hidden', !on));
    show('.ffa-only', mode === 'ffa');
    show('.teams-only', mode === 'teams');
    show('.multi-only', mode !== 'solo');
    show('.fixed-only', mode !== 'solo' && dist === 'fixed');
    // The skill slider drives your autopilot, or the lone bot when spectating solo
    let soloWatch = mode === 'solo' && role === 'spectate';
    show('.auto-only', role !== 'spectate' || soloWatch);
    this.el('autoSkillLabel').textContent = soloWatch ? 'Bot skill' : 'Autopilot skill';
  },

  readConfig() {
    let num = (id) => Number(this.el(id).value);
    let mode = this.el('mode').value;
    let teams = 1, teamSize = 1;
    if (mode === 'ffa') teams = num('ffaShips');
    if (mode === 'teams') { teams = num('teams'); teamSize = num('teamSize'); }
    return {
      teams, teamSize,
      role: this.el('role').value,
      difficulty: this.el('difficulty').value,
      distribution: this.el('distribution').value,
      fixedSkill: num('fixedSkill') / 100,
      autopilotSkill: num('autoSkill') / 100,
      rubberBand: this.el('rubberBand').checked,
      bodies: constrain(num('bodies') || 40, 5, 80),
      roundSeconds: constrain(num('roundSeconds') || 180, 30, 900),
    };
  },

  show(canResume) {
    this.el('resume').classList.toggle('hidden', !canResume);
    this.el('menu').classList.remove('hidden');
  },
  hide() { this.el('menu').classList.add('hidden'); },
  isOpen() { return !this.el('menu').classList.contains('hidden'); },
};
