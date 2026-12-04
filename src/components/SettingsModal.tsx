import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Headphones,
  Mic,
  Settings,
  Shield,
  Volume2,
  X,
} from 'lucide-react';
import type { UserSettings } from '../types';
import { DEFAULT_ICE_SERVERS } from '../lib/webrtc';
import { KeybindButton } from './KeybindButton';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: UserSettings;
  onChange: (next: UserSettings) => void;
  micLevel?: number;
  onCapturingKeyChange?: (capturing: boolean) => void;
}

export function SettingsModal({
  open,
  onClose,
  settings,
  onChange,
  micLevel = 0,
  onCapturingKeyChange,
}: SettingsModalProps) {
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [iceTestStatus, setIceTestStatus] = useState<string | null>(null);
  const [iceTesting, setIceTesting] = useState(false);

  // Built-in mic loopback test
  const [testingMic, setTestingMic] = useState(false);
  const [testLevel, setTestLevel] = useState(0);
  const [testError, setTestError] = useState<string | null>(null);
  const testStreamRef = useRef<MediaStream | null>(null);
  const testAudioRef = useRef<HTMLAudioElement | null>(null);
  const testCtxRef = useRef<AudioContext | null>(null);
  const testTimerRef = useRef<number | null>(null);

  const supportsSinkId =
    typeof HTMLMediaElement !== 'undefined' &&
    'setSinkId' in HTMLMediaElement.prototype;

  useEffect(() => {
    if (!open) return;

    const loadDevices = async () => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        setInputs(list.filter((d) => d.kind === 'audioinput'));
        setOutputs(list.filter((d) => d.kind === 'audiooutput'));
      } catch {
        // ignore
      }
    };

    void loadDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', loadDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', loadDevices);
    };
  }, [open]);

  const stopMicTest = () => {
    if (testTimerRef.current !== null) {
      clearInterval(testTimerRef.current);
      testTimerRef.current = null;
    }
    if (testCtxRef.current) {
      testCtxRef.current.close().catch(() => {});
      testCtxRef.current = null;
    }
    if (testStreamRef.current) {
      testStreamRef.current.getTracks().forEach((t) => t.stop());
      testStreamRef.current = null;
    }
    if (testAudioRef.current) {
      testAudioRef.current.srcObject = null;
    }
    setTestingMic(false);
    setTestLevel(0);
  };

  useEffect(() => {
    if (!open) {
      stopMicTest();
    }
    return () => stopMicTest();
  }, [open]);

  const toggleMicTest = async () => {
    if (testingMic) {
      stopMicTest();
      return;
    }
    setTestError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId:
            settings.inputDeviceId !== 'default'
              ? { ideal: settings.inputDeviceId }
              : undefined,
          echoCancellation: settings.echoCancellation,
          noiseSuppression: settings.noiseSuppression,
          autoGainControl: settings.autoGainControl,
        },
        video: false,
      });
      testStreamRef.current = stream;

      if (testAudioRef.current) {
        testAudioRef.current.srcObject = stream;
        await testAudioRef.current.play().catch(() => {});
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const buf = new Uint8Array(new ArrayBuffer(analyser.fftSize));
        testCtxRef.current = ctx;
        testTimerRef.current = window.setInterval(() => {
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) {
            const v = (buf[i] - 128) / 128;
            sum += v * v;
          }
          setTestLevel(Math.min(100, Math.round(Math.sqrt(sum / buf.length) * 320)));
        }, 50);
      }

      setTestingMic(true);
    } catch {
      setTestError('Mikrofon testine başlanamadı. Tarayıcı iznini kontrol edin.');
    }
  };

  const runIceTest = async () => {
    setIceTesting(true);
    setIceTestStatus('STUN ve TURN sunucuları test ediliyor...');
    try {
      const iceServers: RTCIceServer[] = [];
      if (settings.turnUrl.trim()) {
        iceServers.push({
          urls: settings.turnUrl
            .split(',')
            .map((u) => u.trim())
            .filter(Boolean),
          username: settings.turnUsername.trim() || undefined,
          credential: settings.turnCredential.trim() || undefined,
        });
      }
      iceServers.push(...DEFAULT_ICE_SERVERS);

      const pc = new RTCPeerConnection({ iceServers });
      pc.createDataChannel('test');
      const types = new Set<string>();

      const done = new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 4500);
        pc.onicecandidate = (e) => {
          if (!e.candidate) {
            clearTimeout(timer);
            resolve();
            return;
          }
          const m = e.candidate.candidate.match(/\btyp\s+(\w+)/);
          if (m?.[1]) types.add(m[1]);
        };
      });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await done;
      pc.close();

      const hasStun = types.has('srflx');
      const hasTurn = types.has('relay');
      setIceTestStatus(
        `STUN (P2P): ${hasStun ? 'Aktif' : 'Bulunamadı'} | TURN (Relay): ${
          hasTurn ? 'Aktif' : 'Yanıt yok'
        } [${Array.from(types).join(', ') || 'yok'}]`
      );
    } catch {
      setIceTestStatus('Ağ testi çalıştırılamadı.');
    } finally {
      setIceTesting(false);
    }
  };

  if (!open) return null;

  const update = <K extends keyof UserSettings>(key: K, value: UserSettings[K]) => {
    onChange({ ...settings, [key]: value });
  };

  const displayLevel = testingMic ? testLevel : micLevel;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <audio ref={testAudioRef} autoPlay playsInline className="hidden" />
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2">
            <Settings className="h-5 w-5 text-emerald-400" />
            <h2 className="text-base font-semibold text-zinc-100">Ses &amp; Tuş Ayarları</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* Input Mode */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Konuşma Modu
            </h3>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => update('inputMode', 'ptt')}
                className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                  settings.inputMode === 'ptt'
                    ? 'border-emerald-500 bg-emerald-500/15 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700'
                }`}
              >
                <div className="text-sm font-semibold">Bas-Konuş (PTT)</div>
                <div className="mt-0.5 text-xs text-zinc-400">
                  Sadece atadığın tuşa basılı tutarken ses gider
                </div>
              </button>
              <button
                type="button"
                onClick={() => update('inputMode', 'vad')}
                className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                  settings.inputMode === 'vad'
                    ? 'border-emerald-500 bg-emerald-500/15 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700'
                }`}
              >
                <div className="text-sm font-semibold">Açık Mikrofon</div>
                <div className="mt-0.5 text-xs text-zinc-400">
                  Ses algılandığında otomatik iletir
                </div>
              </button>
            </div>
          </section>

          {/* Keybinds */}
          <section className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Tuş Atamaları (Klavye veya Mouse Yan Tuşları)
            </h3>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-zinc-200">Bas-Konuş Tuşu</div>
                <div className="text-xs text-zinc-500">Basılı tutarak konuşursun</div>
              </div>
              <KeybindButton
                value={settings.pttKey}
                onChange={(b) => {
                  if (b) update('pttKey', b);
                }}
                onCapturingChange={onCapturingKeyChange}
              />
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-zinc-800/80 pt-3">
              <div>
                <div className="text-sm font-medium text-zinc-200">Anlık Mikrofon Kapat/Aç</div>
                <div className="text-xs text-zinc-500">Tek tuşla anında susturur</div>
              </div>
              <KeybindButton
                value={settings.muteKey}
                onChange={(b) => update('muteKey', b)}
                allowClear
                onCapturingChange={onCapturingKeyChange}
              />
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-zinc-800/80 pt-3">
              <div>
                <div className="text-sm font-medium text-zinc-200">Kulaklık Kapat/Aç</div>
                <div className="text-xs text-zinc-500">İsteğe bağlı sağırlaştırma kısayolu</div>
              </div>
              <KeybindButton
                value={settings.deafenKey}
                onChange={(b) => update('deafenKey', b)}
                allowClear
                onCapturingChange={onCapturingKeyChange}
              />
            </div>

            {settings.inputMode === 'ptt' ? (
              <div className="border-t border-zinc-800/80 pt-3">
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-zinc-300 font-medium">
                    Bas-Konuş Bırakma Gecikmesi
                  </span>
                  <span className="font-mono text-emerald-400">
                    {settings.pttReleaseDelayMs} ms
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={500}
                  step={20}
                  value={settings.pttReleaseDelayMs}
                  onChange={(e) => update('pttReleaseDelayMs', Number(e.target.value))}
                  className="w-full accent-emerald-500 cursor-pointer"
                />
                <p className="mt-1 text-[11px] text-zinc-500">
                  Tuşu bıraktığında son hecenin kesilmemesi için küçük bir gecikme bırakır.
                </p>
              </div>
            ) : (
              <div className="border-t border-zinc-800/80 pt-3">
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-zinc-300 font-medium">
                    Ses Algılama Eşiği (0 = Sürekli Açık)
                  </span>
                  <span className="font-mono text-emerald-400">{settings.vadThreshold}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={60}
                  step={1}
                  value={settings.vadThreshold}
                  onChange={(e) => update('vadThreshold', Number(e.target.value))}
                  className="w-full accent-emerald-500 cursor-pointer"
                />
              </div>
            )}
          </section>

          {/* Devices & Mic Test */}
          <section className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Cihazlar &amp; Mikrofon Testi
            </h3>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium text-zinc-300 mb-1.5">
                <Mic className="h-3.5 w-3.5 text-zinc-400" />
                Mikrofon (Giriş)
              </label>
              <select
                value={settings.inputDeviceId}
                onChange={(e) => update('inputDeviceId', e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="default">Varsayılan Sistem Mikrofonu</option>
                {inputs.map((dev, idx) => (
                  <option key={dev.deviceId || idx} value={dev.deviceId}>
                    {dev.label || `Mikrofon ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>

            {supportsSinkId && (
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-zinc-300 mb-1.5">
                  <Headphones className="h-3.5 w-3.5 text-zinc-400" />
                  Kulaklık / Hoparlör (Çıkış)
                </label>
                <select
                  value={settings.outputDeviceId}
                  onChange={(e) => update('outputDeviceId', e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="default">Varsayılan Sistem Çıkışı</option>
                  {outputs.map((dev, idx) => (
                    <option key={dev.deviceId || idx} value={dev.deviceId}>
                      {dev.label || `Hoparlör ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Live level bar + loopback test */}
            <div className="pt-1 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-zinc-400">Canlı Mikrofon Seviyesi</span>
                <button
                  type="button"
                  onClick={() => void toggleMicTest()}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    testingMic
                      ? 'bg-red-600 text-white hover:bg-red-500'
                      : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700 border border-zinc-700'
                  }`}
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  {testingMic ? 'Testi Durdur' : 'Mikrofonu Test Et (Kendini Duy)'}
                </button>
              </div>

              <div className="relative h-3 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  className="h-full bg-emerald-500 transition-all duration-75"
                  style={{ width: `${Math.min(100, displayLevel)}%` }}
                />
                {settings.inputMode === 'vad' && settings.vadThreshold > 0 && (
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-amber-400"
                    style={{ left: `${settings.vadThreshold}%` }}
                    title={`Algılama eşiği: ${settings.vadThreshold}%`}
                  />
                )}
              </div>

              {testError && <p className="text-xs text-red-400">{testError}</p>}
            </div>
          </section>

          {/* Audio Processing Toggles */}
          <section className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-2">
              Ses İşleme &amp; Efektler
            </h3>
            {(
              [
                ['echoCancellation', 'Yankı İptali (Echo Cancellation)', 'Hoparlör yankısını engeller'],
                ['noiseSuppression', 'Gürültü Engelleme', 'Arka plan fan/klavye sesini azaltır'],
                ['autoGainControl', 'Otomatik Ses Dengesi (AGC)', 'Ses şiddetini dengeler'],
                ['soundEffects', 'Bas-Konuş & Bildirim Sesleri', 'Tuşa basınca kısa onay bip sesi çalar'],
              ] as const
            ).map(([key, title, desc]) => (
              <label
                key={key}
                className="flex items-center justify-between gap-3 py-1.5 cursor-pointer"
              >
                <div>
                  <div className="text-sm font-medium text-zinc-200">{title}</div>
                  <div className="text-xs text-zinc-500">{desc}</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings[key]}
                  onChange={(e) => update(key, e.target.checked)}
                  className="h-4 w-4 accent-emerald-500 cursor-pointer"
                />
              </label>
            ))}
          </section>

          {/* Optional Custom TURN server */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-950/50">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Shield className="h-3.5 w-3.5" />
                Gelişmiş Ağ / Özel TURN Sunucusu (İsteğe Bağlı)
              </span>
              {showAdvanced ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>
            {showAdvanced && (
              <div className="space-y-3 border-t border-zinc-800 px-4 py-3">
                <p className="text-xs text-zinc-500">
                  Varsayılan olarak ücretsiz STUN + TURN sunucuları dahildir. Çok kısıtlı ağlarda
                  kendi Metered / Coturn bilgilerinizi de girebilirsiniz.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={iceTesting}
                    onClick={() => void runIceTest()}
                    className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-700 disabled:opacity-50 cursor-pointer"
                  >
                    {iceTesting ? 'Test ediliyor...' : 'STUN / TURN Bağlantı Testi'}
                  </button>
                  {iceTestStatus && (
                    <span className="font-mono text-[11px] text-emerald-300">
                      {iceTestStatus}
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  placeholder="turn:ornek.turnsunucu.com:3478"
                  value={settings.turnUrl}
                  onChange={(e) => update('turnUrl', e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="Kullanıcı adı"
                    value={settings.turnUsername}
                    onChange={(e) => update('turnUsername', e.target.value)}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    type="password"
                    placeholder="Parola / Credential"
                    value={settings.turnCredential}
                    onChange={(e) => update('turnCredential', e.target.value)}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-zinc-800 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500 cursor-pointer"
          >
            Tamam
          </button>
        </div>
      </div>
    </div>
  );
}
