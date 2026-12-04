export type InputMode = 'ptt' | 'vad';

export type StreamPreset = '720p30' | '1080p30' | '1080p60' | 'source';

export type KeyBinding =
  | { type: 'keyboard'; code: string; label: string }
  | { type: 'mouse'; button: number; label: string };

export interface UserSettings {
  nickname: string;
  inputMode: InputMode;
  pttKey: KeyBinding;
  muteKey: KeyBinding | null;
  deafenKey: KeyBinding | null;
  pttReleaseDelayMs: number;
  vadThreshold: number;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  soundEffects: boolean;
  inputDeviceId: string;
  outputDeviceId: string;
  turnUrl: string;
  turnUsername: string;
  turnCredential: string;
}

export interface ScreenShareOptions {
  preset: StreamPreset;
  withAudio: boolean;
}

export interface PeerState {
  id: string;
  nickname: string;
  muted: boolean;
  deafened: boolean;
  inputMode: InputMode;
  pttActive: boolean;
  speaking: boolean;
  streaming: boolean;
  streamHasAudio: boolean;
  connectionState: RTCPeerConnectionState | 'connecting';
  iceState: RTCIceConnectionState;
  signalingState: RTCSignalingState;
  candidateType: 'p2p' | 'relay' | null;
  pingMs: number | null;
  voiceStream: MediaStream | null;
  screenStream: MediaStream | null;
  localVolume: number;
  localMuted: boolean;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
  system?: boolean;
}

export interface BrokerStatus {
  url: string;
  name: string;
  connected: boolean;
}

export interface LocalMediaMeta {
  micStreamId: string | null;
  screenStreamId: string | null;
  screenVideoTrackId: string | null;
  screenAudioTrackId: string | null;
  streaming: boolean;
  streamHasAudio: boolean;
}

export interface SelfVoiceStatus {
  nickname: string;
  muted: boolean;
  deafened: boolean;
  inputMode: InputMode;
  pttActive: boolean;
  speaking: boolean;
  streaming: boolean;
  streamHasAudio: boolean;
}

export type SignalPayload =
  | {
      type: 'join';
      nickname: string;
      status: SelfVoiceStatus;
      mediaMeta: LocalMediaMeta;
    }
  | {
      type: 'hello';
      nickname: string;
      status: SelfVoiceStatus;
      mediaMeta: LocalMediaMeta;
    }
  | {
      type: 'leave';
    }
  | {
      type: 'offer';
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'answer';
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'ice';
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'state';
      status: SelfVoiceStatus;
    }
  | {
      type: 'media-meta';
      mediaMeta: LocalMediaMeta;
    }
  | {
      type: 'chat';
      id: string;
      senderName: string;
      text: string;
      timestamp: number;
    }
  | {
      type: 'ping';
      t: number;
    }
  | {
      type: 'pong';
      t: number;
    };

export interface SignalEnvelope {
  msgId: string;
  from: string;
  to: string; // '*' for broadcast or specific peerId
  ts: number;
  payload: SignalPayload;
}
