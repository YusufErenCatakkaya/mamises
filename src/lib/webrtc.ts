import type {
  BrokerStatus,
  ChatMessage,
  LocalMediaMeta,
  PeerState,
  ScreenShareOptions,
  SelfVoiceStatus,
  SignalEnvelope,
  SignalPayload,
  StreamPreset,
  UserSettings,
} from '../types';
import { SignalingHub } from './signaling';
import { sounds, unlockAudioContext } from './sounds';

const PRESET_CONFIG: Record<
  StreamPreset,
  {
    width?: number;
    height?: number;
    frameRate: number;
    maxBitrate: number;
    contentHint: 'detail' | 'motion';
    degradationPreference: RTCDegradationPreference;
  }
> = {
  '720p30': {
    width: 1280,
    height: 720,
    frameRate: 30,
    maxBitrate: 2_500_000,
    contentHint: 'detail',
    degradationPreference: 'maintain-resolution',
  },
  '1080p30': {
    width: 1920,
    height: 1080,
    frameRate: 30,
    maxBitrate: 4_500_000,
    contentHint: 'detail',
    degradationPreference: 'maintain-resolution',
  },
  '1080p60': {
    width: 1920,
    height: 1080,
    frameRate: 60,
    maxBitrate: 8_000_000,
    contentHint: 'motion',
    degradationPreference: 'maintain-framerate',
  },
  source: {
    frameRate: 60,
    maxBitrate: 10_000_000,
    contentHint: 'motion',
    degradationPreference: 'balanced',
  },
};

// Reliable, fast public STUN servers (no dead/401 relays slowing down ICE gathering)
export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

function generatePeerId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 14);
  }
  return Math.random().toString(36).slice(2, 16);
}

interface TrackEntry {
  track: MediaStreamTrack;
  streamId: string | null;
}

interface PeerContext {
  id: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  polite: boolean;
  initialHandshakeDone: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  opQueue: Promise<void>;
  pendingIce: RTCIceCandidateInit[];
  micSender: RTCRtpSender | null;
  screenSenders: RTCRtpSender[];
  remoteTracks: Map<string, TrackEntry>;
  remoteMeta: LocalMediaMeta;
  iceRestartTimer: number | null;
  createdAt: number;
  lastOfferSentAt: number;
  reconnectAttempts: number;
  lastSeenAt: number;
  state: PeerState;
}

export interface EngineCallbacks {
  onPeersChange: (peers: PeerState[]) => void;
  onSelfStateChange: (state: {
    muted: boolean;
    deafened: boolean;
    pttActive: boolean;
    transmitting: boolean;
    speaking: boolean;
    micLevel: number;
    hasMic: boolean;
    micError: string | null;
    localScreenStream: MediaStream | null;
    screenHasAudio: boolean;
  }) => void;
  onBrokersChange: (brokers: BrokerStatus[]) => void;
  onChatMessage: (msg: ChatMessage) => void;
}

export class VoiceRoomEngine {
  readonly selfId: string;
  readonly roomCode: string;

  private settings: UserSettings;
  private callbacks: EngineCallbacks;
  private signaling: SignalingHub;
  private peers: Map<string, PeerContext> = new Map();
  private dynamicIceServers: RTCIceServer[] = [];

  // Audio state
  private rawMicStream: MediaStream | null = null;
  private txMicTrack: MediaStreamTrack | null = null;
  private monitorMicTrack: MediaStreamTrack | null = null;
  private monitorCtx: AudioContext | null = null;
  private monitorAnalyser: AnalyserNode | null = null;
  private monitorData: Uint8Array<ArrayBuffer> | null = null;
  private monitorTimer: number | null = null;
  private hasMic = false;
  private micError: string | null = null;

  // Voice control state
  private muted = false;
  private deafened = false;
  private mutedBeforeDeafen = false;
  private pttHeld = false;
  private pttActive = false;
  private pttReleaseTimer: number | null = null;
  private vadOpenUntil = 0;
  private transmitting = false;
  private speaking = false;
  private micLevel = 0;

  // Screen share state
  private localScreenStream: MediaStream | null = null;
  private screenHasAudio = false;
  private screenPreset: StreamPreset = '1080p30';

  // Timers & lifecycle
  private heartbeatTimer: number | null = null;
  private joinBeaconCount = 0;
  private destroyed = false;
  private beforeUnloadHandler: () => void;

  constructor(roomCode: string, settings: UserSettings, callbacks: EngineCallbacks) {
    this.selfId = generatePeerId();
    this.roomCode = roomCode;
    this.settings = { ...settings };
    this.callbacks = callbacks;

    this.signaling = new SignalingHub(roomCode, this.selfId, {
      onMessage: (env) => void this.handleSignal(env),
      onBrokerStatusChange: (statuses) => this.callbacks.onBrokersChange(statuses),
      onAnyBrokerConnected: () => {
        void this.broadcastJoin();
      },
    });

    this.beforeUnloadHandler = () => {
      this.sendLeaveSync();
    };
  }

  async start(): Promise<void> {
    unlockAudioContext();
    await Promise.all([this.initMicrophone(), this.loadDynamicIceServers()]);
    if (this.destroyed) return;

    this.updateTransmission(true);

    window.addEventListener('beforeunload', this.beforeUnloadHandler);
    window.addEventListener('pagehide', this.beforeUnloadHandler);

    await this.signaling.connect();
    await this.broadcastJoin();

    this.heartbeatTimer = window.setInterval(() => this.runHeartbeat(), 3_000);
    this.emitSelfState();
  }

  private async loadDynamicIceServers(): Promise<void> {
    const meteredDomain = (import.meta.env.VITE_METERED_DOMAIN as string | undefined)?.trim();
    const meteredApiKey = (import.meta.env.VITE_METERED_API_KEY as string | undefined)?.trim();
    if (!meteredDomain || !meteredApiKey) return;

    try {
      const url = `https://${meteredDomain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredApiKey)}`;
      const res = await fetch(url);
      if (!res.ok) return;
      const list = (await res.json()) as RTCIceServer[];
      if (Array.isArray(list) && list.length > 0) {
        this.dynamicIceServers = list;
      }
    } catch {
      // Fallback to default STUN + OpenRelay TURN
    }
  }

  private getIceServers(): RTCIceServer[] {
    const servers: RTCIceServer[] = [];

    // Highest priority: user custom TURN in Settings
    if (this.settings.turnUrl.trim()) {
      servers.push({
        urls: this.settings.turnUrl
          .split(',')
          .map((u) => u.trim())
          .filter(Boolean),
        username: this.settings.turnUsername.trim() || undefined,
        credential: this.settings.turnCredential.trim() || undefined,
      });
    }

    // Second priority: Vercel env TURN / Metered dynamic TURN
    const envTurnUrl = (import.meta.env.VITE_TURN_URL as string | undefined)?.trim();
    const envTurnUser = (import.meta.env.VITE_TURN_USERNAME as string | undefined)?.trim();
    const envTurnCred = (import.meta.env.VITE_TURN_CREDENTIAL as string | undefined)?.trim();
    if (envTurnUrl) {
      servers.push({
        urls: envTurnUrl
          .split(',')
          .map((u) => u.trim())
          .filter(Boolean),
        username: envTurnUser || undefined,
        credential: envTurnCred || undefined,
      });
    }

    if (this.dynamicIceServers.length > 0) {
      servers.push(...this.dynamicIceServers);
    }

    // Built-in STUN + OpenRelay TURN relays (handles CGNAT & Symmetric NAT out of the box)
    servers.push(...DEFAULT_ICE_SERVERS);

    return servers;
  }

  private getLocalMediaMeta(): LocalMediaMeta {
    const videoTrack = this.localScreenStream?.getVideoTracks()[0] ?? null;
    const audioTrack = this.localScreenStream?.getAudioTracks()[0] ?? null;
    return {
      micStreamId: this.rawMicStream?.id ?? null,
      screenStreamId: this.localScreenStream?.id ?? null,
      screenVideoTrackId: videoTrack?.id ?? null,
      screenAudioTrackId: audioTrack?.id ?? null,
      streaming: Boolean(this.localScreenStream),
      streamHasAudio: Boolean(audioTrack),
    };
  }

  private getSelfVoiceStatus(): SelfVoiceStatus {
    return {
      nickname: this.settings.nickname || 'Misafir',
      muted: this.muted,
      deafened: this.deafened,
      inputMode: this.settings.inputMode,
      pttActive: this.pttActive,
      speaking: this.speaking,
      streaming: Boolean(this.localScreenStream),
      streamHasAudio: this.screenHasAudio,
    };
  }

  private async initMicrophone(): Promise<void> {
    this.stopMicMonitor();
    this.stopOldMicTracks();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.hasMic = false;
      this.micError = 'Tarayıcı mikrofon erişimini desteklemiyor (HTTPS gerekli).';
      this.emitSelfState();
      return;
    }

    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: this.settings.echoCancellation,
      noiseSuppression: this.settings.noiseSuppression,
      autoGainControl: this.settings.autoGainControl,
    };

    if (this.settings.inputDeviceId && this.settings.inputDeviceId !== 'default') {
      audioConstraints.deviceId = { ideal: this.settings.inputDeviceId };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
      if (this.destroyed) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const track = stream.getAudioTracks()[0];
      if (!track) {
        throw new Error('Mikrofon ses kanalı bulunamadı.');
      }

      this.rawMicStream = stream;
      this.txMicTrack = track;
      try {
        this.monitorMicTrack = track.clone();
      } catch {
        this.monitorMicTrack = null;
      }
      this.hasMic = true;
      this.micError = null;

      this.startMicMonitor(this.monitorMicTrack ?? track);
      this.updateTransmission(true);

      // Hot-swap track on all active peers without dropping the call
      for (const ctx of this.peers.values()) {
        if (ctx.micSender) {
          try {
            await ctx.micSender.replaceTrack(track);
          } catch {
            // fallback
          }
        } else {
          const audioTransceiver = ctx.pc
            .getTransceivers()
            .find(
              (t) =>
                t.receiver.track?.kind === 'audio' &&
                !ctx.screenSenders.includes(t.sender)
            );
          if (audioTransceiver) {
            try {
              audioTransceiver.direction = 'sendrecv';
              await audioTransceiver.sender.replaceTrack(track);
              ctx.micSender = audioTransceiver.sender;
            } catch {
              ctx.micSender = ctx.pc.addTrack(track, stream);
            }
          } else {
            ctx.micSender = ctx.pc.addTrack(track, stream);
          }
        }
      }

      this.broadcastMediaMeta();
      this.emitSelfState();
    } catch (err) {
      const message =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Mikrofon izni reddedildi. Dinleyici modundasınız.'
          : err instanceof DOMException && err.name === 'NotFoundError'
            ? 'Mikrofon cihazı bulunamadı. Dinleyici modundasınız.'
            : 'Mikrofon başlatılamadı. Dinleyici modundasınız.';
      this.hasMic = false;
      this.micError = message;
      this.emitSelfState();
    }
  }

  async retryMicrophone(): Promise<void> {
    await this.initMicrophone();
  }

  private stopOldMicTracks(): void {
    if (this.txMicTrack) {
      try {
        this.txMicTrack.stop();
      } catch {
        // ignore
      }
      this.txMicTrack = null;
    }
    if (this.monitorMicTrack) {
      try {
        this.monitorMicTrack.stop();
      } catch {
        // ignore
      }
      this.monitorMicTrack = null;
    }
    this.rawMicStream = null;
  }

  private startMicMonitor(monitorTrack: MediaStreamTrack): void {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(new MediaStream([monitorTrack]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.45;
      source.connect(analyser);

      this.monitorCtx = ctx;
      this.monitorAnalyser = analyser;
      this.monitorData = new Uint8Array(new ArrayBuffer(analyser.fftSize));

      this.monitorTimer = window.setInterval(() => {
        if (this.destroyed || !this.monitorAnalyser || !this.monitorData) return;
        if (this.monitorCtx?.state === 'suspended') {
          this.monitorCtx.resume().catch(() => {});
        }
        this.monitorAnalyser.getByteTimeDomainData(this.monitorData);
        let sumSq = 0;
        for (let i = 0; i < this.monitorData.length; i++) {
          const v = (this.monitorData[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / this.monitorData.length);
        const level = Math.min(100, Math.round(rms * 320));
        this.micLevel = level;

        const now = performance.now();
        if (this.settings.inputMode === 'vad') {
          const threshold = this.settings.vadThreshold;
          if (threshold === 0 || level >= threshold) {
            this.vadOpenUntil = now + 360;
          }
        }

        const prevSpeaking = this.speaking;
        this.updateTransmission(false);

        const nextSpeaking = this.transmitting && (level >= 4 || this.pttActive);
        this.speaking = nextSpeaking;

        if (prevSpeaking !== nextSpeaking) {
          this.broadcastState();
        }
        this.emitSelfState();
      }, 60);
    } catch {
      // ignore analyser failure
    }
  }

  private stopMicMonitor(): void {
    if (this.monitorTimer !== null) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
    if (this.monitorCtx) {
      this.monitorCtx.close().catch(() => {});
      this.monitorCtx = null;
    }
    this.monitorAnalyser = null;
    this.monitorData = null;
  }

  private updateTransmission(broadcastIfChanged: boolean): void {
    const now = performance.now();
    const canTransmit =
      this.hasMic &&
      !this.muted &&
      !this.deafened &&
      (this.settings.inputMode === 'ptt'
        ? this.pttActive
        : this.settings.vadThreshold === 0 || now < this.vadOpenUntil);

    const changed = canTransmit !== this.transmitting;
    this.transmitting = canTransmit;

    if (this.txMicTrack && this.txMicTrack.enabled !== canTransmit) {
      this.txMicTrack.enabled = canTransmit;
    }

    if (!canTransmit && this.speaking) {
      this.speaking = false;
      if (broadcastIfChanged) this.broadcastState();
    } else if (changed && broadcastIfChanged) {
      this.broadcastState();
    }
  }

  // --- User Controls ---

  setPttPressed(pressed: boolean): void {
    if (this.settings.inputMode !== 'ptt') return;
    if (pressed === this.pttHeld) return;
    this.pttHeld = pressed;

    if (pressed) {
      if (this.pttReleaseTimer !== null) {
        clearTimeout(this.pttReleaseTimer);
        this.pttReleaseTimer = null;
      }
      if (!this.pttActive) {
        this.pttActive = true;
        if (!this.muted && !this.deafened && this.hasMic) {
          sounds.pttOn(this.settings.soundEffects);
        }
        this.updateTransmission(true);
        this.broadcastState();
        this.emitSelfState();
      }
    } else {
      const delay = Math.max(0, this.settings.pttReleaseDelayMs);
      if (delay === 0 || this.muted || this.deafened) {
        this.finishPttRelease();
      } else {
        if (this.pttReleaseTimer !== null) {
          clearTimeout(this.pttReleaseTimer);
        }
        this.pttReleaseTimer = window.setTimeout(() => {
          this.pttReleaseTimer = null;
          if (!this.pttHeld) {
            this.finishPttRelease();
          }
        }, delay);
      }
    }
  }

  private finishPttRelease(): void {
    if (!this.pttActive) return;
    this.pttActive = false;
    if (!this.muted && !this.deafened && this.hasMic) {
      sounds.pttOff(this.settings.soundEffects);
    }
    this.updateTransmission(true);
    this.broadcastState();
    this.emitSelfState();
  }

  forceReleasePtt(): void {
    if (this.pttReleaseTimer !== null) {
      clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = null;
    }
    this.pttHeld = false;
    if (this.pttActive) {
      this.pttActive = false;
      this.updateTransmission(true);
      this.broadcastState();
      this.emitSelfState();
    }
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;

    if (muted) {
      if (this.pttReleaseTimer !== null) {
        clearTimeout(this.pttReleaseTimer);
        this.pttReleaseTimer = null;
      }
      this.pttActive = false;
      this.pttHeld = false;
      sounds.mute(this.settings.soundEffects);
    } else {
      if (this.deafened) {
        this.deafened = false;
      }
      sounds.unmute(this.settings.soundEffects);
    }

    this.updateTransmission(true);
    this.broadcastState();
    this.emitSelfState();
  }

  toggleMute(): void {
    this.setMuted(!this.muted);
  }

  setDeafened(deafened: boolean): void {
    if (this.deafened === deafened) return;
    this.deafened = deafened;

    if (deafened) {
      this.mutedBeforeDeafen = this.muted;
      this.muted = true;
      this.forceReleasePtt();
      sounds.deafen(this.settings.soundEffects);
    } else {
      this.muted = this.mutedBeforeDeafen;
      sounds.undeafen(this.settings.soundEffects);
    }

    this.updateTransmission(true);
    this.broadcastState();
    this.emitSelfState();
  }

  toggleDeafen(): void {
    this.setDeafened(!this.deafened);
  }

  async updateSettings(next: UserSettings): Promise<void> {
    const micChanged =
      next.inputDeviceId !== this.settings.inputDeviceId ||
      next.echoCancellation !== this.settings.echoCancellation ||
      next.noiseSuppression !== this.settings.noiseSuppression ||
      next.autoGainControl !== this.settings.autoGainControl;

    const turnChanged =
      next.turnUrl !== this.settings.turnUrl ||
      next.turnUsername !== this.settings.turnUsername ||
      next.turnCredential !== this.settings.turnCredential;

    const modeOrNameChanged =
      next.inputMode !== this.settings.inputMode ||
      next.nickname !== this.settings.nickname;

    this.settings = { ...next };

    if (next.inputMode !== 'ptt') {
      this.forceReleasePtt();
    }

    if (micChanged) {
      await this.initMicrophone();
    } else {
      this.updateTransmission(true);
    }

    if (turnChanged) {
      for (const peerId of Array.from(this.peers.keys())) {
        this.reconnectPeer(peerId);
      }
    }

    if (modeOrNameChanged) {
      this.broadcastState();
    }
    this.emitSelfState();
  }

  // --- Screen Sharing ---

  async startScreenShare(options: ScreenShareOptions): Promise<{ ok: boolean; error?: string }> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      return { ok: false, error: 'Tarayıcı ekran paylaşımını desteklemiyor.' };
    }

    if (this.localScreenStream) {
      this.stopScreenShare();
    }

    const cfg = PRESET_CONFIG[options.preset];
    this.screenPreset = options.preset;

    const videoConstraints: MediaTrackConstraints = {
      frameRate: { ideal: cfg.frameRate, max: cfg.frameRate },
      ...(cfg.width && cfg.height
        ? {
            width: { ideal: cfg.width, max: cfg.width },
            height: { ideal: cfg.height, max: cfg.height },
          }
        : {}),
    };

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints,
        audio: options.withAudio
          ? {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            }
          : false,
      });

      if (this.destroyed) {
        stream.getTracks().forEach((t) => t.stop());
        return { ok: false, error: 'Odadan çıkıldı.' };
      }

      const videoTrack = stream.getVideoTracks()[0];
      if (!videoTrack) {
        stream.getTracks().forEach((t) => t.stop());
        return { ok: false, error: 'Ekran görüntüsü alınamadı.' };
      }

      if ('contentHint' in videoTrack) {
        videoTrack.contentHint = cfg.contentHint;
      }

      videoTrack.onended = () => {
        this.stopScreenShare();
      };

      this.localScreenStream = stream;
      this.screenHasAudio = stream.getAudioTracks().length > 0;

      this.broadcastMediaMeta();
      this.broadcastState();

      for (const ctx of this.peers.values()) {
        this.attachLocalScreenToPeer(ctx);
      }

      sounds.streamStart(this.settings.soundEffects);
      this.emitSelfState();
      return { ok: true };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        return { ok: false, error: 'Ekran paylaşımı iptal edildi.' };
      }
      return { ok: false, error: 'Ekran paylaşımı başlatılamadı.' };
    }
  }

  private attachLocalScreenToPeer(ctx: PeerContext): void {
    if (!this.localScreenStream) return;
    const cfg = PRESET_CONFIG[this.screenPreset];
    for (const track of this.localScreenStream.getTracks()) {
      const sender = ctx.pc.addTrack(track, this.localScreenStream);
      ctx.screenSenders.push(sender);

      if (track.kind === 'video') {
        void this.applyVideoSenderParams(sender, cfg.maxBitrate, cfg.degradationPreference);
      }
    }
  }

  private async applyVideoSenderParams(
    sender: RTCRtpSender,
    maxBitrate: number,
    degradationPreference: RTCDegradationPreference
  ): Promise<void> {
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = maxBitrate;
      params.degradationPreference = degradationPreference;
      await sender.setParameters(params);
    } catch {
      // ignore pre-negotiation restriction
    }
  }

  stopScreenShare(): void {
    if (!this.localScreenStream) return;

    const stream = this.localScreenStream;
    this.localScreenStream = null;
    this.screenHasAudio = false;

    for (const ctx of this.peers.values()) {
      for (const sender of ctx.screenSenders) {
        try {
          ctx.pc.removeTrack(sender);
        } catch {
          // ignore
        }
      }
      ctx.screenSenders = [];
    }

    stream.getTracks().forEach((t) => {
      t.onended = null;
      try {
        t.stop();
      } catch {
        // ignore
      }
    });

    this.broadcastMediaMeta();
    this.broadcastState();
    this.emitSelfState();
  }

  // --- Per-Peer Local Controls ---

  setPeerLocalVolume(peerId: string, volume: number): void {
    const ctx = this.peers.get(peerId);
    if (!ctx) return;
    ctx.state.localVolume = Math.max(0, Math.min(1, volume));
    this.emitPeers();
  }

  togglePeerLocalMute(peerId: string): void {
    const ctx = this.peers.get(peerId);
    if (!ctx) return;
    ctx.state.localMuted = !ctx.state.localMuted;
    this.emitPeers();
  }

  reconnectPeer(peerId: string): void {
    const ctx = this.peers.get(peerId);
    if (!ctx || this.destroyed) return;
    this.resetPeerConnection(ctx);
  }

  // --- Chat ---

  sendChatMessage(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const msg: ChatMessage = {
      id: `${this.selfId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      senderId: this.selfId,
      senderName: this.settings.nickname || 'Misafir',
      text: trimmed,
      timestamp: Date.now(),
    };
    this.callbacks.onChatMessage(msg);

    const payload: SignalPayload = {
      type: 'chat',
      id: msg.id,
      senderName: msg.senderName,
      text: msg.text,
      timestamp: msg.timestamp,
    };

    for (const ctx of this.peers.values()) {
      this.sendToPeer(ctx, payload);
    }
  }

  // --- Signaling & Peer Mesh ---

  private enqueuePeerOp(ctx: PeerContext, op: () => Promise<void>): void {
    ctx.opQueue = ctx.opQueue
      .then(async () => {
        if (this.destroyed || this.peers.get(ctx.id) !== ctx) return;
        await op();
      })
      .catch((err) => {
        console.warn('[MamiSes] Peer op error:', err);
      });
  }

  private async broadcastJoin(): Promise<void> {
    await this.signaling.send('*', {
      type: 'join',
      nickname: this.settings.nickname || 'Misafir',
      status: this.getSelfVoiceStatus(),
      mediaMeta: this.getLocalMediaMeta(),
    });
  }

  private broadcastState(): void {
    const payload: SignalPayload = {
      type: 'state',
      status: this.getSelfVoiceStatus(),
    };
    for (const ctx of this.peers.values()) {
      this.sendToPeer(ctx, payload);
    }
  }

  private broadcastMediaMeta(): void {
    const payload: SignalPayload = {
      type: 'media-meta',
      mediaMeta: this.getLocalMediaMeta(),
    };
    for (const ctx of this.peers.values()) {
      this.sendToPeer(ctx, payload);
    }
  }

  private sendToPeer(ctx: PeerContext, payload: SignalPayload, forceSignaling = false): void {
    if (!forceSignaling && ctx.dc && ctx.dc.readyState === 'open') {
      try {
        ctx.dc.send(JSON.stringify(payload));
        return;
      } catch {
        // fallback to signaling hub
      }
    }
    void this.signaling.send(ctx.id, payload);
  }

  private async handleSignal(envelope: SignalEnvelope): Promise<void> {
    if (this.destroyed) return;
    const { from, payload } = envelope;

    if (payload.type === 'join') {
      const isNew = !this.peers.has(from);
      const ctx = this.ensurePeer(from, payload.nickname, payload.status, payload.mediaMeta);
      ctx.lastSeenAt = Date.now();

      await this.signaling.send(from, {
        type: 'hello',
        nickname: this.settings.nickname || 'Misafir',
        status: this.getSelfVoiceStatus(),
        mediaMeta: this.getLocalMediaMeta(),
      });

      // If peer re-announced join while our previous connection wasn't established, nudge offer from impolite side
      if (!isNew && !ctx.polite && !this.isPeerConnected(ctx) && ctx.pc.signalingState === 'stable') {
        this.enqueuePeerOp(ctx, () => this.createAndSendOffer(ctx, true));
      }

      if (isNew) {
        this.emitSystemChat(`${payload.nickname} odaya katıldı.`);
        sounds.join(this.settings.soundEffects);
      }
      return;
    }

    if (payload.type === 'hello') {
      const isNew = !this.peers.has(from);
      const ctx = this.ensurePeer(from, payload.nickname, payload.status, payload.mediaMeta);
      ctx.lastSeenAt = Date.now();
      if (isNew) {
        this.emitSystemChat(`${payload.nickname} odada.`);
        sounds.join(this.settings.soundEffects);
      }
      return;
    }

    if (payload.type === 'leave') {
      this.removePeer(from, true);
      return;
    }

    let ctx = this.peers.get(from);
    if (!ctx) {
      if (payload.type === 'offer' || payload.type === 'ice') {
        ctx = this.ensurePeer(from, 'Katılımcı');
      } else {
        return;
      }
    }

    ctx.lastSeenAt = Date.now();
    this.dispatchPeerPayload(ctx, payload);
  }

  private isPeerConnected(ctx: PeerContext): boolean {
    return (
      ctx.pc.connectionState === 'connected' ||
      ctx.pc.iceConnectionState === 'connected' ||
      ctx.pc.iceConnectionState === 'completed'
    );
  }

  private createPeerConnection(): RTCPeerConnection {
    return new RTCPeerConnection({
      iceServers: this.getIceServers(),
      iceCandidatePoolSize: 6,
    });
  }

  private ensurePeer(
    peerId: string,
    nickname: string,
    initialStatus?: SelfVoiceStatus,
    initialMeta?: LocalMediaMeta
  ): PeerContext {
    const existing = this.peers.get(peerId);
    if (existing) {
      if (nickname && nickname !== 'Katılımcı') existing.state.nickname = nickname;
      if (initialStatus) this.applyPeerStatus(existing, initialStatus);
      if (initialMeta) {
        existing.remoteMeta = initialMeta;
        this.rebuildRemoteStreams(existing);
      }
      this.emitPeers();
      return existing;
    }

    const polite = this.selfId < peerId;
    const pc = this.createPeerConnection();

    const ctx: PeerContext = {
      id: peerId,
      pc,
      dc: null,
      polite,
      initialHandshakeDone: false,
      makingOffer: false,
      ignoreOffer: false,
      opQueue: Promise.resolve(),
      pendingIce: [],
      micSender: null,
      screenSenders: [],
      remoteTracks: new Map(),
      remoteMeta: initialMeta ?? {
        micStreamId: null,
        screenStreamId: null,
        screenVideoTrackId: null,
        screenAudioTrackId: null,
        streaming: false,
        streamHasAudio: false,
      },
      iceRestartTimer: null,
      createdAt: Date.now(),
      lastOfferSentAt: 0,
      reconnectAttempts: 0,
      lastSeenAt: Date.now(),
      state: {
        id: peerId,
        nickname: nickname || 'Katılımcı',
        muted: initialStatus?.muted ?? false,
        deafened: initialStatus?.deafened ?? false,
        inputMode: initialStatus?.inputMode ?? 'ptt',
        pttActive: initialStatus?.pttActive ?? false,
        speaking: initialStatus?.speaking ?? false,
        streaming: initialStatus?.streaming ?? false,
        streamHasAudio: initialStatus?.streamHasAudio ?? false,
        connectionState: 'connecting',
        iceState: 'new',
        signalingState: 'stable',
        candidateType: null,
        pingMs: null,
        voiceStream: null,
        screenStream: null,
        localVolume: 1,
        localMuted: false,
      },
    };

    this.peers.set(peerId, ctx);
    this.setupPeerConnection(ctx);
    this.emitPeers();
    return ctx;
  }

  private setupPeerConnection(ctx: PeerContext): void {
    const { pc } = ctx;
    this.wirePeerConnection(ctx);

    // Attach local mic track OR recvonly audio transceiver so m=audio is always negotiated bidirectionally
    if (this.txMicTrack && this.rawMicStream) {
      ctx.micSender = pc.addTrack(this.txMicTrack, this.rawMicStream);
    } else if (!ctx.polite) {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    // Attach active screen share tracks if currently streaming
    if (this.localScreenStream) {
      this.attachLocalScreenToPeer(ctx);
    }

    // Impolite peer creates the control DataChannel & sends the single clean initial offer
    if (!ctx.polite) {
      const dc = pc.createDataChannel('control', { ordered: true });
      this.setupDataChannel(ctx, dc);
      this.enqueuePeerOp(ctx, () => this.createAndSendOffer(ctx, false));
    }
  }

  private resetPeerConnection(ctx: PeerContext): void {
    if (ctx.iceRestartTimer !== null) {
      clearTimeout(ctx.iceRestartTimer);
      ctx.iceRestartTimer = null;
    }

    try {
      ctx.dc?.close();
    } catch {
      // ignore
    }
    try {
      ctx.pc.onnegotiationneeded = null;
      ctx.pc.onicecandidate = null;
      ctx.pc.ontrack = null;
      ctx.pc.onconnectionstatechange = null;
      ctx.pc.oniceconnectionstatechange = null;
      ctx.pc.onsignalingstatechange = null;
      ctx.pc.ondatachannel = null;
      ctx.pc.close();
    } catch {
      // ignore
    }

    ctx.pc = this.createPeerConnection();
    ctx.dc = null;
    ctx.initialHandshakeDone = false;
    ctx.makingOffer = false;
    ctx.ignoreOffer = false;
    ctx.opQueue = Promise.resolve();
    ctx.pendingIce = [];
    ctx.micSender = null;
    ctx.screenSenders = [];
    ctx.remoteTracks.clear();
    ctx.createdAt = Date.now();
    ctx.lastOfferSentAt = 0;
    ctx.reconnectAttempts += 1;
    ctx.state.connectionState = 'connecting';
    ctx.state.iceState = 'new';
    ctx.state.signalingState = 'stable';
    ctx.state.candidateType = null;
    ctx.state.pingMs = null;
    ctx.state.voiceStream = null;
    ctx.state.screenStream = null;

    this.setupPeerConnection(ctx);

    // If polite side triggered reset, send a join ping so impolite side initiates fresh offer
    if (ctx.polite) {
      void this.signaling.send(ctx.id, {
        type: 'join',
        nickname: this.settings.nickname || 'Misafir',
        status: this.getSelfVoiceStatus(),
        mediaMeta: this.getLocalMediaMeta(),
      });
    }

    this.emitPeers();
  }

  private async createAndSendOffer(ctx: PeerContext, iceRestart: boolean): Promise<void> {
    const { pc } = ctx;
    if (this.destroyed || pc.signalingState === 'closed') return;
    if (pc.signalingState !== 'stable' && !iceRestart) return;

    try {
      ctx.makingOffer = true;
      const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      if (this.destroyed || ctx.pc !== pc || (pc.signalingState as string) === 'closed') return;
      await pc.setLocalDescription(offer);
      ctx.lastOfferSentAt = Date.now();
      if (pc.localDescription) {
        this.sendToPeer(
          ctx,
          {
            type: 'offer',
            sdp: pc.localDescription.toJSON(),
          },
          iceRestart || !ctx.initialHandshakeDone
        );
      }
    } catch (err) {
      console.warn('[MamiSes] createOffer failed:', err);
    } finally {
      ctx.makingOffer = false;
    }
  }

  private wirePeerConnection(ctx: PeerContext): void {
    const { pc } = ctx;

    pc.ondatachannel = (event) => {
      if (event.channel.label === 'control') {
        this.setupDataChannel(ctx, event.channel);
      }
    };

    pc.onnegotiationneeded = () => {
      if (this.destroyed || pc.signalingState === 'closed') return;
      // Avoid initial glare: polite peer waits cleanly for impolite peer's initial offer
      if (!ctx.initialHandshakeDone) return;

      this.enqueuePeerOp(ctx, async () => {
        if (this.destroyed || pc.signalingState !== 'stable') return;
        await this.createAndSendOffer(ctx, false);
      });
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendToPeer(
          ctx,
          {
            type: 'ice',
            candidate: event.candidate.toJSON(),
          },
          !this.isPeerConnected(ctx)
        );
      }
    };

    pc.ontrack = (event) => {
      const track = event.track;
      const streamId = event.streams[0]?.id ?? null;

      ctx.remoteTracks.set(track.id, { track, streamId });

      track.onended = () => {
        ctx.remoteTracks.delete(track.id);
        this.rebuildRemoteStreams(ctx);
      };

      track.onunmute = () => {
        this.rebuildRemoteStreams(ctx);
      };

      this.rebuildRemoteStreams(ctx);
    };

    pc.onsignalingstatechange = () => {
      ctx.state.signalingState = pc.signalingState;
      this.emitPeers();
    };

    pc.onconnectionstatechange = () => {
      ctx.state.connectionState = pc.connectionState;
      if (pc.connectionState === 'connected') {
        ctx.reconnectAttempts = 0;
        void this.detectCandidateType(ctx);
      }
      this.emitPeers();
    };

    pc.oniceconnectionstatechange = () => {
      ctx.state.iceState = pc.iceConnectionState;

      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        ctx.reconnectAttempts = 0;
        if (ctx.iceRestartTimer !== null) {
          clearTimeout(ctx.iceRestartTimer);
          ctx.iceRestartTimer = null;
        }
        void this.detectCandidateType(ctx);

        if (this.localScreenStream && ctx.screenSenders.length > 0) {
          const cfg = PRESET_CONFIG[this.screenPreset];
          for (const s of ctx.screenSenders) {
            if (s.track?.kind === 'video') {
              void this.applyVideoSenderParams(s, cfg.maxBitrate, cfg.degradationPreference);
            }
          }
        }
      } else if (pc.iceConnectionState === 'disconnected') {
        if (ctx.iceRestartTimer === null) {
          ctx.iceRestartTimer = window.setTimeout(() => {
            ctx.iceRestartTimer = null;
            if (!this.destroyed && pc.iceConnectionState === 'disconnected' && !ctx.polite) {
              this.enqueuePeerOp(ctx, () => this.createAndSendOffer(ctx, true));
            }
          }, 3_500);
        }
      } else if (pc.iceConnectionState === 'failed') {
        if (!ctx.polite) {
          this.enqueuePeerOp(ctx, () => this.createAndSendOffer(ctx, true));
        }
      }

      this.emitPeers();
    };
  }

  private async detectCandidateType(ctx: PeerContext): Promise<void> {
    try {
      const stats = await ctx.pc.getStats();
      let selectedPair: Record<string, unknown> | null = null;
      const candidates = new Map<string, Record<string, unknown>>();

      stats.forEach((report) => {
        const rec = report as unknown as Record<string, unknown>;
        if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
          candidates.set(report.id, rec);
        }
        if (
          report.type === 'candidate-pair' &&
          (rec.state === 'succeeded' || rec.nominated === true)
        ) {
          selectedPair = rec;
        }
      });

      if (selectedPair) {
        const pair = selectedPair as Record<string, unknown>;
        const local = candidates.get(String(pair.localCandidateId));
        const remote = candidates.get(String(pair.remoteCandidateId));
        const isRelay =
          local?.candidateType === 'relay' || remote?.candidateType === 'relay';
        ctx.state.candidateType = isRelay ? 'relay' : 'p2p';
        this.emitPeers();
      }
    } catch {
      // ignore stats errors
    }
  }

  private setupDataChannel(ctx: PeerContext, dc: RTCDataChannel): void {
    ctx.dc = dc;

    dc.onopen = () => {
      ctx.lastSeenAt = Date.now();
      this.sendToPeer(ctx, { type: 'media-meta', mediaMeta: this.getLocalMediaMeta() });
      this.sendToPeer(ctx, { type: 'state', status: this.getSelfVoiceStatus() });
      this.sendToPeer(ctx, { type: 'ping', t: performance.now() });
    };

    dc.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const payload = JSON.parse(event.data) as SignalPayload;
        ctx.lastSeenAt = Date.now();
        this.dispatchPeerPayload(ctx, payload);
      } catch {
        // ignore invalid json
      }
    };
  }

  private dispatchPeerPayload(ctx: PeerContext, payload: SignalPayload): void {
    if (payload.type === 'offer' || payload.type === 'answer' || payload.type === 'ice') {
      this.enqueuePeerOp(ctx, () => this.handleSdpOrIce(ctx, payload));
      return;
    }

    switch (payload.type) {
      case 'state': {
        this.applyPeerStatus(ctx, payload.status);
        this.emitPeers();
        break;
      }

      case 'media-meta': {
        const prevScreenStreamId = ctx.remoteMeta.screenStreamId;
        ctx.remoteMeta = payload.mediaMeta;
        ctx.state.streaming = payload.mediaMeta.streaming;
        ctx.state.streamHasAudio = payload.mediaMeta.streamHasAudio;

        if (
          !payload.mediaMeta.streaming ||
          (prevScreenStreamId && prevScreenStreamId !== payload.mediaMeta.screenStreamId)
        ) {
          for (const [trackId, entry] of Array.from(ctx.remoteTracks.entries())) {
            const isOldScreen =
              (prevScreenStreamId && entry.streamId === prevScreenStreamId) ||
              (!payload.mediaMeta.streaming && entry.track.kind === 'video');
            if (isOldScreen) {
              ctx.remoteTracks.delete(trackId);
            }
          }
        }

        this.rebuildRemoteStreams(ctx);
        break;
      }

      case 'chat': {
        this.callbacks.onChatMessage({
          id: payload.id,
          senderId: ctx.id,
          senderName: payload.senderName || ctx.state.nickname,
          text: payload.text,
          timestamp: payload.timestamp,
        });
        break;
      }

      case 'ping': {
        this.sendToPeer(ctx, { type: 'pong', t: payload.t });
        break;
      }

      case 'pong': {
        const rtt = Math.max(1, Math.round(performance.now() - payload.t));
        ctx.state.pingMs = rtt;
        this.emitPeers();
        break;
      }
    }
  }

  private async handleSdpOrIce(
    ctx: PeerContext,
    payload: Extract<SignalPayload, { type: 'offer' | 'answer' | 'ice' }>
  ): Promise<void> {
    const { pc } = ctx;
    if (pc.signalingState === 'closed') return;

    if (payload.type === 'ice') {
      try {
        if (pc.remoteDescription && pc.remoteDescription.type) {
          await pc.addIceCandidate(payload.candidate);
        } else {
          ctx.pendingIce.push(payload.candidate);
        }
      } catch {
        // ignore stale candidate
      }
      return;
    }

    const description = payload.sdp;

    try {
      if (description.type === 'offer') {
        const offerCollision = ctx.makingOffer || pc.signalingState !== 'stable';
        ctx.ignoreOffer = !ctx.polite && offerCollision;
        if (ctx.ignoreOffer) return;

        if (offerCollision && pc.signalingState === 'have-local-offer') {
          await pc.setLocalDescription({ type: 'rollback' });
        }

        await pc.setRemoteDescription(description);
        await this.flushPendingIce(ctx);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        ctx.initialHandshakeDone = true;

        if (pc.localDescription) {
          this.sendToPeer(
            ctx,
            {
              type: 'answer',
              sdp: pc.localDescription.toJSON(),
            },
            !this.isPeerConnected(ctx)
          );
        }
      } else if (description.type === 'answer') {
        if (pc.signalingState !== 'have-local-offer') {
          return;
        }
        await pc.setRemoteDescription(description);
        await this.flushPendingIce(ctx);
        ctx.initialHandshakeDone = true;
      }
    } catch (err) {
      console.warn('[MamiSes] SDP error:', description.type, err);
    }
  }

  private async flushPendingIce(ctx: PeerContext): Promise<void> {
    if (ctx.pendingIce.length === 0) return;
    const queued = ctx.pendingIce.splice(0);
    for (const cand of queued) {
      try {
        await ctx.pc.addIceCandidate(cand);
      } catch {
        // ignore stale candidate
      }
    }
  }

  private applyPeerStatus(ctx: PeerContext, status: SelfVoiceStatus): void {
    ctx.state.nickname = status.nickname || ctx.state.nickname;
    ctx.state.muted = status.muted;
    ctx.state.deafened = status.deafened;
    ctx.state.inputMode = status.inputMode;
    ctx.state.pttActive = status.pttActive;
    ctx.state.speaking = status.speaking;
    ctx.state.streaming = status.streaming;
    ctx.state.streamHasAudio = status.streamHasAudio;
  }

  private rebuildRemoteStreams(ctx: PeerContext): void {
    const meta = ctx.remoteMeta;
    const liveEntries = Array.from(ctx.remoteTracks.values()).filter(
      (e) => e.track.readyState === 'live'
    );

    const videoStreamIds = new Set<string>();
    for (const entry of liveEntries) {
      if (entry.track.kind === 'video' && entry.streamId) {
        videoStreamIds.add(entry.streamId);
      }
    }

    const voiceTracks: MediaStreamTrack[] = [];
    const screenTracks: MediaStreamTrack[] = [];

    for (const entry of liveEntries) {
      const { track, streamId } = entry;

      if (track.kind === 'video') {
        if (meta.streaming) {
          const matchesActiveStream =
            !meta.screenStreamId ||
            streamId === meta.screenStreamId ||
            track.id === meta.screenVideoTrackId;
          if (matchesActiveStream) {
            screenTracks.push(track);
          }
        }
        continue;
      }

      const isScreenAudio =
        (meta.screenAudioTrackId !== null && track.id === meta.screenAudioTrackId) ||
        (meta.screenStreamId !== null && streamId === meta.screenStreamId) ||
        (streamId !== null && videoStreamIds.has(streamId) && streamId !== meta.micStreamId);

      if (isScreenAudio) {
        if (meta.streaming) {
          screenTracks.push(track);
        }
      } else {
        voiceTracks.push(track);
      }
    }

    const nextVoiceIds = voiceTracks.map((t) => t.id).sort().join(',');
    const curVoiceIds = ctx.state.voiceStream
      ? ctx.state.voiceStream
          .getTracks()
          .map((t) => t.id)
          .sort()
          .join(',')
      : '';

    if (nextVoiceIds !== curVoiceIds) {
      ctx.state.voiceStream = voiceTracks.length > 0 ? new MediaStream(voiceTracks) : null;
    }

    if (!meta.streaming) {
      ctx.state.screenStream = null;
      ctx.state.streaming = false;
      ctx.state.streamHasAudio = false;
    } else {
      const hasVideo = screenTracks.some((t) => t.kind === 'video');
      const nextScreenIds = screenTracks.map((t) => t.id).sort().join(',');
      const curScreenIds = ctx.state.screenStream
        ? ctx.state.screenStream
            .getTracks()
            .map((t) => t.id)
            .sort()
            .join(',')
        : '';

      if (hasVideo && nextScreenIds !== curScreenIds) {
        ctx.state.screenStream = new MediaStream(screenTracks);
      } else if (!hasVideo) {
        ctx.state.screenStream = null;
      }
      ctx.state.streaming = hasVideo || meta.streaming;
      ctx.state.streamHasAudio = screenTracks.some((t) => t.kind === 'audio');
    }

    this.emitPeers();
  }

  private runHeartbeat(): void {
    if (this.destroyed) return;
    const now = Date.now();
    this.joinBeaconCount += 1;

    // Periodically re-announce presence while room is empty so peers connecting on staggered brokers always find each other
    if (this.peers.size === 0 && this.joinBeaconCount % 3 === 0) {
      void this.broadcastJoin();
    }

    const toRemove: string[] = [];

    for (const ctx of this.peers.values()) {
      const connected = this.isPeerConnected(ctx);

      if (connected) {
        if (ctx.dc && ctx.dc.readyState === 'open') {
          this.sendToPeer(ctx, { type: 'ping', t: performance.now() });
        }
        continue;
      }

      // Handshake Watchdog for peers stuck in connecting
      const ageMs = now - ctx.createdAt;
      if (!ctx.polite) {
        if (ageMs >= 14_000 && ctx.reconnectAttempts < 3) {
          this.resetPeerConnection(ctx);
          continue;
        }

        if (now - ctx.lastOfferSentAt >= 5_000) {
          if (ctx.pc.signalingState === 'have-local-offer' && ctx.pc.localDescription) {
            ctx.lastOfferSentAt = now;
            this.sendToPeer(
              ctx,
              { type: 'offer', sdp: ctx.pc.localDescription.toJSON() },
              true
            );
          } else if (ctx.pc.signalingState === 'stable') {
            this.enqueuePeerOp(ctx, () => this.createAndSendOffer(ctx, true));
          }
        }
      } else if (ageMs >= 16_000 && ctx.reconnectAttempts < 3 && ctx.pc.signalingState === 'stable') {
        this.resetPeerConnection(ctx);
        continue;
      }

      // Remove unresponsive dead peers
      const isDead =
        ctx.pc.connectionState === 'closed' ||
        (ctx.pc.connectionState === 'failed' && now - ctx.lastSeenAt > 30_000) ||
        (ctx.pc.iceConnectionState === 'disconnected' && now - ctx.lastSeenAt > 25_000);
      if (isDead) {
        toRemove.push(ctx.id);
      }
    }

    for (const peerId of toRemove) {
      this.removePeer(peerId, true);
    }
  }

  private removePeer(peerId: string, announceLeave: boolean): void {
    const ctx = this.peers.get(peerId);
    if (!ctx) return;
    this.peers.delete(peerId);

    if (ctx.iceRestartTimer !== null) {
      clearTimeout(ctx.iceRestartTimer);
    }
    try {
      ctx.dc?.close();
    } catch {
      // ignore
    }
    try {
      ctx.pc.close();
    } catch {
      // ignore
    }

    if (announceLeave) {
      this.emitSystemChat(`${ctx.state.nickname} odadan ayrıldı.`);
      sounds.leave(this.settings.soundEffects);
    }
    this.emitPeers();
  }

  private sendLeaveSync(): void {
    for (const ctx of this.peers.values()) {
      if (ctx.dc && ctx.dc.readyState === 'open') {
        try {
          ctx.dc.send(JSON.stringify({ type: 'leave' } satisfies SignalPayload));
        } catch {
          // ignore
        }
      }
    }
    void this.signaling.send('*', { type: 'leave' });
  }

  private emitSystemChat(text: string): void {
    this.callbacks.onChatMessage({
      id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      senderId: 'system',
      senderName: 'Sistem',
      text,
      timestamp: Date.now(),
      system: true,
    });
  }

  private emitPeers(): void {
    const list = Array.from(this.peers.values()).map((c) => ({ ...c.state }));
    this.callbacks.onPeersChange(list);
  }

  private emitSelfState(): void {
    this.callbacks.onSelfStateChange({
      muted: this.muted,
      deafened: this.deafened,
      pttActive: this.pttActive,
      transmitting: this.transmitting,
      speaking: this.speaking,
      micLevel: this.micLevel,
      hasMic: this.hasMic,
      micError: this.micError,
      localScreenStream: this.localScreenStream,
      screenHasAudio: this.screenHasAudio,
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    window.removeEventListener('beforeunload', this.beforeUnloadHandler);
    window.removeEventListener('pagehide', this.beforeUnloadHandler);

    this.sendLeaveSync();

    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pttReleaseTimer !== null) {
      clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = null;
    }

    this.stopScreenShare();
    this.stopMicMonitor();
    this.stopOldMicTracks();

    for (const peerId of Array.from(this.peers.keys())) {
      this.removePeer(peerId, false);
    }

    this.signaling.disconnect();
  }
}
