import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import type { PrismaClient } from "../../../generated/prisma/client";
import type { LocationFieldChange } from "../locations/monitoredChanges";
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
 * no phone numbers. Logs carry ids and outcome codes only.
 *
 * Caps, so a flood can't flood the founder's inbox. Each kind of email has its own budget, so
 * sign-ups can't use up the alerts about approved clinics' locations, and one clinic can't use up
 * the location budget for the others. Like every limit in the API they are kept in memory per
 * instance (accepted risk, QM-72 moves them). The email is never the only signal: every new clinic
 * is in `review-clinics list`, and every location change in it too (from the audit log), so an
 * email the caps drop loses nothing.
 */
export const FOUNDER_REVIEW_SUBJECT = "Queue Manager: a new clinic is waiting for review";
export const FOUNDER_LOCATION_SUBJECT = "Queue Manager: an approved clinic added or changed a location";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

type Cap = { key: string; limit: number; windowMs: number };

/** New clinics waiting for review: 10 an hour and 30 a day. */
export const NEW_CLINIC_CAPS: Cap[] = [
  { key: "founder-email:new-clinic:hour", limit: 10, windowMs: HOUR_MS },
  { key: "founder-email:new-clinic:day", limit: 30, windowMs: DAY_MS },
];
/** Location changes in approved clinics, all clinics together: 10 an hour and 30 a day. */
export const LOCATION_CHANGE_CAPS: Cap[] = [
  { key: "founder-email:location:hour", limit: 10, windowMs: HOUR_MS },
  { key: "founder-email:location:day", limit: 30, windowMs: DAY_MS },
];
/** Location changes of one clinic: 3 an hour and 10 a day, inside the budget above. */
export const locationChangeCapsFor = (organizationId: string): Cap[] => [
  { key: `founder-email:location:${organizationId}:hour`, limit: 3, windowMs: HOUR_MS },
  { key: `founder-email:location:${organizationId}:day`, limit: 10, windowMs: DAY_MS },
];

export type FounderEmailOutcome = "SENT" | "SKIPPED" | "NOT_CONFIGURED" | "RATE_LIMITED" | string;

/** Takes one slot of every cap, or none. */
function reserve(caps: Cap[]): boolean {
  const taken: Cap[] = [];
  for (const cap of caps) {
    if (!checkRateLimit(cap.key, cap.limit, cap.windowMs).allowed) {
      release(taken);
      return false;
    }
    taken.push(cap);
  }
  return true;
}

function release(caps: Cap[]): void {
  for (const cap of caps) refundRateLimit(cap.key);
}

/** Sends one founder email within `caps`; `ids` is what the log line names (ids only). */
async function sendToFounder(
  kind: string,
  ids: string,
  caps: Cap[],
  build: (to: string) => EmailMessage,
): Promise<FounderEmailOutcome> {
  const to = process.env.FOUNDER_REVIEW_EMAIL?.trim();
  const log = (outcome: string) => {
    const line = `[founder-review] ${kind} ${ids} outcome=${outcome}`;
    if (outcome === "SENT") console.info(line);
    else console.warn(line);
    return outcome;
  };
  if (!to) return log("NOT_CONFIGURED");
  if (!reserve(caps)) return log("RATE_LIMITED");
  // `sendEmail` never throws, and its error is a code, never the message body.
  const result = await sendEmail(build(to));
  if (!result.ok) {
    release(caps);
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

/**
 * Code review of QM-81: what an owner typed (clinic, category, location fields) is only trimmed at
 * the edges by the request schemas. Here line breaks and invisible characters become a space, so a
 * value can't add a line of its own to the email, and URL-like text is defanged
 * (`https[://]evil[.]example`, `10[.]0[.]0[.]1`) so mail clients don't turn it into a link. A dot
 * between letters or digits is defanged, and so are the full-width and ideographic dots that some
 * clients read as one (U+FF0E, U+3002, U+FF61).
 */
export function ownerTyped(value: string | null): string | null {
  if (value === null) return null;
  return value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .trim()
    .replace(/:\/\//g, "[://]")
    .replace(/(?<=[\p{L}\p{N}])[.\u{FF0E}\u{3002}\u{FF61}](?=[\p{L}\p{N}])/gu, "[.]");
}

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
  "Review it with the review-clinics script in the API (npm run review-clinics): list, then approve, reject or suspend.";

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
      ["Name", ownerTyped(facts.name)!],
      ["Category", ownerTyped(facts.category)!],
      ["Locations", String(facts.locationCount)],
      ["Created", facts.createdAt.toISOString()],
      ["Owner's email", facts.ownerEmail],
      ["A similar name was rejected or suspended before", facts.similarNameRejected ? "yes" : "no"],
    ],
    SCRIPT_HINT,
  );
  return { to, subject: FOUNDER_REVIEW_SUBJECT, text, html };
}

export type LocationChange = {
  locationId: string;
  change: "CREATED" | "UPDATED";
  /** For a new location, each monitored field with `from: null`. */
  changes: LocationFieldChange[];
};

export type LocationChangeFacts = LocationChange & { organizationId: string; organizationName: string };

const shown = (value: string | null) => (value === null ? "(none)" : value);

export function buildLocationChangeEmail(to: string, facts: LocationChangeFacts): EmailMessage {
  const lines: Line[] = [
    ["Clinic id", facts.organizationId],
    ["Clinic", ownerTyped(facts.organizationName)!],
    ["Location id", facts.locationId],
    ["Change", facts.change === "CREATED" ? "new location" : "changed location"],
    ...facts.changes.map(({ field, from, to: value }): Line =>
      facts.change === "CREATED"
        ? [field, shown(ownerTyped(value))]
        : [field, `${shown(ownerTyped(from))} -> ${shown(ownerTyped(value))}`],
    ),
  ];
  const { text, html } = render(
    "An approved clinic added a location or changed what visitors see of one. Visitors can already see it; suspend the clinic if it isn't right.",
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
  return sendToFounder("new-clinic", ids, NEW_CLINIC_CAPS, (to) =>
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

/**
 * Emails the founder that an approved clinic added a location or changed a monitored field of one
 * (lib/locations/monitoredChanges.ts). The changes come from the request that made them; the audit
 * rows it wrote hold the same values.
 */
export async function notifyFounderOfLocationChange(prisma: PrismaClient, change: LocationChange): Promise<FounderEmailOutcome> {
  const location = await prisma.serviceLocation.findUnique({
    where: { id: change.locationId },
    select: {
      id: true,
      organizationId: true,
      organization: { select: { name: true, deletedAt: true, reviewStatus: true } },
    },
  });
  const kind = `location-${change.change.toLowerCase()}`;
  const ids = `location=${change.locationId}${location ? ` org=${location.organizationId}` : ""}`;
  // A clinic under review is looked at as a whole when the founder reviews it.
  if (!location || location.organization.deletedAt || location.organization.reviewStatus !== "APPROVED") {
    console.info(`[founder-review] ${kind} ${ids} outcome=SKIPPED`);
    return "SKIPPED";
  }
  // The clinic's own cap first, so a clinic past it doesn't spend the shared budget.
  const caps = [...locationChangeCapsFor(location.organizationId), ...LOCATION_CHANGE_CAPS];
  return sendToFounder(kind, ids, caps, (to) =>
    buildLocationChangeEmail(to, {
      ...change,
      organizationId: location.organizationId,
      organizationName: location.organization.name,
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
