import type { NodeId } from '@resiliolog/crdt-core';

const DEFAULT_RELAY_BASE = 'https://ntfy.sh/resiliolog-mesh-v1';
const MAX_SEEN_BLOBS = 200;
const PUBLISH_DEDUP_MS = 1500;
const POLL_SSE_OPEN_MS = 20_000;
const POLL_FALLBACK_MS = 8_000;

let lastPublished: { nodeId: NodeId; blob: string; at: number } | null = null;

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

function parseRelayLine(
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
    const parsed = JSON.parse(payloadStr) as Partial<OnlineRelayMessage>;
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
    const res = await fetch(getRelayBaseUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=UTF-8',
      },
      body: JSON.stringify({
        fromNodeId: nodeId,
        fromNodeParam: nodeParam,
        blob,
      } satisfies OnlineRelayMessage),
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
          parseRelayLine(event.data, myNodeId, seenBlobs, onEnvelope, updateEventId);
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
          parseRelayLine(trimmed, myNodeId, seenBlobs, onEnvelope, updateEventId);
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
