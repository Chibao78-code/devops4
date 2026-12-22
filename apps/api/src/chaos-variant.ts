// Game day images (architecture.md sections 8 and 10.1, plan 8.2): .github/workflows/chaos-image.yml
// builds the api with the build argument CHAOS_VARIANT, which the image keeps as an environment
// variable. Normal images have none, so nothing here changes them.
//   oversell     GD-3: the switch `oversell` starts on (read stock, check in code, decrement
//                without the condition), tag ...-oversell
//   cardinality  GD-5: http_server_request_duration_seconds gets a user_id label from customer_ref,
//                the forbidden label that blows up the series of the api, tag ...-cardinality
// Like every switch, a variant acts only when CHAOS_ENABLED=true and APP_ENV is not production
// (Chaos ignores its initial values otherwise). Every variant switch can be turned off through
// /internal/chaos; the game day fix is the rollback to the previous tag.
import {
  Histogram,
  HTTP_DURATION_BUCKETS,
  type Chaos,
  type FaultDefinition,
  type Metrics,
  type RoutedRequest,
} from '@flashmart/telemetry';
import { API_FAULTS } from './chaos.ts';

export const CHAOS_VARIANTS = ['oversell', 'cardinality'] as const;
export type ChaosVariant = (typeof CHAOS_VARIANTS)[number];

const CARDINALITY_FAULTS = {
  http_user_id_label: {
    description:
      '1: http_server_request_duration_seconds gets user_id = customer_ref (GD-5, cardinality image only)',
    off: 0,
    min: 0,
    max: 1,
  },
} satisfies Record<string, FaultDefinition>;

/** The switches of the api; the cardinality image has one more. */
export function apiFaults(variant: ChaosVariant | undefined): Record<string, FaultDefinition> {
  return variant === 'cardinality' ? { ...API_FAULTS, ...CARDINALITY_FAULTS } : API_FAULTS;
}

/** The switches a variant turns on at start (Chaos `initial`). */
export function variantFaults(variant: ChaosVariant | undefined): Record<string, number> {
  switch (variant) {
    case 'oversell':
      return { oversell: 1 };
    case 'cardinality':
      return { http_user_id_label: 1 };
    default:
      return {};
  }
}

const HTTP_DURATION = 'http_server_request_duration_seconds';

/**
 * GD-5: re-creates the HTTP duration histogram with a user_id label and returns the extraLabels
 * function of httpTelemetry that fills it from the customer_ref of the request body while the
 * switch is on. Without the variant, returns undefined and leaves the metric alone.
 */
export function userIdLabel(
  variant: ChaosVariant | undefined,
  metrics: Metrics,
  chaos: Chaos,
): ((req: RoutedRequest) => Record<string, string>) | undefined {
  if (variant !== 'cardinality' || !chaos.enabled) return undefined;
  metrics.registry.removeSingleMetric(HTTP_DURATION);
  metrics.httpServerDuration = new Histogram({
    name: HTTP_DURATION,
    help: 'Duration of HTTP requests handled by this service, by route template.',
    labelNames: ['method', 'route', 'status_code', 'user_id'],
    buckets: HTTP_DURATION_BUCKETS,
    registers: [metrics.registry],
  });
  return (req): Record<string, string> => {
    if (chaos.value('http_user_id_label') !== 1) return {};
    const body = (req as RoutedRequest & { body?: unknown }).body;
    const ref =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>)['customer_ref']
        : undefined;
    return typeof ref === 'string' ? { user_id: ref } : {};
  };
}
