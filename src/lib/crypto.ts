const APP_SALT = 'mamises-v1-webrtc-room-salt-2026';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(str: string): Uint8Array<ArrayBuffer> {
  const binary = atob(str);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function simpleHashFallback(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export async function deriveRoomTopicHash(roomCode: string): Promise<string> {
  const normalized = roomCode.trim().toUpperCase();
  const data = new TextEncoder().encode(`${APP_SALT}:topic:${normalized}`);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', data);
    const arr = Array.from(new Uint8Array(digest));
    return arr
      .slice(0, 16)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return simpleHashFallback(`${APP_SALT}:topic:${normalized}`);
}

export class RoomCipher {
  private keyPromise: Promise<CryptoKey | null>;

  constructor(roomCode: string) {
    const normalized = roomCode.trim().toUpperCase();
    this.keyPromise = this.deriveKey(normalized);
  }

  private async deriveKey(roomCode: string): Promise<CryptoKey | null> {
    if (typeof crypto === 'undefined' || !crypto.subtle) {
      return null;
    }
    try {
      const enc = new TextEncoder();
      const raw = await crypto.subtle.digest(
        'SHA-256',
        enc.encode(`${APP_SALT}:aes:${roomCode}`)
      );
      return await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, [
        'encrypt',
        'decrypt',
      ]);
    } catch {
      return null;
    }
  }

  async encrypt(plaintext: string): Promise<string> {
    const key = await this.keyPromise;
    if (!key) {
      return `plain:${plaintext}`;
    }
    const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
    const encoded = new TextEncoder().encode(plaintext);
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
    return `enc:${toBase64(iv)}.${toBase64(new Uint8Array(cipherBuf))}`;
  }

  async decrypt(payload: string): Promise<string | null> {
    if (payload.startsWith('plain:')) {
      return payload.slice(6);
    }
    if (!payload.startsWith('enc:')) return null;
    const key = await this.keyPromise;
    if (!key) return null;
    try {
      const body = payload.slice(4);
      const dotIdx = body.indexOf('.');
      if (dotIdx === -1) return null;
      const iv = fromBase64(body.slice(0, dotIdx));
      const data = fromBase64(body.slice(dotIdx + 1));
      const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
      return new TextDecoder().decode(plainBuf);
    } catch {
      return null;
    }
  }
}
