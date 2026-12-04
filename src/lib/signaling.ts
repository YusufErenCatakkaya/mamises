import mqtt, { type MqttClient } from 'mqtt';
import type { BrokerStatus, SignalEnvelope, SignalPayload } from '../types';
import { deriveRoomTopicHash, RoomCipher } from './crypto';

interface BrokerDefinition {
  name: string;
  url: string;
}

function getBrokerList(): BrokerDefinition[] {
  const list: BrokerDefinition[] = [];
  const custom = import.meta.env.VITE_MQTT_BROKER_URL as string | undefined;
  if (custom && custom.trim()) {
    list.push({ name: 'Özel Broker', url: custom.trim() });
  }
  list.push(
    { name: 'EMQX', url: 'wss://broker.emqx.io:8084/mqtt' },
    { name: 'HiveMQ', url: 'wss://broker.hivemq.com:8884/mqtt' },
    { name: 'Mosquitto', url: 'wss://test.mosquitto.org:8081/mqtt' }
  );
  return list;
}

function randomId(len = 12): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID().replace(/-/g, '').slice(0, len);
  }
  return Math.random().toString(36).slice(2, 2 + len);
}

export interface SignalingCallbacks {
  onMessage: (envelope: SignalEnvelope) => void;
  onBrokerStatusChange: (statuses: BrokerStatus[]) => void;
  onAnyBrokerConnected: () => void;
}

export class SignalingHub {
  readonly selfId: string;
  readonly roomCode: string;

  private cipher: RoomCipher;
  private topic = '';
  private clients: Map<string, MqttClient> = new Map();
  private statuses: Map<string, BrokerStatus> = new Map();
  private broadcastChannel: BroadcastChannel | null = null;
  private seenMsgIds: Set<string> = new Set();
  private callbacks: SignalingCallbacks;
  private closed = false;
  private pendingOutbound: string[] = [];

  constructor(roomCode: string, selfId: string, callbacks: SignalingCallbacks) {
    this.roomCode = roomCode;
    this.selfId = selfId;
    this.cipher = new RoomCipher(roomCode);
    this.callbacks = callbacks;
  }

  async connect(): Promise<void> {
    const topicHash = await deriveRoomTopicHash(this.roomCode);
    if (this.closed) return;

    this.topic = `mamises/v1/${topicHash}`;

    // Local same-browser channel for instant zero-latency local multi-tab testing
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.broadcastChannel = new BroadcastChannel(`mamises-bc-${topicHash}`);
        this.broadcastChannel.onmessage = (event: MessageEvent<string>) => {
          if (typeof event.data === 'string') {
            void this.handleRawPayload(event.data);
          }
        };
      } catch {
        this.broadcastChannel = null;
      }
    }

    const brokers = getBrokerList();
    for (const broker of brokers) {
      this.statuses.set(broker.url, {
        url: broker.url,
        name: broker.name,
        connected: false,
      });
    }
    this.emitStatuses();

    for (const broker of brokers) {
      this.connectBroker(broker);
    }
  }

  private connectBroker(broker: BrokerDefinition): void {
    const clientId = `ms_${this.selfId}_${randomId(6)}`;
    let client: MqttClient;
    try {
      client = mqtt.connect(broker.url, {
        clientId,
        clean: true,
        connectTimeout: 10_000,
        reconnectPeriod: 4_000,
        keepalive: 30,
        protocolVersion: 4,
      });
    } catch {
      return;
    }

    this.clients.set(broker.url, client);

    client.on('connect', () => {
      if (this.closed) {
        client.end(true);
        return;
      }
      client.subscribe(this.topic, { qos: 0 }, (err) => {
        if (err || this.closed) return;
        this.setBrokerConnected(broker.url, true);
        this.flushPendingToClient(client);
        this.callbacks.onAnyBrokerConnected();
      });
    });

    client.on('message', (_topic, payload) => {
      if (this.closed) return;
      const text = typeof payload === 'string' ? payload : payload.toString('utf8');
      void this.handleRawPayload(text);
    });

    client.on('close', () => {
      this.setBrokerConnected(broker.url, false);
    });

    client.on('offline', () => {
      this.setBrokerConnected(broker.url, false);
    });

    client.on('error', () => {
      // Errors are expected if one public broker is temporarily down; others take over seamlessly
      this.setBrokerConnected(broker.url, false);
    });
  }

  private setBrokerConnected(url: string, connected: boolean): void {
    const current = this.statuses.get(url);
    if (!current || current.connected === connected) return;
    current.connected = connected;
    this.emitStatuses();
  }

  private emitStatuses(): void {
    this.callbacks.onBrokerStatusChange(Array.from(this.statuses.values()));
  }

  private flushPendingToClient(client: MqttClient): void {
    if (!this.topic || this.pendingOutbound.length === 0) return;
    for (const raw of this.pendingOutbound) {
      try {
        client.publish(this.topic, raw, { qos: 0, retain: false });
      } catch {
        // ignore
      }
    }
    this.pendingOutbound = [];
  }

  private recordMsgId(msgId: string): boolean {
    if (this.seenMsgIds.has(msgId)) return false;
    this.seenMsgIds.add(msgId);
    if (this.seenMsgIds.size > 2500) {
      const first = this.seenMsgIds.values().next().value;
      if (first) this.seenMsgIds.delete(first);
    }
    return true;
  }

  private async handleRawPayload(raw: string): Promise<void> {
    if (this.closed) return;
    const decrypted = await this.cipher.decrypt(raw);
    if (!decrypted) return;

    let envelope: SignalEnvelope;
    try {
      envelope = JSON.parse(decrypted) as SignalEnvelope;
    } catch {
      return;
    }

    if (!envelope || !envelope.msgId || !envelope.from || !envelope.payload) return;
    if (envelope.from === this.selfId) return;
    if (envelope.to !== '*' && envelope.to !== this.selfId) return;
    if (!this.recordMsgId(envelope.msgId)) return;

    this.callbacks.onMessage(envelope);
  }

  async send(to: string, payload: SignalPayload): Promise<void> {
    if (this.closed) return;
    const envelope: SignalEnvelope = {
      msgId: `${this.selfId}-${Date.now().toString(36)}-${randomId(6)}`,
      from: this.selfId,
      to,
      ts: Date.now(),
      payload,
    };
    this.recordMsgId(envelope.msgId);

    const encoded = await this.cipher.encrypt(JSON.stringify(envelope));
    if (this.closed) return;

    // Publish via BroadcastChannel immediately
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.postMessage(encoded);
      } catch {
        // ignore
      }
    }

    // Publish via all currently connected MQTT brokers
    // Use QoS 1 for critical handshake messages (join/hello/offer/answer) so brokers don't drop large SDPs
    const qos: 0 | 1 =
      payload.type === 'offer' ||
      payload.type === 'answer' ||
      payload.type === 'join' ||
      payload.type === 'hello'
        ? 1
        : 0;

    let sentOverMqtt = false;
    if (this.topic) {
      for (const [url, client] of this.clients.entries()) {
        if (this.statuses.get(url)?.connected && client.connected) {
          try {
            client.publish(this.topic, encoded, { qos, retain: false });
            sentOverMqtt = true;
          } catch {
            // ignore
          }
        }
      }
    }

    if (!sentOverMqtt && payload.type !== 'ice') {
      this.pendingOutbound.push(encoded);
      if (this.pendingOutbound.length > 20) {
        this.pendingOutbound.shift();
      }
    }
  }

  disconnect(): void {
    if (this.closed) return;
    this.closed = true;

    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.close();
      } catch {
        // ignore
      }
      this.broadcastChannel = null;
    }

    for (const client of this.clients.values()) {
      try {
        client.removeAllListeners();
        client.end(true);
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.pendingOutbound = [];
  }
}
