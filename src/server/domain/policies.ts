/**
 * Named studio policy constants, colocated so they can be found in one
 * place. Values are unchanged from where they previously lived
 * (bookings.ts, corporate-bookings.ts, reschedules.ts) — this file only
 * centralizes them, it does not change any of them.
 */

/** Plans with this many (or more) credits are treated as unlimited and never decrement. */
export const UNLIMITED_CREDITS = 999;

/**
 * Members may cancel a personal booking free of charge up to this many
 * hours before the class starts. Cancelling later still frees the spot
 * but forfeits the credit.
 */
export const FREE_CANCELLATION_HOURS = 12;

/**
 * Corporate members may cancel free of charge up to this many hours
 * before the class starts — more generous than the personal window.
 */
export const CORPORATE_FREE_CANCELLATION_HOURS = 24;

/**
 * Members may reschedule a personal booking free of charge up to this many
 * hours before the original class starts — more generous than the
 * cancellation policy.
 */
export const FREE_RESCHEDULE_HOURS = 4;
