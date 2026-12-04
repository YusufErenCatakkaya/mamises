import { useState } from 'react';
import { Monitor, Volume2, X } from 'lucide-react';
import type { ScreenShareOptions, StreamPreset } from '../types';

interface StreamModalProps {
  open: boolean;
  onClose: () => void;
  onStart: (options: ScreenShareOptions) => Promise<void>;
  error: string | null;
}

const PRESETS: { id: StreamPreset; title: string; desc: string }[] = [
  { id: '720p30', title: '720p • 30 FPS', desc: 'Düşük internet / çok akıcı' },
  { id: '1080p30', title: '1080p • 30 FPS', desc: 'Keskin ekran / yazı ve kod' },
  { id: '1080p60', title: '1080p • 60 FPS', desc: 'Oyun ve akıcı video yayını' },
  { id: 'source', title: 'Kaynak (Maksimum)', desc: 'Ekranın doğal çözünürlüğü' },
];

export function StreamModal({ open, onClose, onStart, error }: StreamModalProps) {
  const [preset, setPreset] = useState<StreamPreset>('1080p30');
  const [withAudio, setWithAudio] = useState(true);
  const [starting, setStarting] = useState(false);

  if (!open) return null;

  const handleStart = async () => {
    setStarting(true);
    try {
      await onStart({ preset, withAudio });
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
          <div className="flex items-center gap-2">
            <Monitor className="h-5 w-5 text-emerald-400" />
            <h2 className="text-base font-semibold text-zinc-100">Yayın Aç</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2">
              Yayın Kalitesi
            </label>
            <div className="grid grid-cols-2 gap-2">
              {PRESETS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setPreset(item.id)}
                  className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                    preset === item.id
                      ? 'border-emerald-500 bg-emerald-500/15 text-zinc-100'
                      : 'border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700'
                  }`}
                >
                  <div className="text-sm font-semibold">{item.title}</div>
                  <div className="mt-0.5 text-xs text-zinc-400">{item.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 cursor-pointer">
            <div className="flex items-center gap-2.5">
              <Volume2 className="h-4 w-4 text-emerald-400" />
              <div>
                <div className="text-sm font-medium text-zinc-200">Yayın Sesini Paylaş</div>
                <div className="text-xs text-zinc-400">
                  Tarayıcı ekranında &quot;Sesi paylaş&quot; kutucuğunu da açık tutun
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={withAudio}
              onChange={(e) => setWithAudio(e.target.checked)}
              className="h-4 w-4 accent-emerald-500 cursor-pointer"
            />
          </label>

          {error && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-2 text-sm font-medium text-zinc-300 hover:bg-zinc-700 cursor-pointer"
            >
              İptal
            </button>
            <button
              type="button"
              disabled={starting}
              onClick={() => void handleStart()}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
            >
              {starting ? 'Ekran seçiliyor...' : 'Ekran Seç ve Başlat'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
