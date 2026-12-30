import type { NodeId } from '@resiliolog/crdt-core';

const DEFAULT_RELAY_BASE = 'https://ntfy.sh/resiliolog-mesh-v1';
const DEFAULT_CLUSTER_KEY = 'resiliolog-cluster-v1';
const MAX_SEEN_BLOBS = 200;
const PUBLISH_DEDUP_MS = 1500;
const POLL_SSE_OPEN_MS = 20_000;
const POLL_FALLBACK_MS = 8_000;

let lastPublished: { nodeId: NodeId; blob: string; at: number } | null = null;
let cachedAesKeyPromise: Promise<CryptoKey | null> | null = null;

function getClusterKeySecret(): string {
  const configured =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[
          'VITE_SYNC_CLUSTER_KEY'
        ]
      : undefined;
  return configured && configured.trim().length > 0 ? configured.trim() : DEFAULT_CLUSTER_KEY;
}

async function getAesGcmKey(): Promise<CryptoKey | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return null;
  }
  if (!cachedAesKeyPromise) {
    cachedAesKeyPromise = (async () => {
      try {
        const secretBytes = new TextEncoder().encode(getClusterKeySecret());
        const hash = await crypto.subtle.digest('SHA-256', secretBytes);
        return await crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, [
          'encrypt',
          'decrypt',
        ]);
      } catch {
        return null;
      }
    })();
  }
  return cachedAesKeyPromise;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function encryptRelayPayload(plaintext: string): Promise<string> {
  const key = await getAesGcmKey();
  if (!key) return plaintext;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return JSON.stringify({
    enc: 'aes-gcm-v1',
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
  });
}

async function decryptRelayPayload(payloadStr: string): Promise<string | null> {
  try {
    const maybeEnc = JSON.parse(payloadStr) as { enc?: string; iv?: string; ct?: string };
    if (maybeEnc && maybeEnc.enc === 'aes-gcm-v1') {
      if (typeof maybeEnc.iv !== 'string' || typeof maybeEnc.ct !== 'string') return null;
      const key = await getAesGcmKey();
      if (!key) return null;
      const iv = base64ToBytes(maybeEnc.iv);
      const ct = base64ToBytes(maybeEnc.ct);
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as Uint8Array<ArrayBuffer> },
        key,
        ct as Uint8Array<ArrayBuffer>,
      );
      return new TextDecoder().decode(plainBuf);
    }
    return payloadStr;
  } catch {
    return null;
  }
}

function getRelayBaseUrl(): string {
  const configured =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[
          'VITE_SYNC_RELAY_URL'
        ]
      : undefined;
  return configured && configured.trim().length > 0
    ? configured.trim().replace(/\/+$/, '')
    : DEFAULT_RELAY_BASE;
}

export interface OnlineRelayMessage {
  fromNodeId: NodeId;
  fromNodeParam: string;
  blob: string;
}

async function parseRelayLine(
  rawLine: string,
  myNodeId: NodeId,
  seenBlobs: Set<string>,
  onEnvelope: (msg: OnlineRelayMessage) => void,
  onEventId?: (id: string) => void,
) {
  try {
    const wrapper = JSON.parse(rawLine) as { id?: string; event?: string; message?: string };
    if (wrapper.event && wrapper.event !== 'message') return;
    if (typeof wrapper.id === 'string' && wrapper.id.length > 0) {
      onEventId?.(wrapper.id);
    }
    const payloadStr = typeof wrapper.message === 'string' ? wrapper.message : rawLine;
    const decrypted = await decryptRelayPayload(payloadStr);
    if (!decrypted) return;
    const parsed = JSON.parse(decrypted) as Partial<OnlineRelayMessage>;
    if (
      typeof parsed.fromNodeId === 'string' &&
      parsed.fromNodeId !== myNodeId &&
      typeof parsed.fromNodeParam === 'string' &&
      typeof parsed.blob === 'string' &&
      parsed.blob.length > 0 &&
      !seenBlobs.has(parsed.blob)
    ) {
      if (seenBlobs.size >= MAX_SEEN_BLOBS) {
        const oldest = seenBlobs.values().next().value;
        if (oldest !== undefined) {
          seenBlobs.delete(oldest);
        }
      }
      seenBlobs.add(parsed.blob);
      onEnvelope({
        fromNodeId: parsed.fromNodeId,
        fromNodeParam: parsed.fromNodeParam,
        blob: parsed.blob,
      });
    }
  } catch {
    // Ignore non-JSON or malformed relay messages
  }
}

export async function publishOnlineEnvelope(
  nodeId: NodeId,
  nodeParam: string,
  blob: string,
  options?: { force?: boolean },
): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }
  if (typeof fetch !== 'function' || !blob) {
    return false;
  }
  if (
    !options?.force &&
    lastPublished &&
    lastPublished.nodeId === nodeId &&
    lastPublished.blob === blob &&
    Date.now() - lastPublished.at < PUBLISH_DEDUP_MS
  ) {
    return true;
  }
  try {
    const body = await encryptRelayPayload(
      JSON.stringify({
        fromNodeId: nodeId,
        fromNodeParam: nodeParam,
        blob,
      } satisfies OnlineRelayMessage),
    );
    const res = await fetch(getRelayBaseUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=UTF-8',
      },
      body,
    });
    if (res.ok) {
      lastPublished = { nodeId, blob, at: Date.now() };
    }
    return res.ok;
  } catch {
    return false;
  }
}

export function subscribeOnlineEnvelopes(
  myNodeId: NodeId,
  onEnvelope: (msg: OnlineRelayMessage) => void,
): () => void {
  if (
    typeof window === 'undefined' ||
    (typeof navigator !== 'undefined' && !navigator.onLine)
  ) {
    return () => {};
  }

  const baseUrl = getRelayBaseUrl();
  const seenBlobs = new Set<string>();
  let closed = false;
  let inFlight = false;
  let lastEventId: string | null = null;
  let pollTimeout: number | null = null;
  let source: EventSource | null = null;

  const updateEventId = (id: string) => {
    lastEventId = id;
  };

  if (typeof EventSource !== 'undefined') {
    try {
      source = new EventSource(`${baseUrl}/sse?since=10m`);
      source.onmessage = (event: MessageEvent<string>) => {
        if (!closed) {
          void parseRelayLine(event.data, myNodeId, seenBlobs, onEnvelope, updateEventId);
        }
      };
      source.onerror = () => {
        // EventSource automatically reconnects; fallback poll also covers blocked SSE
      };
    } catch {
      // Ignore EventSource init errors
    }
  }

  async function pollOnce() {
    if (closed || inFlight || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    if (typeof fetch !== 'function') return;
    inFlight = true;
    try {
      const sinceParam = lastEventId ? encodeURIComponent(lastEventId) : '10m';
      const res = await fetch(`${baseUrl}/json?poll=1&since=${sinceParam}`);
      if (!res.ok) return;
      const text = await res.text();
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed) {
          await parseRelayLine(trimmed, myNodeId, seenBlobs, onEnvelope, updateEventId);
        }
      }
    } catch {
      // Ignore transient network errors
    } finally {
      inFlight = false;
    }
  }

  function clearScheduledPoll() {
    if (pollTimeout !== null) {
      window.clearTimeout(pollTimeout);
      pollTimeout = null;
    }
  }

  function scheduleNextPoll() {
    if (closed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    clearScheduledPoll();
    const delay =
      source && typeof EventSource !== 'undefined' && source.readyState === EventSource.OPEN
        ? POLL_SSE_OPEN_MS
        : POLL_FALLBACK_MS;
    pollTimeout = window.setTimeout(() => {
      pollTimeout = null;
      void pollOnce().finally(scheduleNextPoll);
    }, delay);
  }

  function handleVisibilityChange() {
    if (closed || typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      clearScheduledPoll();
      void pollOnce().finally(scheduleNextPoll);
    } else {
      clearScheduledPoll();
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  // Immediate pull on subscribe + adaptive fallback polling
  void pollOnce().finally(scheduleNextPoll);

  return () => {
    closed = true;
    clearScheduledPoll();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    source?.close();
  };
}
