import { z } from "zod";

export const InsightsRangeSchema = z.enum(["7d", "30d"]);
export type InsightsRange = z.infer<typeof InsightsRangeSchema>;

export const InsightsSummaryDtoSchema = z.object({
  range: InsightsRangeSchema,
  locationId: z.string().nullable(),
  /** Every token issued in the period's clinic days (04:00 to 04:00, location time; QM-69). */
  totalEntries: z.number().int().min(0),
  totalServed: z.number().int().min(0),
  walkInCount: z.number().int().min(0),
  onlineCount: z.number().int().min(0),
  noShowCount: z.number().int().min(0),
  /** Cancelled by the visitor or removed by staff. */
  cancelledCount: z.number().int().min(0),
  /** Not reached before the clinic day ended (QM-62); optional for older API versions. */
  expiredCount: z.number().int().min(0).optional(),
  /** Still waiting or being served (QM-69); optional for older API versions. */
  activeCount: z.number().int().min(0).optional(),
  /** No-shows as a share of the turns that came up (served + no-show); 0 when there are none. */
  noShowRate: z.number().min(0).max(1),
  /** Served visits with a recorded call and finish: what both averages cover (QM-69). */
  timedVisitCount: z.number().int().min(0).optional(),
  /** Joining to being called, averaged over the timed visits; null when there are none. */
  avgWaitMinutes: z.number().min(0).nullable(),
  /** Being called to completed, over the same visits (QM-69); optional for older API versions. */
  avgServiceMinutes: z.number().min(0).nullable().optional(),
});
export type InsightsSummaryDto = z.infer<typeof InsightsSummaryDtoSchema>;

/** `GET /insights` (QM-189). */
export const InsightsResponseSchema = z.object({ insights: InsightsSummaryDtoSchema });
export type InsightsResponse = z.infer<typeof InsightsResponseSchema>;
