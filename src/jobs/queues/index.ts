/**
 * BullMQ queue definitions.
 *
 * Three queues, each for work that must not happen inside a request:
 *
 *   email    ZeptoMail sends. A slow provider must never hold a DB transaction
 *            open or delay an HTTP response.
 *   payment  The 30s auto-confirm (test mode) and the unpaid-order stock sweep.
 *   maintenance  Periodic housekeeping.
 *
 * Producers import from here. The consumer process is src/jobs/worker.ts, run
 * separately (`npm run worker`) so mail throughput cannot starve the API.
 */
import { Queue, type JobsOptions } from 'bullmq';
import { queueRedis } from '@/lib/redis';
import type { CustomerTemplateName, StaffTemplateName } from '@/integrations/zeptomail/templates';

/** BullMQ forbids ':' in queue names — it is the Redis key separator. */
export const QUEUE_NAMES = {
  email: 'zewa-email',
  payment: 'zewa-payment',
  maintenance: 'zewa-maintenance',
  publish: 'zewa-site-publish',
} as const;

/**
 * Retry with exponential backoff. Mail and gateway calls fail transiently far
 * more often than permanently, so retrying is usually the right answer.
 *
 * Completed/failed jobs are retained briefly for debugging, then trimmed so Redis
 * does not grow without bound.
 */
const defaultJobOptions: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600, count: 5000 },
};

// ---- Job payloads ----------------------------------------------------------

export interface CustomerEmailJob {
  kind: 'customer';
  /** EmailLog row to update on success — the audit of what was actually sent. */
  orderEmailId: string;
  orderNo: string;
  template: CustomerTemplateName;
  /** Attach the invoice PDF (order-shipped only, §6.5). */
  attachInvoice?: boolean;
  extra?: Record<string, unknown>;
}

export interface StaffEmailJob {
  kind: 'staff';
  template: StaffTemplateName;
  context: Record<string, unknown>;
}

export interface InvitationEmailJob {
  kind: 'invitation';
  recipientName: string;
  recipientEmail: string;
  roleLabel: string;
  inviteUrl: string;
  expiresInHours: number;
}

export type EmailJob = CustomerEmailJob | StaffEmailJob | InvitationEmailJob;

export interface AutoConfirmJob {
  /**
   * TEMPORARY — development only.
   * TODO: Replace with production Razorpay verification.
   * Simulates the gateway confirming a payment 30s after creation.
   */
  kind: 'auto-confirm';
  orderNo: string;
  gatewayOrderId: string;
}

export interface ReleaseStockJob {
  /** Cancels an unpaid online order and returns its stock. Production behaviour. */
  kind: 'release-unpaid';
  orderNo: string;
}

export type PaymentJob = AutoConfirmJob | ReleaseStockJob;

export interface ReconcileMediaJob {
  /**
   * Make Cloudinary and the database agree: resolve media stuck PENDING because
   * a notification never arrived, and destroy assets that were uploaded and
   * never attached to anything.
   *
   * The webhook is the fast path; this is what makes a MISSED webhook
   * survivable. Without it a video sits PENDING forever and an abandoned upload
   * bills forever.
   */
  kind: 'reconcile-media';
}

/**
 * Z-Coin housekeeping (ZSOP004 §3.5, §4.3, §8.1 #2, §9.2).
 *
 * Four distinct cadences, because they are waiting for four different things:
 * reservations die in minutes, unlocks in days, expiry daily, reconciliation
 * nightly. One combined sweep would have to run at the fastest cadence and do
 * the slowest work.
 */
export interface LoyaltySweepJob {
  kind: 'loyalty-reservations' | 'loyalty-unlock' | 'loyalty-expiry' | 'loyalty-reconcile';
}

export interface PublishScheduledJob {
  /** Publish articles whose scheduledAt has passed. */
  kind: 'publish-scheduled-articles';
}

export interface RecoverLatePaymentsJob {
  /** Find payments Razorpay captured for orders we had cancelled as unpaid. */
  kind: 'recover-late-payments';
}

export interface WeeklyExportJob {
  /** Email the weekly backup workbook: customers, orders, Seeds (modules/exports/weekly-export.ts). */
  kind: 'weekly-data-export';
}

export type MaintenanceJob = ReconcileMediaJob | LoyaltySweepJob | PublishScheduledJob | RecoverLatePaymentsJob | WeeklyExportJob;

/**
 * Make the storefront serve a website publication, and prove it.
 *
 * Its own queue rather than `maintenance`: verification waits on the
 * storefront for up to minutes (twenty with a full rebuild), and the loyalty
 * reservation sweep on the maintenance queue must run every five.
 */
export interface SitePublishJob {
  publicationId: string;
  mode: 'revalidate' | 'deploy-hook';
}

// ---- Queues ----------------------------------------------------------------

export const emailQueue = new Queue<EmailJob>(QUEUE_NAMES.email, {
  connection: queueRedis,
  defaultJobOptions,
});

export const paymentQueue = new Queue<PaymentJob>(QUEUE_NAMES.payment, {
  connection: queueRedis,
  defaultJobOptions: {
    ...defaultJobOptions,
    // A missed auto-confirm should surface fast rather than retry for minutes.
    attempts: 3,
  },
});

export const maintenanceQueue = new Queue<MaintenanceJob>(QUEUE_NAMES.maintenance, {
  connection: queueRedis,
  defaultJobOptions: {
    ...defaultJobOptions,
    /*
     * Housekeeping does not deserve five attempts.
     *
     * Every sweep is idempotent and runs again on the next tick, so a failure
     * costs at most one interval. Retrying hard would instead stack overlapping
     * sweeps against Cloudinary during exactly the outage that caused the
     * failure.
     */
    attempts: 2,
    backoff: { type: 'fixed', delay: 60_000 },
  },
});

export const publishQueue = new Queue<SitePublishJob>(QUEUE_NAMES.publish, {
  connection: queueRedis,
  defaultJobOptions: {
    ...defaultJobOptions,
    // Four tries over ~2 minutes covers a storefront cold start or a deploy in
    // progress; past that a human should look, and the CMS shows Retry.
    attempts: 4,
    backoff: { type: 'exponential', delay: 10_000 },
  },
});

/**
 * How often reconciliation runs.
 *
 * Chosen against what it is waiting for, not for tidiness. The orphan sweep only
 * acts on uploads older than six hours, so running more often than hourly finds
 * nothing new; and a video whose webhook was lost should not wait a whole day to
 * appear. Hourly is comfortably inside both.
 */
const RECONCILE_EVERY_MS = 60 * 60 * 1000;

/**
 * Register the recurring reconciliation sweep.
 *
 * Idempotent by construction. BullMQ keys a repeatable job on its name plus its
 * repeat options, so calling this on every worker boot — including several
 * workers booting at once — leaves exactly one schedule rather than one per
 * process. The explicit `jobId` makes that guarantee legible rather than
 * incidental.
 */
/**
 * Z-Coin sweep cadences (ZSOP004).
 *
 * §8.1 #2 fixes the reservation sweeper at 5 minutes against a 30-minute TTL.
 * The rest are chosen against what they wait for: unlock and expiry are
 * day-grained, so hourly is comfortably inside both while keeping the
 * "coins are ready" notification prompt.
 */
const LOYALTY_RESERVATION_EVERY_MS = 5 * 60 * 1000;
const LOYALTY_UNLOCK_EVERY_MS = 60 * 60 * 1000;
const LOYALTY_EXPIRY_EVERY_MS = 60 * 60 * 1000;
const LOYALTY_RECONCILE_EVERY_MS = 24 * 60 * 60 * 1000;

export async function scheduleMaintenance(): Promise<void> {
  for (const [kind, every] of [
    ['loyalty-reservations', LOYALTY_RESERVATION_EVERY_MS],
    ['loyalty-unlock', LOYALTY_UNLOCK_EVERY_MS],
    ['loyalty-expiry', LOYALTY_EXPIRY_EVERY_MS],
    ['loyalty-reconcile', LOYALTY_RECONCILE_EVERY_MS],
  ] as const) {
    await maintenanceQueue.add(
      kind,
      { kind },
      {
        repeat: { every },
        jobId: kind,
        removeOnComplete: { count: 24 },
        removeOnFail: { count: 24 },
      },
    );
  }

  /*
   * Scheduled article publishing. A minute is the promise an editor can read
   * off the schedule picker; the sweep is one indexed query when nothing is due.
   */
  await maintenanceQueue.add(
    'publish-scheduled-articles',
    { kind: 'publish-scheduled-articles' },
    {
      repeat: { every: 60 * 1000 },
      jobId: 'publish-scheduled-articles',
      removeOnComplete: { count: 24 },
      removeOnFail: { count: 24 },
    },
  );

  /*
   * Captured-after-cancel recovery. The webhook is the fast path; this hourly
   * check is what makes a missed webhook survivable for a paying customer.
   */
  await maintenanceQueue.add(
    'recover-late-payments',
    { kind: 'recover-late-payments' },
    {
      repeat: { every: 60 * 60 * 1000 },
      jobId: 'recover-late-payments',
      removeOnComplete: { count: 24 },
      removeOnFail: { count: 24 },
    },
  );

  /*
   * Weekly data export, Mondays 06:00 IST. Supabase Free keeps no backups,
   * so this emailed workbook is the business's own copy.
   */
  await maintenanceQueue.add(
    'weekly-data-export',
    { kind: 'weekly-data-export' },
    {
      repeat: { pattern: '0 6 * * 1', tz: 'Asia/Kolkata' },
      jobId: 'weekly-data-export',
      removeOnComplete: { count: 8 },
      removeOnFail: { count: 8 },
    },
  );

  await maintenanceQueue.add(
    'reconcile-media',
    { kind: 'reconcile-media' },
    {
      repeat: { every: RECONCILE_EVERY_MS },
      jobId: 'reconcile-media',
      /*
       * A missed window is not worth catching up on. If the worker was down for
       * six hours, running six sweeps back to back would hammer Cloudinary to
       * reach the same state one sweep reaches.
       */
      removeOnComplete: { count: 24 },
      removeOnFail: { count: 24 },
    },
  );
}

/** Close producers on shutdown so Redis connections drain cleanly. */
export async function closeQueues(): Promise<void> {
  await Promise.allSettled([
    emailQueue.close(),
    paymentQueue.close(),
    maintenanceQueue.close(),
    publishQueue.close(),
  ]);
}
