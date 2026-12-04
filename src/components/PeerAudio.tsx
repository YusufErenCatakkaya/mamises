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

    if (stream) {
      el.play().catch((err) => {
        if (err && err.name === 'NotAllowedError') {
          onAutoplayBlocked();
        }
      });
    }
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

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
}
