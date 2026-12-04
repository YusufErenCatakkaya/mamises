import { useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  Minimize2,
  Monitor,
  PictureInPicture2,
  Volume2,
  VolumeX,
  StopCircle,
  Expand,
  Shrink,
} from 'lucide-react';

export interface ActiveStreamItem {
  id: string;
  ownerName: string;
  isSelf: boolean;
  stream: MediaStream;
  hasAudio: boolean;
}

interface ScreenStageProps {
  streams: ActiveStreamItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  deafened: boolean;
  outputDeviceId: string;
  onStopSelfStream: () => void;
}

type VideoWithSinkId = HTMLVideoElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

export function ScreenStage({
  streams,
  selectedId,
  onSelect,
  deafened,
  outputDeviceId,
  onStopSelfStream,
}: ScreenStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [streamVolume, setStreamVolume] = useState(0.8);
  const [streamMuted, setStreamMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');
  const [statsText, setStatsText] = useState<string>('');

  const active =
    streams.find((s) => s.id === selectedId) ?? streams[0] ?? null;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !active) return;

    if (el.srcObject !== active.stream) {
      el.srcObject = active.stream;
    }
    el.play().catch(() => {});

    const updateStats = () => {
      const vt = active.stream.getVideoTracks()[0];
      const settings = vt?.getSettings();
      const w = el.videoWidth || settings?.width;
      const h = el.videoHeight || settings?.height;
      const fps = settings?.frameRate ? Math.round(settings.frameRate) : null;
      if (w && h) {
        setStatsText(fps ? `${w}×${h} • ${fps} FPS` : `${w}×${h}`);
      } else {
        setStatsText('');
      }
    };

    updateStats();
    el.addEventListener('loadedmetadata', updateStats);
    el.addEventListener('resize', updateStats);
    const timer = window.setInterval(updateStats, 2500);

    return () => {
      el.removeEventListener('loadedmetadata', updateStats);
      el.removeEventListener('resize', updateStats);
      clearInterval(timer);
    };
  }, [active]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !active) return;
    // Always mute self screen preview to avoid echo/feedback
    el.muted = active.isSelf || deafened || streamMuted;
    el.volume = Math.max(0, Math.min(1, streamVolume));
  }, [active, deafened, streamMuted, streamVolume]);

  useEffect(() => {
    const el = videoRef.current as VideoWithSinkId | null;
    if (!el || !el.setSinkId || !outputDeviceId) return;
    el.setSinkId(outputDeviceId).catch(() => {});
  }, [outputDeviceId, active]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  if (!active) return null;

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await containerRef.current.requestFullscreen();
      }
    } catch {
      // ignore
    }
  };

  const togglePiP = async () => {
    const el = videoRef.current;
    if (!el) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if ('requestPictureInPicture' in el) {
        await el.requestPictureInPicture();
      }
    } catch {
      // ignore
    }
  };

  return (
    <div
      ref={containerRef}
      className="relative flex flex-col overflow-hidden rounded-xl border border-zinc-800 bg-black shadow-2xl"
    >
      {/* Stream switcher & info header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-950/90 px-3 py-2">
        <div className="flex items-center gap-2 overflow-x-auto">
          {streams.map((item) => {
            const isSelected = item.id === active.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onSelect(item.id);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  isSelected
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />
                <Monitor className="h-3.5 w-3.5" />
                <span>
                  {item.ownerName} {item.isSelf ? '(Senin Yayının)' : ''}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {statsText && (
            <span className="rounded bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-400 border border-zinc-800">
              {statsText}
            </span>
          )}
          {active.isSelf && (
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                onStopSelfStream();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600/90 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-500 transition cursor-pointer"
            >
              <StopCircle className="h-3.5 w-3.5" />
              Yayını Durdur
            </button>
          )}
        </div>
      </div>

      {/* Video canvas */}
      <div className="relative flex-1 min-h-[260px] max-h-[68vh] bg-black flex items-center justify-center">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          className={`h-full w-full ${
            isFullscreen ? 'max-h-screen' : 'max-h-[68vh]'
          } ${fitMode === 'cover' ? 'object-cover' : 'object-contain'}`}
        />

        {active.isSelf && (
          <div className="pointer-events-none absolute top-3 left-3 rounded-lg bg-zinc-950/80 px-2.5 py-1 text-xs text-zinc-300 border border-zinc-700/80 backdrop-blur">
            Kendi yayın önizlemen (yankı olmaması için ses kapalı)
          </div>
        )}
      </div>

      {/* Video toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/80 bg-zinc-950/95 px-3 py-2">
        <div className="flex items-center gap-2">
          {!active.isSelf && active.hasAudio ? (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setStreamMuted((m) => !m);
                }}
                className="rounded-lg p-1.5 text-zinc-300 hover:bg-zinc-800 cursor-pointer"
                title={streamMuted ? 'Yayın sesini aç' : 'Yayın sesini kapat'}
              >
                {streamMuted || deafened || streamVolume === 0 ? (
                  <VolumeX className="h-4 w-4 text-red-400" />
                ) : (
                  <Volume2 className="h-4 w-4 text-emerald-400" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                value={streamMuted ? 0 : Math.round(streamVolume * 100)}
                onChange={(e) => {
                  const val = Number(e.target.value) / 100;
                  setStreamVolume(val);
                  if (val > 0 && streamMuted) setStreamMuted(false);
                }}
                className="w-24 accent-emerald-500 cursor-pointer"
                title="Yayın sesi seviyesi"
              />
              <span className="text-xs font-mono text-zinc-400 w-9">
                {streamMuted || deafened ? '0%' : `${Math.round(streamVolume * 100)}%`}
              </span>
            </>
          ) : (
            <span className="text-xs text-zinc-500">
              {active.isSelf
                ? active.hasAudio
                  ? 'Yayın sesi arkadaşlarına iletiliyor'
                  : 'Yalnızca görüntü paylaşılıyor'
                : 'Bu yayında sistem sesi yok'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              setFitMode((m) => (m === 'contain' ? 'cover' : 'contain'));
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 cursor-pointer"
            title="Sığdır / Doldur"
          >
            {fitMode === 'contain' ? (
              <Expand className="h-3.5 w-3.5" />
            ) : (
              <Shrink className="h-3.5 w-3.5" />
            )}
            <span>{fitMode === 'contain' ? 'Sığdır' : 'Doldur'}</span>
          </button>

          {typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && (
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                void togglePiP();
              }}
              className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:bg-zinc-800 cursor-pointer"
              title="Küçük Pencere (Picture-in-Picture)"
            >
              <PictureInPicture2 className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              void toggleFullscreen();
            }}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:bg-zinc-800 cursor-pointer"
            title={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
