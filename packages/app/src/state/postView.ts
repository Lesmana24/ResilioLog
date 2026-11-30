import type { DistributionEntry, ItemId, ItemState, NodeId, Tag } from '@resiliolog/crdt-core';
import { bcGranted, bcLocalRights, bcRemainingRatio } from '../engine/resilioEngine';
import type { ItemViewModel } from './useReplica';

export type KnownPostId = 'POSKO-A04' | 'POSKO-B07' | 'POSKO-C02';

export function postIdToNodeId(postId: KnownPostId): NodeId {
  if (postId === 'POSKO-B07') return 'poskob07';
  if (postId === 'POSKO-C02') return 'poskoc02';
  return 'poskoa04';
}

export function normalizePostId(officerId: string): KnownPostId {
  const upper = officerId.toUpperCase();
  if (upper.includes('C02') || upper.includes('C-02')) return 'POSKO-C02';
  if (upper.includes('B07') || upper.includes('B-07')) return 'POSKO-B07';
  return 'POSKO-A04';
}

const POST_BASELINES: Record<
  'POSKO-B07' | 'POSKO-C02',
  Record<ItemId, { stock: number; granted: number; localRights: number }>
> = {
  'POSKO-C02': {
    sembako: { stock: 64, granted: 80, localRights: 10 },
    'air-19l': { stock: 110, granted: 150, localRights: 25 },
    'trauma-kit': { stock: 9, granted: 30, localRights: 4 },
  },
  'POSKO-B07': {
    sembako: { stock: 540, granted: 200, localRights: 200 },
    'air-19l': { stock: 820, granted: 400, localRights: 400 },
    'trauma-kit': { stock: 92, granted: 60, localRights: 60 },
  },
};

export function computePostItems(
  postId: KnownPostId,
  baseItems: ItemViewModel[],
  distributionEntries: ReadonlyArray<{ tag: Tag; el: DistributionEntry }>,
  crdtItems?: Record<ItemId, ItemState>,
): ItemViewModel[] {
  const postNodeId = postIdToNodeId(postId);
  const compactTag = postId.replace(/[\s-]+/g, '');
  const deltas: Record<string, number> = {};

  for (const { el } of distributionEntries) {
    const hay = `${el.counterparty ?? ''} ${el.reason ?? ''} ${el.note ?? ''}`
      .toUpperCase()
      .replace(/[\s-]+/g, '');
    if (!hay.includes(compactTag)) continue;
    const sign = el.kind === 'receive' ? 1 : -1;
    deltas[el.itemId] = (deltas[el.itemId] ?? 0) + sign * el.qty;
  }

  return baseItems.map((item) => {
    const crdtItem = crdtItems?.[item.id];
    if (crdtItem) {
      const granted = bcGranted(crdtItem.quota, postNodeId);
      const localRights = bcLocalRights(crdtItem.quota, postNodeId);
      const remainingRatio = bcRemainingRatio(crdtItem.quota, postNodeId);
      const baseStock =
        postId === 'POSKO-A04'
          ? item.stock
          : (POST_BASELINES[postId]?.[item.id]?.stock ?? item.stock);
      const stock =
        postId === 'POSKO-A04' ? item.stock : Math.max(0, baseStock + (deltas[item.id] ?? 0));
      return {
        ...item,
        stock,
        granted,
        localRights,
        remainingRatio,
      };
    }

    if (postId === 'POSKO-A04') {
      return item;
    }

    const base = POST_BASELINES[postId][item.id] ?? {
      stock: item.stock,
      granted: item.granted,
      localRights: item.localRights,
    };
    const delta = deltas[item.id] ?? 0;
    const stock = Math.max(0, base.stock + delta);
    const localRights = Math.max(0, base.localRights + delta);
    const granted = Math.max(base.granted, localRights);
    const remainingRatio = granted > 0 ? localRights / granted : 0;
    return {
      ...item,
      stock,
      granted,
      localRights,
      remainingRatio,
    };
  });
}
