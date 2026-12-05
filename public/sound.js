const pattern = [48, 0, 48, 55, 46, 0, 46, 53, 43, 0, 43, 50, 46, 0, 51, 0];
const tones = { shot: [132, 52, 0.09, 0.032], hit: [96, 45, 0.12, 0.039], wreck: [75, 25, 0.27, 0.07],
  pickup: [420, 690, 0.18, 0.045], revive: [365, 540, 0.25, 0.052], down: [180, 80, 0.21, 0.045] };

export function createSound() {
  let audio;
  let enabled = false;
  let music;
  let step = 0;
  const last = new Map();

  function tone(from, to, duration, volume, waveform = 'triangle') {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    const start = audio.currentTime;
    oscillator.type = waveform;
    oscillator.frequency.setValueAtTime(from, start);
    oscillator.frequency.exponentialRampToValueAtTime(to, start + duration);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(volume, start + 0.013);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.015);
  }

  function beat() {
    if (!enabled || document.hidden) return;
    const note = pattern[step++ % pattern.length];
    if (!note) return;
    const frequency = 440 * 2 ** ((note - 69) / 12);
    tone(frequency, frequency * 0.99, 0.18, 0.025, 'sine');
    if (step % 4 === 1) tone(frequency * 2, frequency * 2, 0.25, 0.012);
  }

  return {
    async toggle() {
      if (enabled) {
        enabled = false;
        clearInterval(music);
        return false;
      }
      if (!window.AudioContext) return false;
      try {
        audio ??= new AudioContext();
        await audio.resume();
      } catch { return false; }
      enabled = true;
      beat();
      music = setInterval(beat, 260);
      return true;
    },
    effect(kind) {
      if (!enabled || document.hidden || !tones[kind]) return;
      const now = performance.now();
      if (now - (last.get(kind) ?? -Infinity) < 74) return;
      last.set(kind, now);
      tone(...tones[kind]);
    },
  };
}
