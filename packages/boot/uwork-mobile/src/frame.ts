import { randomUUID } from 'node:crypto'

/** V4 distinguishes first delivery, incremental updates and explicit recovery. */
export const DeliveryKind = { Initial: 'initial', Online: 'online', Recovery: 'recovery' } as const
/** V4 distinguishes first delivery, incremental updates and explicit recovery. */
export type DeliveryKind = typeof DeliveryKind[keyof typeof DeliveryKind]

/**
 * Wrap a complete snapshot with its subscription sequence.
 * @param topic - Catalog or conversation topic.
 * @param subscriptionId - Subscription identifier assigned by the Host.
 * @param ordinal - Delivery order within this subscription.
 * @param deliveryKind - Initial, ongoing or recovery delivery.
 * @param snapshot - Safe view for this terminal.
 * @param seq - Last included change.
 * @returns V3 transport envelope for the V4 page.
 */
export function packFrame(topic: string, subscriptionId: string, ordinal: number,
  deliveryKind: DeliveryKind, snapshot: unknown, seq: number): object {
  return {
    wireVersion: 3, kind: 'complete', deliveryKind, logicalFrameId: randomUUID(),
    logicalFrameOrdinal: ordinal, topic, subscriptionId,
    frame: {
      topic, subscriptionId, fromSeq: 0, toSeq: seq, sentAt: Date.now(),
      payload: { kind: 'snapshot', snapshot },
    },
  }
}
