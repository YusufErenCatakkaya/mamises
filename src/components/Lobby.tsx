import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Headphones,
  Mic,
  Monitor,
  Settings,
  Shuffle,
  ShieldCheck,
} from 'lucide-react';
import type { UserSettings } from '../types';
import { generateRoomCode, normalizeRoomCode } from '../lib/settings';
import { KeybindButton } from './KeybindButton';

interface LobbyProps {
  initialRoomCode: string;
  settings: UserSettings;
  onSettingsChange: (next: UserSettings) => void;
  onJoin: (roomCode: string, nickname: string) => void;
  onOpenSettings: () => void;
}

export function Lobby({
  initialRoomCode,
  settings,
  onSettingsChange,
  onJoin,
  onOpenSettings,
}: LobbyProps) {
  const [nickname, setNickname] = useState(settings.nickname);
  const [roomCode, setRoomCode] = useState(initialRoomCode || '');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleanName = nickname.trim();
    if (!cleanName) {
      setError('Lütfen bir kullanıcı adı yaz.');
      return;
    }

    let finalRoom = normalizeRoomCode(roomCode);
    if (!finalRoom) {
      finalRoom = generateRoomCode();
      setRoomCode(finalRoom);
    }

    setError(null);
    onSettingsChange({ ...settings, nickname: cleanName });
    onJoin(finalRoom, cleanName);
  };

  const handleCreateRandom = () => {
    const code = generateRoomCode();
    setRoomCode(code);
    setError(null);
  };

  return (
    <div className="flex min-h-full flex-col items-center justify-center bg-zinc-950 px-4 py-10">
      <div className="w-full max-w-md space-y-6">
        {/* Header */}
        <div className="text-center space-y-2">
          <div className="mx-auto inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
            <Headphones className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-100">
            MamiSes
          </h1>
          <p className="text-sm text-zinc-400">
            Arkadaşınla anında sesli sohbet et, bas-konuş ayarla ve ekran yayını aç.
          </p>
        </div>

        {/* Main Card */}
        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-zinc-800 bg-zinc-900/90 p-6 shadow-2xl space-y-5"
        >
          <div className="space-y-1.5">
            <label htmlFor="nickname" className="block text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Kullanıcı Adın
            </label>
            <input
              id="nickname"
              type="text"
              maxLength={24}
              autoFocus
              placeholder="Örn: Mami"
              value={nickname}
              onChange={(e) => {
                setNickname(e.target.value);
                setError(null);
              }}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="roomCode" className="block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Oda Kodu
              </label>
              <button
                type="button"
                onClick={handleCreateRandom}
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
              >
                <Shuffle className="h-3.5 w-3.5" />
                Yeni Oda Oluştur
              </button>
            </div>
            <input
              id="roomCode"
              type="text"
              maxLength={32}
              placeholder="Boş bırakırsan otomatik oda açılır"
              value={roomCode}
              onChange={(e) => setRoomCode(normalizeRoomCode(e.target.value))}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 font-mono text-sm uppercase tracking-wider text-zinc-100 placeholder:font-sans placeholder:normal-case placeholder:tracking-normal placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
            />
            {initialRoomCode && (
              <p className="text-xs text-emerald-400">
                Davet linkinden oda kodu otomatik dolduruldu.
              </p>
            )}
          </div>

          {/* Quick PTT / Mic Mode selector */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Mikrofon Modu
              </span>
              <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => onSettingsChange({ ...settings, inputMode: 'ptt' })}
                  className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                    settings.inputMode === 'ptt'
                      ? 'bg-emerald-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Bas-Konuş
                </button>
                <button
                  type="button"
                  onClick={() => onSettingsChange({ ...settings, inputMode: 'vad' })}
                  className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                    settings.inputMode === 'vad'
                      ? 'bg-emerald-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Açık Mik
                </button>
              </div>
            </div>

            {settings.inputMode === 'ptt' && (
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-zinc-800/80">
                <span className="text-xs text-zinc-400">Bas-Konuş Tuşu:</span>
                <KeybindButton
                  compact
                  value={settings.pttKey}
                  onChange={(b) => {
                    if (b) onSettingsChange({ ...settings, pttKey: b });
                  }}
                />
              </div>
            )}
          </div>

          {error && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="submit"
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-500 active:scale-[0.99] transition cursor-pointer"
            >
              <span>{roomCode ? 'Odaya Katıl' : 'Oda Oluştur & Katıl'}</span>
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-xl border border-zinc-700 bg-zinc-800 px-3.5 py-3 text-zinc-300 hover:bg-zinc-700 transition cursor-pointer"
              title="Ses & Tuş Ayarları"
            >
              <Settings className="h-5 w-5" />
            </button>
          </div>
        </form>

        {/* Feature hints */}
        <div className="grid grid-cols-3 gap-2 text-center text-[11px] text-zinc-500">
          <div className="rounded-xl border border-zinc-900 bg-zinc-900/40 p-2.5 flex flex-col items-center gap-1">
            <Mic className="h-4 w-4 text-emerald-500/80" />
            <span>Bas-Konuş &amp; Anlık Sustur</span>
          </div>
          <div className="rounded-xl border border-zinc-900 bg-zinc-900/40 p-2.5 flex flex-col items-center gap-1">
            <Monitor className="h-4 w-4 text-emerald-500/80" />
            <span>1080p60 Ekran Yayını</span>
          </div>
          <div className="rounded-xl border border-zinc-900 bg-zinc-900/40 p-2.5 flex flex-col items-center gap-1">
            <ShieldCheck className="h-4 w-4 text-emerald-500/80" />
            <span>Doğrudan P2P Şifreli</span>
          </div>
        </div>
      </div>
    </div>
  );
}
