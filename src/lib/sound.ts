let audioCtx: AudioContext | null = null;
let muted = false;

export function isSoundMuted(): boolean {
  return muted;
}

export function setSoundMuted(next: boolean): void {
  muted = next;
}

function getCtx(): AudioContext | null {
  if (muted || typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(freq: number, duration: number, type: OscillatorType = 'sine', volume = 0.08, delay = 0): void {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(volume, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration);
}

export const soundFx = {
  tap: () => playTone(520, 0.06, 'triangle', 0.06),
  flip: () => playTone(380, 0.08, 'sine', 0.05),
  correct: () => {
    playTone(523.25, 0.1, 'triangle', 0.08, 0);
    playTone(659.25, 0.12, 'triangle', 0.08, 0.08);
    playTone(783.99, 0.18, 'triangle', 0.09, 0.16);
  },
  wrong: () => {
    playTone(220, 0.15, 'sawtooth', 0.06, 0);
    playTone(180, 0.2, 'sawtooth', 0.06, 0.1);
  },
  tick: () => playTone(880, 0.03, 'square', 0.03),
  win: () => {
    [523, 659, 784, 1046].forEach((f, idx) => playTone(f, 0.18, 'triangle', 0.09, idx * 0.09));
  },
  orderAlert: () => {
    playTone(740, 0.14, 'sine', 0.1, 0);
    playTone(987, 0.22, 'sine', 0.1, 0.14);
  },
};
