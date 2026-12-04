import { useEffect, useRef } from 'react';

interface PeerAudioProps {
  stream: MediaStream | null;
  volume: number;
  muted: boolean;
  outputDeviceId: string;
  onAutoplayBlocked: () => void;
  unlockTrigger: number;
}

type AudioWithSinkId = HTMLAudioElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

export function PeerAudio({
  stream,
  volume,
  muted,
  outputDeviceId,
  onAutoplayBlocked,
  unlockTrigger,
}: PeerAudioProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;

    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }

    if (!stream) return;

    const tryPlay = () => {
      el.play().catch((err) => {
        if (err && err.name === 'NotAllowedError') {
          onAutoplayBlocked();
        }
      });
    };

    tryPlay();
    el.addEventListener('loadedmetadata', tryPlay);
    el.addEventListener('canplay', tryPlay);

    // Retry playback on the next user interaction if browser paused it
    const onGesture = () => {
      if (el.paused && el.srcObject) {
        el.play().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });

    return () => {
      el.removeEventListener('loadedmetadata', tryPlay);
      el.removeEventListener('canplay', tryPlay);
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };
  }, [stream, unlockTrigger, onAutoplayBlocked]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, volume));
    el.muted = muted;
  }, [volume, muted]);

  useEffect(() => {
    const el = audioRef.current as AudioWithSinkId | null;
    if (!el || !el.setSinkId || !outputDeviceId) return;
    el.setSinkId(outputDeviceId).catch(() => {
      // ignore unsupported sinkId
    });
  }, [outputDeviceId, stream]);

  return <audio ref={audioRef} autoPlay playsInline className="sr-only" />;
}
