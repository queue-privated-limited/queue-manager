import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import type { PrismaClient } from "../../../generated/prisma/client";
import { checkRateLimit, refundRateLimit } from "../rate-limit";
import { escapeHtml } from "./passwordReset";
import { sendEmail, type EmailMessage } from "./resend";

/**
 * QM-81 (ADR-007): the founder approves clinics with `apps/api/scripts/review-clinics.ts`, and is
 * told by email when there is something to look at:
 * - a new clinic owner confirmed their sign-up, so a clinic is waiting for review;
 * - an approved clinic added or renamed a location (accepted risk: visitors see the change until
 *   the founder suspends the clinic, so the founder is told at once).
 *
 * The recipient is `FOUNDER_REVIEW_EMAIL`; unset, nothing is sent and `NOT_CONFIGURED` is logged.
 * Subjects are fixed. Everything an owner typed is HTML-escaped, and the emails hold no links and
 * no phone numbers. All founder emails share one cap (`FOUNDER_EMAILS_PER_HOUR`,
 * `FOUNDER_EMAILS_PER_DAY`), so a flood of sign-ups can't flood the founder's inbox; like every
 * limit in the API it is kept in memory per instance (accepted risk, QM-72 moves them). Logs carry
 * ids and outcome codes only.
 */
export const FOUNDER_REVIEW_SUBJECT = "Queue Manager: a new clinic is waiting for review";
export const FOUNDER_LOCATION_SUBJECT = "Queue Manager: an approved clinic added or renamed a location";
export const FOUNDER_EMAILS_PER_HOUR = 10;
export const FOUNDER_EMAILS_PER_DAY = 30;

const HOUR_KEY = "founder-email:hour";
const DAY_KEY = "founder-email:day";

export type FounderEmailOutcome = "SENT" | "SKIPPED" | "NOT_CONFIGURED" | "RATE_LIMITED" | string;

/** Takes one slot of both caps, or none. */
function reserveFounderEmail(): boolean {
  if (!checkRateLimit(HOUR_KEY, FOUNDER_EMAILS_PER_HOUR, 60 * 60_000).allowed) return false;
  if (!checkRateLimit(DAY_KEY, FOUNDER_EMAILS_PER_DAY, 24 * 60 * 60_000).allowed) {
    refundRateLimit(HOUR_KEY);
    return false;
  }
  return true;
}

function releaseFounderEmail(): void {
  refundRateLimit(HOUR_KEY);
  refundRateLimit(DAY_KEY);
}

/** Sends one founder email within the caps; `ids` is what the log line names (ids only). */
async function sendToFounder(kind: string, ids: string, build: (to: string) => EmailMessage): Promise<FounderEmailOutcome> {
  const to = process.env.FOUNDER_REVIEW_EMAIL?.trim();
  const log = (outcome: string) => {
    const line = `[founder-review] ${kind} ${ids} outcome=${outcome}`;
    if (outcome === "SENT") console.info(line);
    else console.warn(line);
    return outcome;
  };
  if (!to) return log("NOT_CONFIGURED");
  if (!reserveFounderEmail()) return log("RATE_LIMITED");
  // `sendEmail` never throws, and its error is a code, never the message body.
  const result = await sendEmail(build(to));
  if (!result.ok) {
    releaseFounderEmail();
    return log(result.error);
  }
  return log("SENT");
}

/** Lower case, letters and digits only, accents dropped: "Apollo-CLINIC!" is "apolloclinic". */
function nameKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export function similarName(a: string, b: string): boolean {
  const key = nameKey(a);
  return key !== "" && key === nameKey(b);
}

type Line = [label: string, value: string];

function render(intro: string, lines: Line[], outro: string): { text: string; html: string } {
  const text = [intro, "", ...lines.map(([label, value]) => `${label}: ${value}`), "", outro].join("\n");
  const html = [
    `<p>${escapeHtml(intro)}</p>`,
    "<ul>",
    ...lines.map(([label, value]) => `<li>${escapeHtml(label)}: ${escapeHtml(value)}</li>`),
    "</ul>",
    `<p>${escapeHtml(outro)}</p>`,
  ].join("\n");
  return { text, html };
}

const SCRIPT_HINT =
  "Review it with the review-clinics script (apps/api/scripts/review-clinics.ts): list, then approve, reject or suspend.";

export type NewClinicFacts = {
  organizationId: string;
  name: string;
  category: string;
  locationCount: number;
  createdAt: Date;
  ownerEmail: string;
  similarNameRejected: boolean;
};

export function buildNewClinicEmail(to: string, facts: NewClinicFacts): EmailMessage {
  const { text, html } = render(
    "A new clinic signed up and is waiting for your review. Visitors can't see it until you approve it.",
    [
      ["Clinic id", facts.organizationId],
      ["Name", facts.name],
      ["Category", facts.category],
      ["Locations", String(facts.locationCount)],
      ["Created", facts.createdAt.toISOString()],
      ["Owner's email", facts.ownerEmail],
      ["A similar name was rejected or suspended before", facts.similarNameRejected ? "yes" : "no"],
    ],
    SCRIPT_HINT,
  );
  return { to, subject: FOUNDER_REVIEW_SUBJECT, text, html };
}

export type LocationChangeFacts = {
  organizationId: string;
  organizationName: string;
  locationId: string;
  change: "CREATED" | "RENAMED";
  name: string;
  previousName: string | null;
};

export function buildLocationChangeEmail(to: string, facts: LocationChangeFacts): EmailMessage {
  const lines: Line[] = [
    ["Clinic id", facts.organizationId],
    ["Clinic", facts.organizationName],
    ["Location id", facts.locationId],
    ["Change", facts.change === "CREATED" ? "new location" : "renamed"],
    ...(facts.previousName !== null ? ([["Previous name", facts.previousName]] as Line[]) : []),
    ["Name", facts.name],
  ];
  const { text, html } = render(
    "An approved clinic added or renamed a location. Visitors can already see it; suspend the clinic if it isn't right.",
    lines,
    SCRIPT_HINT,
  );
  return { to, subject: FOUNDER_LOCATION_SUBJECT, text, html };
}

/** Names of clinics rejected or suspended before, read to flag a sign-up that reuses one. */
const PAST_REFUSALS_CHECKED = 1000;

/**
 * Emails the founder that a clinic is waiting for review: called after a SERVICE_PROVIDER's
 * sign-up confirmation has committed. Only a clinic still PENDING is reported.
 */
export async function notifyFounderOfNewClinic(prisma: PrismaClient, organizationId: string): Promise<FounderEmailOutcome> {
  const ids = `org=${organizationId}`;
  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: {
      id: true,
      name: true,
      createdAt: true,
      reviewStatus: true,
      deletedAt: true,
      _count: { select: { locations: { where: { deletedAt: null } } } },
      members: { select: { category: true, user: { select: { email: true } } }, take: 1 },
    },
  });
  if (!org || org.deletedAt || org.reviewStatus !== "PENDING") {
    console.info(`[founder-review] new-clinic ${ids} outcome=SKIPPED`);
    return "SKIPPED";
  }
  const refused = await prisma.organization.findMany({
    where: { reviewStatus: { in: ["REJECTED", "SUSPENDED"] }, id: { not: org.id } },
    select: { name: true },
    orderBy: { reviewedAt: "desc" },
    take: PAST_REFUSALS_CHECKED,
  });
  const owner = org.members[0];
  return sendToFounder("new-clinic", ids, (to) =>
    buildNewClinicEmail(to, {
      organizationId: org.id,
      name: org.name,
      category: owner?.category ?? "",
      locationCount: org._count.locations,
      createdAt: org.createdAt,
      ownerEmail: owner?.user.email ?? "",
      similarNameRejected: refused.some((other) => similarName(other.name, org.name)),
    }),
  );
}

/** Emails the founder that a location of an approved clinic was added or renamed. */
export async function notifyFounderOfLocationChange(
  prisma: PrismaClient,
  change: { locationId: string; change: LocationChangeFacts["change"]; previousName: string | null },
): Promise<FounderEmailOutcome> {
  const location = await prisma.serviceLocation.findUnique({
    where: { id: change.locationId },
    select: {
      id: true,
      name: true,
      organizationId: true,
      organization: { select: { name: true, deletedAt: true, reviewStatus: true } },
    },
  });
  const ids = `location=${change.locationId}${location ? ` org=${location.organizationId}` : ""}`;
  // A clinic under review is looked at as a whole when the founder reviews it.
  if (!location || location.organization.deletedAt || location.organization.reviewStatus !== "APPROVED") {
    console.info(`[founder-review] location-${change.change.toLowerCase()} ${ids} outcome=SKIPPED`);
    return "SKIPPED";
  }
  return sendToFounder(`location-${change.change.toLowerCase()}`, ids, (to) =>
    buildLocationChangeEmail(to, {
      organizationId: location.organizationId,
      organizationName: location.organization.name,
      locationId: location.id,
      change: change.change,
      name: location.name,
      previousName: change.previousName,
    }),
  );
}

/** Not awaited: runs once the response has gone out, and a failure can't fail the request. */
function afterResponse(task: () => Promise<unknown>): void {
  after(async () => {
    try {
      await task();
    } catch (err) {
      Sentry.captureException(err);
    }
  });
}

export function notifyFounderOfNewClinicAfterResponse(prisma: PrismaClient, organizationId: string): void {
  afterResponse(() => notifyFounderOfNewClinic(prisma, organizationId));
}

export function notifyFounderOfLocationChangeAfterResponse(
  prisma: PrismaClient,
  change: Parameters<typeof notifyFounderOfLocationChange>[1],
): void {
  afterResponse(() => notifyFounderOfLocationChange(prisma, change));
}
