// Keyboard and touch, reduced to what the flight model wants.
import { CRUISE_THROTTLE } from './flight.js';

const KEYS = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'up', KeyW: 'up',
  ArrowDown: 'down', KeyS: 'down', Space: 'boost', KeyE: 'faster', ShiftLeft: 'faster', ShiftRight: 'faster', KeyQ: 'slower' };

export class Input {
  constructor({ stick, knob, boost, throttle, fill }) {
    this.held = new Set();
    this.stick = { x: 0, y: 0, id: null };
    this.throttle = CRUISE_THROTTLE;
    this.touchBoost = false;
    this.invert = false;
    this.fill = fill;
    addEventListener('keydown', (e) => {
      if (!KEYS[e.code] || e.target.closest?.('button, input, a') && e.code === 'Space') return;
      this.held.add(KEYS[e.code]); e.preventDefault();
    });
    addEventListener('keyup', (e) => this.held.delete(KEYS[e.code]));
    addEventListener('blur', () => this.release());

    // The stick appears wherever the left thumb lands.
    const move = (e) => {
      const r = 58, dx = e.clientX - this.stick.ox, dy = e.clientY - this.stick.oy, d = Math.hypot(dx, dy), k = d > r ? r / d : 1;
      const curve = (v) => Math.sign(v) * Math.abs(v) ** 1.4;   // gentle around the middle
      this.stick.x = curve(dx * k / r); this.stick.y = curve(-dy * k / r);
      knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
    };
    stick.addEventListener('pointerdown', (e) => {
      if (this.stick.id !== null) return;
      const b = stick.getBoundingClientRect();
      Object.assign(this.stick, { id: e.pointerId, ox: e.clientX, oy: e.clientY });
      stick.style.setProperty('--x', `${e.clientX - b.left}px`); stick.style.setProperty('--y', `${e.clientY - b.top}px`);
      stick.classList.add('held'); stick.setPointerCapture(e.pointerId); move(e); e.preventDefault();
    });
    stick.addEventListener('pointermove', (e) => { if (e.pointerId === this.stick.id) move(e); });
    const drop = (e) => { if (e.pointerId === this.stick.id) { this.dropStick(stick, knob); } };
    stick.addEventListener('pointerup', drop); stick.addEventListener('pointercancel', drop);
    this.dropStick = () => {
      Object.assign(this.stick, { x: 0, y: 0, id: null });
      stick.classList.remove('held'); knob.style.transform = '';
    };

    const press = (on) => (e) => { this.touchBoost = on; boost.classList.toggle('held', on); e.preventDefault(); };
    boost.addEventListener('pointerdown', press(true));
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) boost.addEventListener(t, press(false));
    const slide = (e) => {
      if (e.type === 'pointermove' && !e.buttons) return;
      const b = throttle.getBoundingClientRect();
      this.throttle = Math.min(1, Math.max(0, 1 - (e.clientY - b.top) / b.height)); e.preventDefault();
    };
    throttle.addEventListener('pointerdown', (e) => { throttle.setPointerCapture(e.pointerId); slide(e); });
    throttle.addEventListener('pointermove', slide);
  }

  release() { this.held.clear(); this.touchBoost = false; this.dropStick(); }

  read(dt) {
    const h = (k) => (this.held.has(k) ? 1 : 0), flip = this.invert ? -1 : 1;
    this.throttle = Math.min(1, Math.max(0, this.throttle + (h('faster') - h('slower')) * dt * 0.6));
    this.fill.style.height = `${this.throttle * 100}%`;
    return {
      roll: h('right') - h('left') || this.stick.x,
      pitch: (h('up') - h('down') || this.stick.y) * flip,
      throttle: this.throttle, boost: h('boost') === 1 || this.touchBoost,
    };
  }
}
