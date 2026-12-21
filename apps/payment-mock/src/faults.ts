// Chaos switches of the payment gateway (architecture.md section 8, spec section 3.6). Change them with
//   PUT http://127.0.0.1:9404/internal/chaos  (Authorization: Bearer $CHAOS_TOKEN)
//   body {"payment_latency_ms": 8000, "payment_error_rate": 0.3}   (game day GD-2)
import type { FaultDefinition } from '@flashmart/telemetry';

export const PAYMENT_FAULTS = {
  payment_latency_ms: {
    description: 'Delay added to POST /sessions and to every callback attempt',
    off: 0,
    min: 0,
    max: 30_000,
  },
  payment_error_rate: {
    description: 'Share of POST /sessions answered with 503, and of callback attempts that fail',
    off: 0,
    min: 0,
    max: 1,
  },
  payment_duplicate_rate: {
    description: 'Share of delivered callbacks sent once more with the same provider_txn_id',
    off: 0,
    min: 0,
    max: 1,
  },
  payment_drop_rate: {
    description: 'Share of completed sessions whose callback is never sent',
    off: 0,
    min: 0,
    max: 1,
  },
} satisfies Record<string, FaultDefinition>;

export type PaymentFault = keyof typeof PAYMENT_FAULTS;
