let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedCtx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    sharedCtx = new AudioCtx();
  }
  if (sharedCtx.state === 'suspended') {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

export function unlockAudioContext(): void {
  getAudioContext();
}

function playTone(
  freqs: number[],
  durationMs: number,
  volume = 0.08,
  type: OscillatorType = 'sine',
  gapMs = 40
): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const dur = durationMs / 1000;
  const gap = gapMs / 1000;

  freqs.forEach((freq, idx) => {
    const start = now + idx * (dur + gap);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    osc.stop(start + dur + 0.02);
  });
}

export const sounds = {
  pttOn(enabled: boolean) {
    if (!enabled) return;
    playTone([560], 45, 0.06, 'sine');
  },
  pttOff(enabled: boolean) {
    if (!enabled) return;
    playTone([410], 45, 0.05, 'sine');
  },
  mute(enabled: boolean) {
    if (!enabled) return;
    playTone([480, 340], 65, 0.07, 'triangle', 20);
  },
  unmute(enabled: boolean) {
    if (!enabled) return;
    playTone([360, 540], 65, 0.07, 'triangle', 20);
  },
  deafen(enabled: boolean) {
    if (!enabled) return;
    playTone([420, 280], 80, 0.07, 'sine', 25);
  },
  undeafen(enabled: boolean) {
    if (!enabled) return;
    playTone([300, 460], 80, 0.07, 'sine', 25);
  },
  join(enabled: boolean) {
    if (!enabled) return;
    playTone([440, 587, 740], 85, 0.07, 'sine', 30);
  },
  leave(enabled: boolean) {
    if (!enabled) return;
    playTone([520, 390], 90, 0.06, 'sine', 30);
  },
  streamStart(enabled: boolean) {
    if (!enabled) return;
    playTone([523, 659], 75, 0.06, 'sine', 25);
  },
};
