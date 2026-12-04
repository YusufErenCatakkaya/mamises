import type { UserSettings } from '../types';

const STORAGE_KEY = 'mamises_settings_v1';

export const DEFAULT_SETTINGS: UserSettings = {
  nickname: '',
  inputMode: 'ptt',
  pttKey: { type: 'keyboard', code: 'KeyV', label: 'V' },
  muteKey: { type: 'keyboard', code: 'KeyM', label: 'M' },
  deafenKey: null,
  pttReleaseDelayMs: 180,
  vadThreshold: 10,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  soundEffects: true,
  inputDeviceId: 'default',
  outputDeviceId: 'default',
  turnUrl: '',
  turnUsername: '',
  turnCredential: '',
};

export function loadSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      pttKey: parsed.pttKey ?? DEFAULT_SETTINGS.pttKey,
      muteKey: parsed.muteKey === undefined ? DEFAULT_SETTINGS.muteKey : parsed.muteKey,
      deafenKey: parsed.deafenKey === undefined ? DEFAULT_SETTINGS.deafenKey : parsed.deafenKey,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: UserSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

const ROOM_WORDS = [
  'KARTAL',
  'ASLAN',
  'SAHIN',
  'KURT',
  'KAPLAN',
  'YILDIZ',
  'BULUT',
  'DENIZ',
  'ATMACA',
  'FIRTINA',
  'KUZEY',
  'GUNES',
  'ORMAN',
  'DALGA',
  'SIMSEK',
];

export function generateRoomCode(): string {
  const word = ROOM_WORDS[Math.floor(Math.random() * ROOM_WORDS.length)];
  const num = Math.floor(1000 + Math.random() * 9000);
  return `${word}-${num}`;
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-_]/g, '')
    .slice(0, 32);
}

export function getRoomCodeFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const queryRoom = params.get('room') || params.get('oda');
  if (queryRoom) return normalizeRoomCode(queryRoom);

  const pathMatch = window.location.pathname.match(/^\/(?:oda|room)\/([A-Za-z0-9-_]+)/i);
  if (pathMatch?.[1]) return normalizeRoomCode(pathMatch[1]);

  return '';
}

export function buildRoomInviteUrl(roomCode: string): string {
  const url = new URL(window.location.origin);
  url.searchParams.set('room', normalizeRoomCode(roomCode));
  return url.toString();
}
