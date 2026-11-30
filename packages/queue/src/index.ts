import {
  Queue,
  Worker,
  Processor,
  QueueOptions,
  WorkerOptions,
  Job,
  QueueEvents,
} from "bullmq";
import { createHash } from "node:crypto";
import { getBullMqRedisConnection } from "@vibress/cache";
import { getActiveTraceContext, withSpan } from "@vibress/observability";

export { Queue, Worker, Job, QueueEvents, getBullMqRedisConnection };

function buildTraceparent(traceCtx: {
  traceId: string;
  spanId: string;
}): string {
  return `00-${traceCtx.traceId}-${traceCtx.spanId}-01`;
}
export type { Processor, QueueOptions, WorkerOptions };

// W1-T06: The deployment operator (not an incoming job) defines the
// installation's BullMQ namespace. A Redis ACL on the corresponding service
// identity is the enforcing boundary; this prefix is *not* authorization.
export function getQueueIsolationOptions(
  env: Readonly<Record<string, string | undefined>> = process.env,
): { readonly prefix?: string } {
  const mode = env.VIBRESS_REQUIRE_INSTALLATION_ISOLATION;
  if (mode !== undefined && mode !== "0" && mode !== "1") {
    throw new Error("Invalid installation isolation mode");
  }
  const prefix = env.VIBRESS_QUEUE_PREFIX;
  const installation = env.VIBRESS_INSTALLATION_ID;
  if (mode === "1" && (!prefix || !installation)) {
    throw new Error("Installation-scoped queue identity and prefix are required");
  }
  if (prefix !== undefined) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9:_-]{2,127}$/.test(prefix)) {
      throw new Error("Invalid installation queue prefix");
    }
    if (!installation || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(installation) ||
        !prefix.endsWith(`:${installation}:bull`)) {
      throw new Error("Queue prefix must be bound to the operator installation identity");
    }
  } else if (installation && mode === "1") {
    throw new Error("Missing installation queue prefix");
  }
  return prefix === undefined ? {} : { prefix };
}

export const QUEUE_NAMES = {
  EMAIL_DELIVERY: "vibress-email-delivery",
  WEBHOOK_DELIVERY: "vibress-webhook-delivery",
  SEARCH: "vibress-search",
  ANALYTICS: "vibress-analytics",
  PLUGIN_EVENTS: "vibress-plugin-events",
  PLATFORM_ACTIONS: "vibress-platform-actions",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

/**
 * M02 Track A — tenant/application-scoped platform action delivery.
 *
 * The envelope is opaque here; @vibress/tenancy authenticates it. Keeping the
 * queue contract free of tenancy types avoids a package cycle.
 */
export interface PlatformActionQueueJob {
  readonly envelope: unknown;
  readonly traceparent?: string;
}

/**
 * Stable BullMQ job id for one signed operation identity. BullMQ de-duplicates
 * only while the job record exists; the PostgreSQL receipt is the durable
 * guard across crashes, queue restores and completed-job eviction.
 */
export function platformActionJobId(identity: {
  readonly installationId: string;
  readonly applicationId: string;
  readonly tenantId: string;
  readonly nonce: string;
}): string {
  const digest = createHash("sha256")
    .update(
      [
        identity.installationId,
        identity.applicationId,
        identity.tenantId,
        identity.nonce,
      ].join("\u0000"),
    )
    .digest("hex");
  return `platform-action-${digest}`;
}

export type JobScope =
  | { scope: "publication"; publicationId: string }
  | { scope: "system"; publicationId?: undefined };

export function assertJobScope(data: unknown): JobScope {
  if (!data || typeof data !== "object") {
    throw new Error("Job data must be an object");
  }
  const obj = data as Record<string, unknown>;
  if (obj.scope === "publication") {
    const pubId =
      typeof obj.publicationId === "string" && obj.publicationId.trim()
        ? obj.publicationId.trim()
        : typeof (obj.doc as Record<string, unknown> | undefined)?.publicationId === "string"
          ? ((obj.doc as Record<string, unknown>).publicationId as string).trim()
          : typeof (obj.event as Record<string, unknown> | undefined)?.publicationId === "string"
            ? ((obj.event as Record<string, unknown>).publicationId as string).trim()
            : undefined;
    if (!pubId) {
      throw new Error("Publication-scoped job must include a non-empty publicationId");
    }
    return { scope: "publication", publicationId: pubId };
  }
  if (obj.scope === "system") {
    return { scope: "system" };
  }

  // Explicit publicationId provided directly or in nested doc/event
  const candidatePubId =
    typeof obj.publicationId === "string" && obj.publicationId.trim()
      ? obj.publicationId.trim()
      : typeof (obj.doc as Record<string, unknown> | undefined)?.publicationId === "string"
        ? ((obj.doc as Record<string, unknown>).publicationId as string).trim()
        : typeof (obj.event as Record<string, unknown> | undefined)?.publicationId === "string"
          ? ((obj.event as Record<string, unknown>).publicationId as string).trim()
          : undefined;

  if (candidatePubId) {
    return { scope: "publication", publicationId: candidatePubId };
  }

  throw new Error("Job payload must specify scope: 'publication' (with publicationId) or scope: 'system'");
}

export interface EmailDeliveryJob {
  scope?: "publication" | "system" | undefined;
  publicationId?: string | undefined;
  sendId: string;
  recipientIds: string[];
  traceparent?: string | undefined;
}

export interface WebhookDeliveryJob {
  scope?: "publication" | "system" | undefined;
  publicationId?: string | undefined;
  deliveryId: string;
  endpointId: string;
  traceparent?: string | undefined;
}

export interface SearchQueueJob {
  scope?: "publication" | "system" | undefined;
  publicationId?: string | undefined;
  op: "upsert" | "remove" | "rebuild";
  doc?: {
    entityType: string;
    entityId: string;
    title: string;
    bodyText?: string | undefined;
    slug?: string | undefined;
    url?: string | undefined;
    publicationId?: string | undefined;
  } | undefined;
  entityType?: string | undefined;
  entityId?: string | undefined;
  traceparent?: string | undefined;
}

export interface AnalyticsQueueJob {
  scope?: "publication" | "system" | undefined;
  publicationId?: string | undefined;
  event: {
    eventId: string;
    publicationId?: string | undefined;
    eventName: string;
    occurredAt?: Date | string | undefined;
    actorType?: string | null | undefined;
    actorId?: string | null | undefined;
    entityType?: string | null | undefined;
    entityId?: string | null | undefined;
    /** Public web traffic fields (privacy-safe). */
    path?: string | null | undefined;
    visitorHash?: string | null | undefined;
    referrerDomain?: string | null | undefined;
    isBot?: boolean | null | undefined;
    context?: Record<string, unknown> | null | undefined;
    properties?: Record<string, unknown> | null | undefined;
  };
  traceparent?: string | undefined;
}

export const QUEUE_DEFAULTS = {
  EMAIL: {
    attempts: 5,
    backoff: { type: "exponential" as const, delay: 5000 },
    removeOnComplete: 500,
    removeOnFail: 1000,
  },
  STANDARD: {
    attempts: 3,
    removeOnComplete: 500,
    removeOnFail: 1000,
  },
};

export function createQueue<T = unknown>(
  queueName: string,
  defaultJobOptions?: QueueOptions["defaultJobOptions"],
): Queue<T> {
  return new Queue<T>(queueName, {
    connection: getBullMqRedisConnection(),
    ...getQueueIsolationOptions(),
    defaultJobOptions: defaultJobOptions ?? QUEUE_DEFAULTS.STANDARD,
  });
}

export function createWorker<T = unknown>(
  queueName: string,
  processor: Processor<T>,
  options?: Partial<WorkerOptions>,
): Worker<T> {
  return new Worker<T>(queueName, processor, {
    connection: getBullMqRedisConnection(),
    concurrency: 1,
    ...options,
    ...getQueueIsolationOptions(),
  });
}

/**
 * Adds a job to a queue inside an OpenTelemetry span, attaching the active
 * traceId to the job payload so the worker can continue the trace across
 * process boundaries. When tracing is disabled this behaves exactly like
 * queue.add with no overhead.
 */
export async function enqueueTraced<T extends { traceparent?: string | undefined }>(
  queue: Queue<T>,
  jobName: string,
  payload: T,
  options?: QueueOptions["defaultJobOptions"] & { jobId?: string },
): Promise<unknown> {
  const traceCtx = getActiveTraceContext();
  const data = (
    traceCtx ? { ...payload, traceparent: buildTraceparent(traceCtx) } : payload
  ) as T;
  return withSpan(
    `queue.enqueue.${jobName}`,
    () =>
      queue.add(
        jobName as never,
        data as Parameters<Queue<T>["add"]>[1],
        options,
      ),
    {
      "messaging.system": "bullmq",
      "messaging.operation": "enqueue",
      "messaging.destination": queue.name,
      ...(traceCtx ? { "vibress.trace_id": traceCtx.traceId } : {}),
    },
  );
}
