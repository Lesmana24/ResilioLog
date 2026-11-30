import type { NodeId } from '@resiliolog/crdt-core';

const DEFAULT_RELAY_BASE = 'https://ntfy.sh/resiliolog-mesh-v1';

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
) {
  try {
    const wrapper = JSON.parse(rawLine) as { event?: string; message?: string };
    if (wrapper.event && wrapper.event !== 'message') return;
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
      if (seenBlobs.size > 50) {
        seenBlobs.clear();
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
): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }
  if (typeof fetch !== 'function' || !blob) {
    return false;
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
  let source: EventSource | null = null;

  if (typeof EventSource !== 'undefined') {
    try {
      source = new EventSource(`${baseUrl}/sse?since=10m`);
      source.onmessage = (event: MessageEvent<string>) => {
        if (!closed) {
          parseRelayLine(event.data, myNodeId, seenBlobs, onEnvelope);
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
    if (closed || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    if (typeof fetch !== 'function') return;
    try {
      const res = await fetch(`${baseUrl}/json?poll=1&since=10m`);
      if (!res.ok) return;
      const text = await res.text();
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed) {
          parseRelayLine(trimmed, myNodeId, seenBlobs, onEnvelope);
        }
      }
    } catch {
      // Ignore transient network errors
    }
  }

  // Immediate pull on subscribe + periodic fallback every 8s
  void pollOnce();
  const pollTimer = window.setInterval(() => {
    void pollOnce();
  }, 8000);

  return () => {
    closed = true;
    window.clearInterval(pollTimer);
    source?.close();
  };
}
