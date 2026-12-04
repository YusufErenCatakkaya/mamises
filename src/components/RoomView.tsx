import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  HeadphoneOff,
  Headphones,
  Link2,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  Radio,
  RefreshCw,
  Send,
  Settings,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  BrokerStatus,
  ChatMessage,
  PeerState,
  ScreenShareOptions,
  UserSettings,
} from '../types';
import { VoiceRoomEngine } from '../lib/webrtc';
import {
  isEditableTarget,
  matchesKeyboardBinding,
  matchesMouseBinding,
} from '../lib/keybinds';
import { buildRoomInviteUrl } from '../lib/settings';
import { KeybindButton } from './KeybindButton';
import { PeerAudio } from './PeerAudio';
import { ScreenStage, type ActiveStreamItem } from './ScreenStage';
import { StreamModal } from './StreamModal';

interface RoomViewProps {
  roomCode: string;
  settings: UserSettings;
  onSettingsChange: (next: UserSettings) => void;
  onLeave: () => void;
  onOpenSettings: () => void;
  isCapturingKey: boolean;
  onCapturingKeyChange: (capturing: boolean) => void;
  onMicLevelChange: (level: number) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}

export function RoomView({
  roomCode,
  settings,
  onSettingsChange,
  onLeave,
  onOpenSettings,
  isCapturingKey,
  onCapturingKeyChange,
  onMicLevelChange,
}: RoomViewProps) {
  const engineRef = useRef<VoiceRoomEngine | null>(null);
  const settingsRef = useRef(settings);
  const capturingRef = useRef(isCapturingKey);

  useEffect(() => {
    settingsRef.current = settings;
    void engineRef.current?.updateSettings(settings);
  }, [settings]);

  useEffect(() => {
    capturingRef.current = isCapturingKey;
  }, [isCapturingKey]);

  const [peers, setPeers] = useState<PeerState[]>([]);
  const [brokers, setBrokers] = useState<BrokerStatus[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [selfState, setSelfState] = useState({
    muted: false,
    deafened: false,
    pttActive: false,
    transmitting: false,
    speaking: false,
    micLevel: 0,
    hasMic: false,
    micError: null as string | null,
    localScreenStream: null as MediaStream | null,
    screenHasAudio: false,
  });

  // UI state
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);
  const [streamModalOpen, setStreamModalOpen] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [selectedStreamId, setSelectedStreamId] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [chatInput, setChatInput] = useState('');
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [unlockTrigger, setUnlockTrigger] = useState(0);
  const [mutedPttHint, setMutedPttHint] = useState(false);

  const chatOpenRef = useRef(chatOpen);
  useEffect(() => {
    chatOpenRef.current = chatOpen;
    if (chatOpen) setUnreadCount(0);
  }, [chatOpen]);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (chatOpen) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, chatOpen]);

  // Boot WebRTC engine for this room
  useEffect(() => {
    const engine = new VoiceRoomEngine(roomCode, settingsRef.current, {
      onPeersChange: (list) => setPeers(list),
      onSelfStateChange: (next) => {
        setSelfState(next);
        onMicLevelChange(next.micLevel);
      },
      onBrokersChange: (list) => setBrokers(list),
      onChatMessage: (msg) => {
        setMessages((prev) => [...prev.slice(-199), msg]);
        if (!chatOpenRef.current && !msg.system) {
          setUnreadCount((c) => c + 1);
        }
      },
    });
    engineRef.current = engine;
    void engine.start();

    return () => {
      engine.destroy();
      engineRef.current = null;
      onMicLevelChange(0);
    };
  }, [roomCode, onMicLevelChange]);

  // Global keyboard & mouse keybindings (PTT + Instant Mute + Deafen)
  useEffect(() => {
    let hintTimeout: number | null = null;
    const flashMutedHint = () => {
      setMutedPttHint(true);
      if (hintTimeout !== null) clearTimeout(hintTimeout);
      hintTimeout = window.setTimeout(() => setMutedPttHint(false), 1800);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (capturingRef.current) return;
      if (isEditableTarget(e.target)) return;

      const cur = settingsRef.current;
      const engine = engineRef.current;
      if (!engine) return;

      if (cur.inputMode === 'ptt' && matchesKeyboardBinding(cur.pttKey, e)) {
        e.preventDefault();
        if (!e.repeat) {
          engine.setPttPressed(true);
          setSelfState((s) => {
            if (s.muted || s.deafened) flashMutedHint();
            return s;
          });
        }
        return;
      }

      if (!e.repeat && matchesKeyboardBinding(cur.muteKey, e)) {
        e.preventDefault();
        engine.toggleMute();
        return;
      }

      if (!e.repeat && matchesKeyboardBinding(cur.deafenKey, e)) {
        e.preventDefault();
        engine.toggleDeafen();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (capturingRef.current) return;
      const cur = settingsRef.current;
      const engine = engineRef.current;
      if (!engine) return;

      if (cur.inputMode === 'ptt' && matchesKeyboardBinding(cur.pttKey, e)) {
        e.preventDefault();
        engine.setPttPressed(false);
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (capturingRef.current) return;
      const cur = settingsRef.current;
      const engine = engineRef.current;
      if (!engine) return;

      if (cur.inputMode === 'ptt' && matchesMouseBinding(cur.pttKey, e)) {
        e.preventDefault();
        engine.setPttPressed(true);
        setSelfState((s) => {
          if (s.muted || s.deafened) flashMutedHint();
          return s;
        });
        return;
      }

      if (matchesMouseBinding(cur.muteKey, e)) {
        e.preventDefault();
        engine.toggleMute();
        return;
      }

      if (matchesMouseBinding(cur.deafenKey, e)) {
        e.preventDefault();
        engine.toggleDeafen();
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (capturingRef.current) return;
      const cur = settingsRef.current;
      const engine = engineRef.current;
      if (!engine) return;

      if (cur.inputMode === 'ptt' && matchesMouseBinding(cur.pttKey, e)) {
        e.preventDefault();
        engine.setPttPressed(false);
      }
    };

    const handleAuxClick = (e: MouseEvent) => {
      const cur = settingsRef.current;
      if (
        matchesMouseBinding(cur.pttKey, e) ||
        matchesMouseBinding(cur.muteKey, e) ||
        matchesMouseBinding(cur.deafenKey, e)
      ) {
        e.preventDefault();
      }
    };

    const handleWindowBlur = () => {
      engineRef.current?.forceReleasePtt();
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        engineRef.current?.forceReleasePtt();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('auxclick', handleAuxClick);
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (hintTimeout !== null) clearTimeout(hintTimeout);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('auxclick', handleAuxClick);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Build active streams list (remote streams prioritized over own preview)
  const activeStreams = useMemo<ActiveStreamItem[]>(() => {
    const items: ActiveStreamItem[] = [];
    for (const peer of peers) {
      if (peer.screenStream) {
        items.push({
          id: peer.id,
          ownerName: peer.nickname,
          isSelf: false,
          stream: peer.screenStream,
          hasAudio: peer.streamHasAudio,
        });
      }
    }
    if (selfState.localScreenStream) {
      items.push({
        id: 'self',
        ownerName: settings.nickname || 'Sen',
        isSelf: true,
        stream: selfState.localScreenStream,
        hasAudio: selfState.screenHasAudio,
      });
    }
    return items;
  }, [peers, selfState.localScreenStream, selfState.screenHasAudio, settings.nickname]);

  const handleCopy = async (type: 'code' | 'link') => {
    const text = type === 'code' ? roomCode : buildRoomInviteUrl(roomCode);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedType(type);
      window.setTimeout(() => setCopiedType(null), 2000);
    } catch {
      // fallback prompt
      window.prompt(type === 'code' ? 'Oda Kodu:' : 'Davet Linki:', text);
    }
  };

  const handleStartStream = async (options: ScreenShareOptions) => {
    setStreamError(null);
    const res = await engineRef.current?.startScreenShare(options);
    if (res?.ok) {
      setStreamModalOpen(false);
    } else {
      setStreamError(res?.error || 'Ekran paylaşımı başlatılamadı.');
    }
  };

  const handleSendChat = (e: FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    engineRef.current?.sendChatMessage(chatInput);
    setChatInput('');
  };

  const handleAutoplayBlocked = useCallback(() => {
    setAutoplayBlocked(true);
  }, []);

  const handleUnlockAudio = () => {
    setAutoplayBlocked(false);
    setUnlockTrigger((n) => n + 1);
  };

  const connectedBrokerCount = brokers.filter((b) => b.connected).length;
  const totalBrokerCount = brokers.length;

  return (
    <div className="flex h-full flex-col bg-zinc-950 text-zinc-100">
      {/* Hidden native audio players for every remote peer */}
      {peers.map((peer) => (
        <PeerAudio
          key={peer.id}
          stream={peer.voiceStream}
          volume={peer.localVolume}
          muted={selfState.deafened || peer.localMuted}
          outputDeviceId={settings.outputDeviceId}
          onAutoplayBlocked={handleAutoplayBlocked}
          unlockTrigger={unlockTrigger}
        />
      ))}

      {/* Top Navigation Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/90 bg-zinc-900/80 px-4 py-2.5 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
              <Headphones className="h-4 w-4" />
            </span>
            <div className="leading-tight">
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm font-bold tracking-wider text-zinc-100">
                  {roomCode}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                  <Users className="h-3 w-3 text-emerald-400" />
                  {peers.length + 1}
                </span>
              </div>
              <div
                className="flex items-center gap-1.5 text-[11px] text-zinc-400"
                title={brokers
                  .map((b) => `${b.name}: ${b.connected ? 'Bağlı' : 'Bağlanıyor'}`)
                  .join('\n')}
              >
                {connectedBrokerCount > 0 ? (
                  <>
                    <Wifi className="h-3 w-3 text-emerald-400" />
                    <span>
                      Sinyal aktif ({connectedBrokerCount}/{totalBrokerCount})
                    </span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3 w-3 text-amber-400 animate-pulse" />
                    <span>Sinyal sunucusuna bağlanıyor...</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="hidden sm:flex items-center gap-1.5 pl-2 border-l border-zinc-800">
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                void handleCopy('link');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/90 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 transition cursor-pointer"
            >
              {copiedType === 'link' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Link Kopyalandı</span>
                </>
              ) : (
                <>
                  <Link2 className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Davet Linki</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                void handleCopy('code');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 transition cursor-pointer"
            >
              {copiedType === 'code' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Kopyalandı</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-zinc-400" />
                  <span>Kodu Kopyala</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              setChatOpen((o) => !o);
            }}
            className={`relative inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
              chatOpen
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            <MessageSquare className="h-4 w-4" />
            <span className="hidden sm:inline">Sohbet</span>
            {unreadCount > 0 && (
              <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-500 px-1 text-[10px] font-bold text-zinc-950">
                {unreadCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onOpenSettings();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 transition cursor-pointer"
            title="Ses & Tuş Ayarları"
          >
            <Settings className="h-4 w-4" />
            <span className="hidden sm:inline">Ayarlar</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onLeave();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/15 px-2.5 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/25 transition cursor-pointer"
            title="Odadan Ayrıl"
          >
            <LogOut className="h-4 w-4" />
            <span className="hidden sm:inline">Ayrıl</span>
          </button>
        </div>
      </header>

      {/* Banners (Autoplay / Mic Error / Muted PTT warning) */}
      {autoplayBlocked && (
        <div className="flex items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/15 px-4 py-2 text-xs text-amber-200">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            Tarayıcı otomatik sesi engelledi. Arkadaşlarının sesini duymak için tıkla:
          </span>
          <button
            type="button"
            onClick={handleUnlockAudio}
            className="rounded-lg bg-amber-500 px-3 py-1 font-semibold text-zinc-950 hover:bg-amber-400 cursor-pointer"
          >
            Sesi Etkinleştir
          </button>
        </div>
      )}

      {selfState.micError && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-200">
          <span className="flex items-center gap-2">
            <MicOff className="h-4 w-4 shrink-0 text-red-400" />
            {selfState.micError}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              void engineRef.current?.retryMicrophone();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-500/20 border border-red-500/40 px-2.5 py-1 font-semibold text-red-200 hover:bg-red-500/30 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Mikrofonu Tekrar Dene
          </button>
        </div>
      )}

      {mutedPttHint && (
        <div className="flex items-center justify-center gap-2 border-b border-amber-500/30 bg-amber-500/15 px-4 py-1.5 text-xs font-medium text-amber-200">
          <MicOff className="h-3.5 w-3.5" />
          Mikrofonun şu an kapalı! Konuşmak için önce mikrofonu aç
          {settings.muteKey ? ` (${settings.muteKey.label})` : ''}.
        </div>
      )}

      {/* Main Content + Collapsible Chat */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <main className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Active Screen Share Stage */}
          {activeStreams.length > 0 && (
            <ScreenStage
              streams={activeStreams}
              selectedId={selectedStreamId}
              onSelect={setSelectedStreamId}
              deafened={selfState.deafened}
              outputDeviceId={settings.outputDeviceId}
              onStopSelfStream={() => engineRef.current?.stopScreenShare()}
            />
          )}

          {/* Participants Grid */}
          <div
            className={`grid gap-3 ${
              activeStreams.length > 0
                ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
                : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
            }`}
          >
            {/* Self Card */}
            <div
              className={`rounded-2xl border bg-zinc-900/90 p-4 transition ${
                selfState.transmitting
                  ? 'border-emerald-500/70'
                  : 'border-zinc-800'
              }`}
            >
              <div className="flex items-center gap-3.5">
                <div
                  className={`relative flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-sm font-bold text-zinc-100 transition ${
                    selfState.speaking || selfState.pttActive ? 'speaking-ring bg-emerald-600/30 text-emerald-200' : ''
                  }`}
                >
                  {getInitials(settings.nickname || 'Sen')}
                  {selfState.localScreenStream && (
                    <span
                      className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-red-600 text-white border-2 border-zinc-900"
                      title="Yayın açık"
                    >
                      <Monitor className="h-2.5 w-2.5" />
                    </span>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-zinc-100">
                      {settings.nickname || 'Sen'}
                    </span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
                      SEN
                    </span>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                    {selfState.deafened ? (
                      <span className="inline-flex items-center gap-1 text-red-400 font-medium">
                        <HeadphoneOff className="h-3 w-3" /> Kulaklık Kapalı
                      </span>
                    ) : selfState.muted ? (
                      <span className="inline-flex items-center gap-1 text-red-400 font-medium">
                        <MicOff className="h-3 w-3" /> Mikrofon Kapalı
                      </span>
                    ) : !selfState.hasMic ? (
                      <span className="text-amber-400">Dinleyici Modu</span>
                    ) : selfState.transmitting ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                        <Radio className="h-3 w-3 animate-pulse" />
                        Ses Gidiyor
                      </span>
                    ) : settings.inputMode === 'ptt' ? (
                      <span className="text-zinc-400">
                        Bas-Konuş: <strong className="font-mono text-zinc-200">{settings.pttKey.label}</strong>
                      </span>
                    ) : (
                      <span className="text-zinc-400">Açık Mikrofon (Hazır)</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Self live mic meter */}
              <div className="mt-3 flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className={`h-full transition-all duration-75 ${
                      selfState.transmitting ? 'bg-emerald-500' : 'bg-zinc-600'
                    }`}
                    style={{ width: `${Math.min(100, selfState.micLevel)}%` }}
                  />
                </div>
                <span className="w-8 text-right font-mono text-[10px] text-zinc-500">
                  {selfState.transmitting ? 'CANLI' : 'SESSİZ'}
                </span>
              </div>
            </div>

            {/* Remote Peer Cards */}
            {peers.map((peer) => {
              const isConnected =
                peer.connectionState === 'connected' ||
                peer.iceState === 'connected' ||
                peer.iceState === 'completed';

              return (
                <div
                  key={peer.id}
                  className={`rounded-2xl border bg-zinc-900/90 p-4 transition ${
                    peer.speaking ? 'border-emerald-500/70' : 'border-zinc-800'
                  }`}
                >
                  <div className="flex items-center gap-3.5">
                    <div
                      className={`relative flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-sm font-bold text-zinc-100 transition ${
                        peer.speaking ? 'speaking-ring bg-emerald-600/30 text-emerald-200' : ''
                      }`}
                    >
                      {getInitials(peer.nickname)}
                      {peer.streaming && (
                        <button
                          type="button"
                          onClick={() => setSelectedStreamId(peer.id)}
                          className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-red-600 text-white border-2 border-zinc-900 cursor-pointer"
                          title="Yayını izle"
                        >
                          <Monitor className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold text-zinc-100">
                          {peer.nickname}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={`font-mono text-[11px] ${
                              !isConnected
                                ? 'text-amber-400'
                                : peer.pingMs !== null && peer.pingMs > 150
                                  ? 'text-amber-400'
                                  : 'text-emerald-400'
                            }`}
                            title={`Bağlantı: ${peer.connectionState} | ICE: ${peer.iceState} | Sinyal: ${peer.signalingState}`}
                          >
                            {!isConnected
                              ? peer.iceState === 'checking'
                                ? 'Ağ aranıyor...'
                                : peer.iceState === 'failed' || peer.connectionState === 'failed'
                                  ? 'Yeniden deneniyor...'
                                  : 'Bağlanıyor...'
                              : peer.pingMs !== null
                                ? `${peer.candidateType === 'relay' ? 'TURN · ' : ''}${peer.pingMs} ms`
                                : peer.candidateType === 'relay'
                                  ? 'Bağlı (TURN)'
                                  : 'Bağlı'}
                          </span>
                          {!isConnected && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.currentTarget.blur();
                                engineRef.current?.reconnectPeer(peer.id);
                              }}
                              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
                              title="Bağlantıyı yeniden başlat"
                            >
                              <RefreshCw className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                        {peer.deafened ? (
                          <span className="inline-flex items-center gap-1 text-red-400">
                            <HeadphoneOff className="h-3 w-3" /> Kulaklık Kapalı
                          </span>
                        ) : peer.muted ? (
                          <span className="inline-flex items-center gap-1 text-red-400">
                            <MicOff className="h-3 w-3" /> Susturulmuş
                          </span>
                        ) : peer.speaking ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                            <Radio className="h-3 w-3 animate-pulse" /> Konuşuyor
                          </span>
                        ) : (
                          <span className="text-zinc-500">
                            {peer.inputMode === 'ptt' ? 'Bas-Konuş' : 'Açık Mik'}
                          </span>
                        )}

                        {peer.streaming && (
                          <button
                            type="button"
                            onClick={() => setSelectedStreamId(peer.id)}
                            className="inline-flex items-center gap-1 rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-red-300 hover:bg-red-500/30 cursor-pointer"
                          >
                            <Monitor className="h-2.5 w-2.5" /> CANLI YAYIN
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Per-user volume control */}
                  <div className="mt-3 flex items-center gap-2 pt-2 border-t border-zinc-800/70">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.currentTarget.blur();
                        engineRef.current?.togglePeerLocalMute(peer.id);
                      }}
                      className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
                      title={peer.localMuted ? 'Bu kişinin sesini aç' : 'Bu kişiyi benim için sustur'}
                    >
                      {peer.localMuted || peer.localVolume === 0 ? (
                        <VolumeX className="h-4 w-4 text-red-400" />
                      ) : (
                        <Volume2 className="h-4 w-4 text-zinc-300" />
                      )}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={peer.localMuted ? 0 : Math.round(peer.localVolume * 100)}
                      onChange={(e) => {
                        const v = Number(e.target.value) / 100;
                        engineRef.current?.setPeerLocalVolume(peer.id, v);
                        if (v > 0 && peer.localMuted) {
                          engineRef.current?.togglePeerLocalMute(peer.id);
                        }
                      }}
                      className="flex-1 accent-emerald-500 cursor-pointer"
                      title={`${peer.nickname} ses seviyesi`}
                    />
                    <span className="w-9 text-right font-mono text-[11px] text-zinc-400">
                      {peer.localMuted ? '0%' : `${Math.round(peer.localVolume * 100)}%`}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Empty room invite prompt */}
          {peers.length === 0 && (
            <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-6 text-center space-y-3">
              <div className="text-sm font-medium text-zinc-200">
                Odada şu an sadece sen varsın. Arkadaşını davet et!
              </div>
              <p className="text-xs text-zinc-400">
                Aşağıdaki davet linkini veya <span className="font-mono text-zinc-200">{roomCode}</span> oda kodunu arkadaşına gönder, girdiği anda doğrudan sesli bağlanacaksınız.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    void handleCopy('link');
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
                >
                  {copiedType === 'link' ? (
                    <>
                      <Check className="h-4 w-4" />
                      Davet Linki Kopyalandı!
                    </>
                  ) : (
                    <>
                      <Link2 className="h-4 w-4" />
                      Davet Linkini Kopyala
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    void handleCopy('code');
                  }}
                  className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-700 cursor-pointer"
                >
                  <Copy className="h-4 w-4" />
                  Kodu Kopyala ({roomCode})
                </button>
              </div>
            </div>
          )}
        </main>

        {/* Collapsible Side Chat */}
        {chatOpen && (
          <aside className="flex w-80 max-w-[85vw] flex-col border-l border-zinc-800 bg-zinc-900/95">
            <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Oda Sohbeti
              </span>
              <button
                type="button"
                onClick={() => setChatOpen(false)}
                className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {messages.length === 0 && (
                <p className="text-center text-xs text-zinc-500 py-8">
                  Henüz mesaj yok. Link veya not paylaşabilirsin.
                </p>
              )}
              {messages.map((m) =>
                m.system ? (
                  <div
                    key={m.id}
                    className="text-center text-[11px] text-zinc-500 py-0.5"
                  >
                    {m.text}
                  </div>
                ) : (
                  <div key={m.id} className="rounded-xl bg-zinc-950/70 border border-zinc-800/80 px-3 py-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-emerald-400">
                        {m.senderName}
                      </span>
                      <span className="text-zinc-600">{formatTime(m.timestamp)}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-zinc-200 break-words whitespace-pre-wrap">
                      {m.text}
                    </p>
                  </div>
                )
              )}
              <div ref={chatEndRef} />
            </div>

            <form
              onSubmit={handleSendChat}
              className="flex items-center gap-2 border-t border-zinc-800 p-3"
            >
              <input
                type="text"
                placeholder="Mesaj yaz..."
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-lg bg-emerald-600 p-2 text-white hover:bg-emerald-500 cursor-pointer"
                title="Gönder"
              >
                <Send className="h-4 w-4" />
              </button>
            </form>
          </aside>
        )}
      </div>

      {/* Bottom Control Dock */}
      <footer className="border-t border-zinc-800 bg-zinc-900/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3">
          {/* Left: Mute + Deafen */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                engineRef.current?.toggleMute();
              }}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition cursor-pointer ${
                selfState.muted
                  ? 'bg-red-600 text-white hover:bg-red-500 shadow-lg shadow-red-900/30'
                  : 'border border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
              }`}
              title="Anlık mikrofonu kapat/aç"
            >
              {selfState.muted ? (
                <MicOff className="h-4 w-4" />
              ) : (
                <Mic className="h-4 w-4 text-emerald-400" />
              )}
              <span>{selfState.muted ? 'Mikrofon Kapalı' : 'Miki Kapat'}</span>
              {settings.muteKey && (
                <kbd className="hidden sm:inline rounded bg-black/30 px-1.5 py-0.5 font-mono text-[10px]">
                  {settings.muteKey.label}
                </kbd>
              )}
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                engineRef.current?.toggleDeafen();
              }}
              className={`inline-flex items-center gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold transition cursor-pointer ${
                selfState.deafened
                  ? 'bg-red-600 text-white hover:bg-red-500'
                  : 'border border-zinc-700 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
              }`}
              title="Tüm sesleri ve mikrofonu kapat"
            >
              {selfState.deafened ? (
                <HeadphoneOff className="h-4 w-4" />
              ) : (
                <Headphones className="h-4 w-4 text-zinc-300" />
              )}
              <span className="hidden md:inline">
                {selfState.deafened ? 'Sağırlaştırıldı' : 'Kulaklık'}
              </span>
            </button>
          </div>

          {/* Center: Push-to-Talk Live Hold + Quick Mode & Keybind */}
          <div className="flex flex-wrap items-center gap-2">
            {settings.inputMode === 'ptt' ? (
              <>
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.currentTarget.blur();
                    engineRef.current?.setPttPressed(true);
                  }}
                  onPointerUp={() => engineRef.current?.setPttPressed(false)}
                  onPointerLeave={() => engineRef.current?.setPttPressed(false)}
                  onPointerCancel={() => engineRef.current?.setPttPressed(false)}
                  className={`select-none inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition cursor-pointer ${
                    selfState.transmitting
                      ? 'bg-emerald-500 text-zinc-950 shadow-lg shadow-emerald-500/30 scale-[1.02]'
                      : selfState.muted || selfState.deafened
                        ? 'border border-zinc-800 bg-zinc-950 text-zinc-500'
                        : 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                  }`}
                >
                  <Radio className={`h-4 w-4 ${selfState.transmitting ? 'animate-pulse' : ''}`} />
                  <span>
                    {selfState.transmitting
                      ? 'KONUŞUYORSUN...'
                      : `Bas-Konuş (${settings.pttKey.label})`}
                  </span>
                </button>

                <KeybindButton
                  compact
                  value={settings.pttKey}
                  onChange={(b) => {
                    if (b) onSettingsChange({ ...settings, pttKey: b });
                  }}
                  onCapturingChange={onCapturingKeyChange}
                />
              </>
            ) : (
              <div
                className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
                  selfState.transmitting
                    ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                }`}
              >
                <Radio className={`h-4 w-4 ${selfState.transmitting ? 'animate-pulse' : ''}`} />
                <span>{selfState.transmitting ? 'Açık Mik (İletiliyor)' : 'Açık Mikrofon'}</span>
              </div>
            )}

            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                onSettingsChange({
                  ...settings,
                  inputMode: settings.inputMode === 'ptt' ? 'vad' : 'ptt',
                });
              }}
              className="rounded-xl border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-[11px] font-medium text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 cursor-pointer"
              title="Bas-Konuş ve Açık Mikrofon arasında geçiş yap"
            >
              {settings.inputMode === 'ptt' ? 'Açık Mik Geç' : 'Bas-Konuş Geç'}
            </button>
          </div>

          {/* Right: Screen Share */}
          <div className="flex items-center gap-2">
            {selfState.localScreenStream ? (
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  engineRef.current?.stopScreenShare();
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-red-500 transition cursor-pointer"
              >
                <MonitorOff className="h-4 w-4" />
                <span>Yayını Durdur</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setStreamError(null);
                  setStreamModalOpen(true);
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 transition cursor-pointer"
              >
                <Monitor className="h-4 w-4" />
                <span>Yayın Aç</span>
              </button>
            )}
          </div>
        </div>
      </footer>

      <StreamModal
        open={streamModalOpen}
        onClose={() => setStreamModalOpen(false)}
        onStart={handleStartStream}
        error={streamError}
      />
    </div>
  );
}
