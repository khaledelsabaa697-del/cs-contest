/* Synthesized sound only — no audio files, no autoplay.
   The AudioContext is created/resumed exclusively from a user gesture. */
(function () {
  let ctx = null;
  let enabled = false;

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  function setEnabled(value) {
    enabled = !!value;
    if (enabled) ensure();
    return enabled;
  }

  function voice(c, { type = "sine", from, to = from, duration = 0.3, level = 0.06, delay = 0, curve = "exp" }) {
    const now = c.currentTime + delay;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, now);
    if (curve === "exp" && to > 0) osc.frequency.exponentialRampToValueAtTime(to, now + duration);
    else osc.frequency.linearRampToValueAtTime(to, now + duration);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(level, now + Math.min(0.06, duration / 3));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain).connect(c.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function grind(c) {
    const seconds = 0.7;
    const frames = Math.floor(c.sampleRate * seconds);
    const buffer = c.createBuffer(1, frames, c.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / frames);
    const src = c.createBufferSource();
    src.buffer = buffer;
    const filter = c.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 480;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, c.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, c.currentTime + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + seconds);
    src.connect(filter).connect(gain).connect(c.destination);
    src.start();
  }

  function play(name) {
    if (!enabled) return;
    const c = ensure();
    if (!c) return;
    if (name === "horn") {
      // Low tomb horn: two slightly detuned voices.
      voice(c, { type: "sawtooth", from: 116, to: 98, duration: 1.7, level: 0.05 });
      voice(c, { type: "triangle", from: 174, to: 147, duration: 1.6, level: 0.03, delay: 0.05 });
    } else if (name === "chime") {
      voice(c, { from: 880, to: 1320, duration: 0.5, level: 0.05 });
      voice(c, { from: 1320, to: 1760, duration: 0.7, level: 0.035, delay: 0.08 });
      voice(c, { from: 1760, to: 2200, duration: 0.9, level: 0.02, delay: 0.16 });
    } else if (name === "grind") {
      grind(c);
    } else {
      voice(c, { type: "triangle", from: 520, to: 660, duration: 0.28, level: 0.05 });
    }
  }

  window.Sound = { unlock: ensure, setEnabled, isEnabled: () => enabled, play };
})();
