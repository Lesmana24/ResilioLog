import { describe, expect, it } from 'vitest';
import { compactReplica, type Replica } from '@resiliolog/crdt-core';
import {
  ChunkCollector,
  DEFAULT_CHUNK_SIZE,
  SCHEMA_VERSION,
  applyDelta,
  bcLocalRights,
  buildEnvelope,
  canonicalize,
  chunkBlob,
  decodeEnvelope,
  encodeEnvelope,
  pnValue,
  receiveGoods,
  transferRightsFromDonor,
} from '../src/engine/resilioEngine';
import {
  decodeCourierDispatchQr,
  encodeCourierDispatchQr,
  type CourierDispatch,
} from '../src/storage/db';

function makeClusterReplica(nodeId: string): Replica {
  return {
    nodeId,
    clock: 4,
    state: {
      schemaVersion: SCHEMA_VERSION,
      items: {
        sembako: {
          meta: {
            name: 'Paket Sembako',
            unit: 'Koli',
            category: 'food',
            createdBy: 'cmdalfa7',
            createdAt: { c: 1, n: 'cmdalfa7' },
          },
          ledger: { p: { cmdalfa7: 300 }, n: {} },
          quota: {
            R: {
              cmdalfa7: { cmdalfa7: 200 },
              poskoa04: { poskoa04: 50 },
              poskob07: { poskob07: 50 },
            },
            U: {},
            O: {},
          },
          touchedAt: { c: 2, n: 'cmdalfa7' },
        },
        obat: {
          meta: {
            name: 'Obat Trauma Kit B',
            unit: 'Set',
            category: 'medicine',
            createdBy: 'cmdalfa7',
            createdAt: { c: 3, n: 'cmdalfa7' },
          },
          ledger: { p: { cmdalfa7: 100 }, n: {} },
          quota: {
            R: {
              cmdalfa7: { cmdalfa7: 80 },
              poskoa04: { poskoa04: 20 },
            },
            U: {},
            O: {},
          },
          touchedAt: { c: 4, n: 'cmdalfa7' },
        },
      },
      distributionLog: { adds: {}, removed: [] },
      topUpQueue: { adds: {}, removed: [] },
    },
  };
}

describe('app/sync-workflow (Command Center -> Kurir -> Posko)', () => {
  it('encodes and decodes CourierDispatch QR payloads cleanly', () => {
    const dispatch: CourierDispatch = {
      id: 'DSP-99A1',
      from: 'CMD-ALFA7',
      courierId: 'KURIR-01',
      createdAt: '2026-12-30T10:00:00.000Z',
      status: 'assigned',
      stops: [
        {
          id: 'STP-1',
          toPost: 'Posko A-04',
          items: [
            { itemId: 'sembako', qty: 40 },
            { itemId: 'obat', qty: 15 },
          ],
          status: 'pending',
          note: 'Prioritas darurat',
        },
      ],
    };

    const qrText = encodeCourierDispatchQr(dispatch);
    const decoded = decodeCourierDispatchQr(qrText);
    expect(decoded).not.toBeNull();
    expect(decoded?.id).toBe('DSP-99A1');
    expect(decoded?.stops[0]?.items).toEqual(dispatch.stops[0]?.items);
  });

  it('converges Command Center, Kurir, and Posko via delta + chunked QR sync', () => {
    let cmd = makeClusterReplica('cmdalfa7');
    let kurir = makeClusterReplica('kurir01');
    let poskoA = makeClusterReplica('poskoa04');

    // 1. Kurir records batched delivery for Posko A-04 (receive + transferRightsFromDonor)
    const r1 = receiveGoods(kurir, 'sembako', 40, { counterparty: 'KURIR-01 → Posko A-04' });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    const t1 = transferRightsFromDonor(r1.value, 'sembako', 'kurir01', 'poskoa04', 40);
    expect(t1.ok).toBe(true);
    if (!t1.ok) return;
    kurir = t1.value;

    const r2 = receiveGoods(kurir, 'obat', 15, { counterparty: 'KURIR-01 → Posko A-04' });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    const t2 = transferRightsFromDonor(r2.value, 'obat', 'kurir01', 'poskoa04', 15);
    expect(t2.ok).toBe(true);
    if (!t2.ok) return;
    kurir = t2.value;

    // 2. Kurir builds a delta envelope since clock=4 and chunks it for QR transfer
    const deltaEnv = buildEnvelope(kurir, 4, 'delta');
    expect(deltaEnv.type).toBe('delta');
    const blob = encodeEnvelope(deltaEnv);
    const chunks = chunkBlob(blob, deltaEnv.msgId, DEFAULT_CHUNK_SIZE);
    expect(chunks.length).toBeGreaterThanOrEqual(1);

    // 3. Posko A-04 scans QR frames via ChunkCollector and merges delta
    const collector = new ChunkCollector();
    let assembled = '';
    for (const frame of chunks) {
      const progress = collector.add(frame);
      if (progress.complete) {
        assembled = collector.assemble();
      }
    }
    expect(assembled).toBe(blob);

    const decodedEnv = decodeEnvelope(assembled);
    poskoA = applyDelta(poskoA, decodedEnv.payload as typeof poskoA.state, decodedEnv.until);
    cmd = applyDelta(cmd, decodedEnv.payload as typeof cmd.state, decodedEnv.until);

    // 4. All three nodes converge to identical canonical state and updated rights/stock
    expect(canonicalize(poskoA.state)).toStrictEqual(canonicalize(kurir.state));
    expect(canonicalize(cmd.state)).toStrictEqual(canonicalize(kurir.state));
    expect(pnValue(poskoA.state.items.sembako!.ledger)).toBe(340);
    expect(bcLocalRights(poskoA.state.items.sembako!.quota, 'poskoa04')).toBe(90);
    expect(bcLocalRights(poskoA.state.items.obat!.quota, 'poskoa04')).toBe(35);

    // 5. Tombstone compaction preserves canonical state when no tombstones exist
    const compacted = compactReplica(poskoA, 4);
    expect(canonicalize(compacted.state)).toStrictEqual(canonicalize(poskoA.state));
  });
});
