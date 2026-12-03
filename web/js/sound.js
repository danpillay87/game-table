// Tiny synthesised sounds (no audio files). Off by default.
let ctx = null;
let on = localStorage.getItem("gt.sound") === "on";
export const soundOn = () => on;
export function setSound(v) { on = v; localStorage.setItem("gt.sound", v ? "on" : "off"); if (v) ac(); }

function ac() {
  ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

function tone(freq, dur, { type = "sine", gain = 0.18, slide = 0, delay = 0 } = {}) {
  if (!on) return;
  const c = ac(), t = c.currentTime + delay;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * slide), t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + dur + 0.05);
}

function noise(dur, { from = 2400, to = 300, gain = 0.25, delay = 0 } = {}) {
  if (!on) return;
  const c = ac(), t = c.currentTime + delay;
  const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  const s = c.createBufferSource();
  s.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = "lowpass";
  f.frequency.setValueAtTime(from, t);
  f.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(c.destination);
  s.start(t);
}

export const sfx = {
  tap: () => tone(660, 0.08, { type: "triangle", gain: 0.12 }),
  pop: () => tone(880, 0.12, { gain: 0.12, slide: 1.4 }),
  splash: () => { noise(0.45, { from: 3000, to: 400, gain: 0.18 }); tone(520, 0.2, { slide: 0.5, gain: 0.08 }); },
  boom: () => { noise(0.5, { from: 900, to: 80, gain: 0.35 }); tone(140, 0.4, { slide: 0.4, gain: 0.25 }); },
  sunk: () => [523, 440, 349, 262].forEach((f, i) => tone(f, 0.22, { type: "triangle", delay: i * 0.12, gain: 0.14 })),
  win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.3, { type: "triangle", delay: i * 0.12, gain: 0.15 })),
  lose: () => [392, 349, 330].forEach((f, i) => tone(f, 0.3, { delay: i * 0.16, gain: 0.12 })),
  place: () => tone(330, 0.1, { type: "triangle", gain: 0.14, slide: 1.5 }),
  clack: () => { noise(0.05, { from: 5000, to: 1800, gain: 0.22 }); tone(1100, 0.05, { type: "square", gain: 0.03 }); },
};
