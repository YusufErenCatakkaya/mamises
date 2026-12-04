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
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingIce: RTCIceCandidateInit[];
  micSender: RTCRtpSender | null;
  screenSenders: RTCRtpSender[];
  remoteTracks: Map<string, TrackEntry>;
  remoteMeta: LocalMediaMeta;
  iceRestartTimer: number | null;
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
    await this.initMicrophone();
    this.updateTransmission(true);

    window.addEventListener('beforeunload', this.beforeUnloadHandler);
    window.addEventListener('pagehide', this.beforeUnloadHandler);

    await this.signaling.connect();
    await this.broadcastJoin();

    this.heartbeatTimer = window.setInterval(() => this.runHeartbeat(), 3_000);
    this.emitSelfState();
  }

  private getIceServers(): RTCIceServer[] {
    const servers: RTCIceServer[] = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ];

    const envTurnUrl = (import.meta.env.VITE_TURN_URL as string | undefined)?.trim();
    const envTurnUser = (import.meta.env.VITE_TURN_USERNAME as string | undefined)?.trim();
    const envTurnCred = (import.meta.env.VITE_TURN_CREDENTIAL as string | undefined)?.trim();

    if (envTurnUrl) {
      servers.push({
        urls: envTurnUrl.split(',').map((u) => u.trim()).filter(Boolean),
        username: envTurnUser || undefined,
        credential: envTurnCred || undefined,
      });
    }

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
      // Independent clone so AnalyserNode always reads live mic level even when txMicTrack.enabled is false
      this.monitorMicTrack = track.clone();
      this.hasMic = true;
      this.micError = null;

      this.startMicMonitor(this.monitorMicTrack);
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
          ctx.micSender = ctx.pc.addTrack(track, stream);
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
      // Unmuting also exits deafen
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

    // Stop any previous share first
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

      // Broadcast media-meta BEFORE adding tracks so peers classify incoming stream immediately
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
      // Some browsers restrict setParameters before negotiation completes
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
      // Always reply with hello so the joiner discovers us
      await this.signaling.send(from, {
        type: 'hello',
        nickname: this.settings.nickname || 'Misafir',
        status: this.getSelfVoiceStatus(),
        mediaMeta: this.getLocalMediaMeta(),
      });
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

    const ctx = this.peers.get(from);
    if (!ctx) {
      // Unknown peer sent an offer or early ICE candidate before hello arrived
      if (payload.type === 'offer' || payload.type === 'ice') {
        const created = this.ensurePeer(from, 'Katılımcı');
        await this.handlePeerPayload(created, payload);
      }
      return;
    }

    ctx.lastSeenAt = Date.now();
    await this.handlePeerPayload(ctx, payload);
  }

  private ensurePeer(
    peerId: string,
    nickname: string,
    initialStatus?: SelfVoiceStatus,
    initialMeta?: LocalMediaMeta
  ): PeerContext {
    const existing = this.peers.get(peerId);
    if (existing) {
      if (nickname) existing.state.nickname = nickname;
      if (initialStatus) this.applyPeerStatus(existing, initialStatus);
      if (initialMeta) {
        existing.remoteMeta = initialMeta;
        this.rebuildRemoteStreams(existing);
      }
      this.emitPeers();
      return existing;
    }

    const polite = this.selfId < peerId;
    const pc = new RTCPeerConnection({
      iceServers: this.getIceServers(),
      iceCandidatePoolSize: 4,
    });

    const ctx: PeerContext = {
      id: peerId,
      pc,
      dc: null,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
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
        pingMs: null,
        voiceStream: null,
        screenStream: null,
        localVolume: 1,
        localMuted: false,
      },
    };

    this.peers.set(peerId, ctx);
    this.wirePeerConnection(ctx);

    // Attach current local mic track
    if (this.txMicTrack && this.rawMicStream) {
      ctx.micSender = pc.addTrack(this.txMicTrack, this.rawMicStream);
    }

    // Attach active screen share tracks if currently streaming
    if (this.localScreenStream) {
      this.attachLocalScreenToPeer(ctx);
    }

    // Impolite peer creates the control DataChannel (also triggers initial negotiation even if listen-only!)
    if (!polite) {
      const dc = pc.createDataChannel('control', { ordered: true });
      this.setupDataChannel(ctx, dc);
    }

    this.emitPeers();
    return ctx;
  }

  private wirePeerConnection(ctx: PeerContext): void {
    const { pc } = ctx;

    pc.ondatachannel = (event) => {
      if (event.channel.label === 'control') {
        this.setupDataChannel(ctx, event.channel);
      }
    };

    pc.onnegotiationneeded = async () => {
      if (this.destroyed || pc.signalingState === 'closed') return;
      try {
        ctx.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.sendToPeer(ctx, {
            type: 'offer',
            sdp: pc.localDescription.toJSON(),
          });
        }
      } catch {
        // ignore transient negotiation errors
      } finally {
        ctx.makingOffer = false;
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendToPeer(ctx, {
          type: 'ice',
          candidate: event.candidate.toJSON(),
        });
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

    pc.onconnectionstatechange = () => {
      ctx.state.connectionState = pc.connectionState;
      this.emitPeers();
    };

    pc.oniceconnectionstatechange = () => {
      ctx.state.iceState = pc.iceConnectionState;

      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        if (ctx.iceRestartTimer !== null) {
          clearTimeout(ctx.iceRestartTimer);
          ctx.iceRestartTimer = null;
        }
        // Re-apply screen bitrate params once connection is up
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
            if (!this.destroyed && pc.iceConnectionState === 'disconnected') {
              void this.triggerIceRestart(ctx);
            }
          }, 3_500);
        }
      } else if (pc.iceConnectionState === 'failed') {
        void this.triggerIceRestart(ctx);
      }

      this.emitPeers();
    };
  }

  private async triggerIceRestart(ctx: PeerContext): Promise<void> {
    if (this.destroyed || ctx.pc.signalingState === 'closed') return;
    if (ctx.polite) return; // Let impolite peer drive ICE restart to avoid glare
    try {
      ctx.makingOffer = true;
      const offer = await ctx.pc.createOffer({ iceRestart: true });
      await ctx.pc.setLocalDescription(offer);
      if (ctx.pc.localDescription) {
        this.sendToPeer(
          ctx,
          { type: 'offer', sdp: ctx.pc.localDescription.toJSON() },
          true // force MQTT signaling since P2P link may be broken
        );
      }
    } catch {
      // ignore
    } finally {
      ctx.makingOffer = false;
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
        void this.handlePeerPayload(ctx, payload);
      } catch {
        // ignore invalid json
      }
    };
  }

  private async handlePeerPayload(ctx: PeerContext, payload: SignalPayload): Promise<void> {
    const { pc } = ctx;

    switch (payload.type) {
      case 'offer':
      case 'answer': {
        try {
          const description = payload.sdp;
          const readyForOffer =
            !ctx.makingOffer &&
            (pc.signalingState === 'stable' || ctx.isSettingRemoteAnswerPending);
          const offerCollision = description.type === 'offer' && !readyForOffer;

          ctx.ignoreOffer = !ctx.polite && offerCollision;
          if (ctx.ignoreOffer) return;

          ctx.isSettingRemoteAnswerPending = description.type === 'answer';
          await pc.setRemoteDescription(description);
          ctx.isSettingRemoteAnswerPending = false;

          // Flush any ICE candidates that arrived before remoteDescription was ready
          if (ctx.pendingIce.length > 0) {
            const queued = ctx.pendingIce.splice(0);
            for (const cand of queued) {
              try {
                await pc.addIceCandidate(cand);
              } catch {
                // ignore stale candidate
              }
            }
          }

          if (description.type === 'offer') {
            await pc.setLocalDescription();
            if (pc.localDescription) {
              this.sendToPeer(ctx, {
                type: 'answer',
                sdp: pc.localDescription.toJSON(),
              });
            }
          }
        } catch {
          ctx.isSettingRemoteAnswerPending = false;
        }
        break;
      }

      case 'ice': {
        try {
          if (pc.remoteDescription && pc.remoteDescription.type) {
            await pc.addIceCandidate(payload.candidate);
          } else {
            ctx.pendingIce.push(payload.candidate);
          }
        } catch {
          if (!ctx.ignoreOffer) {
            // ignore harmless stale candidate
          }
        }
        break;
      }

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

        // Purge stale screen tracks when a stream stops or switches to a new streamId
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

    // Find any streamIds that contain a video track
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

      // Audio track classification: screen audio vs microphone audio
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

    // Update voiceStream only if track list actually changed (avoids <audio> element glitches)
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

    // Update screenStream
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
    const toRemove: string[] = [];

    for (const ctx of this.peers.values()) {
      if (ctx.dc && ctx.dc.readyState === 'open') {
        this.sendToPeer(ctx, { type: 'ping', t: performance.now() });
      }
      // Remove unresponsive disconnected peers after 20s
      const isDisconnected =
        ctx.pc.connectionState === 'failed' ||
        ctx.pc.connectionState === 'closed' ||
        (ctx.pc.iceConnectionState === 'disconnected' && now - ctx.lastSeenAt > 18_000);
      if (isDisconnected && now - ctx.lastSeenAt > 18_000) {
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
