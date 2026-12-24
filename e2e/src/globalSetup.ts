import { Api, ownLocations, type Location } from "./api";
import { E2E_PREFIX, config, type ApiConfig } from "./env";

/**
 * QM-142: before the specs, as the demo owner (seeded each deploy), delete leftover `E2E ` locations
 * from earlier runs, then create this run's own locations: a fresh queue each, so no spec depends on
 * a demo queue, the seed's walk-ins or what a tester left. Their ids reach the workers through the
 * environment. Then cancel every active ticket of the suite's own visitor (QM-200: an account no
 * tester uses), so the visitor journey starts with none.
 *
 * QM-155: a leftover younger than LEFTOVER_MIN_AGE_MS may belong to a run going on at the same time
 * (CI and a local run), so setup leaves it, and the visitor's tickets there, alone. Setup also
 * assigns the demo front desk (an OPERATOR of the same clinic) to this run's desk location, so the
 * staff journey runs as an operator too. That account already has a password, so the invite only
 * assigns it: no email is sent and its sessions are kept.
 */
export const RUN_LOCATIONS = { visit: "E2E_VISIT_LOCATION_ID", desk: "E2E_DESK_LOCATION_ID" } as const;

export const runLocationName = (runId: string, kind: keyof typeof RUN_LOCATIONS) => `${E2E_PREFIX}${runId} ${kind}`;

/**
 * Longer than one run can last (the `e2e` job's 30-minute timeout, plus a slow dev API), so a
 * younger `E2E ` location may still be in use by another run.
 */
export const LEFTOVER_MIN_AGE_MS = 45 * 60_000;

/** True unless the location is known to be at least LEFTOVER_MIN_AGE_MS old: no or a bad date keeps it. */
export function isRecent(location: Location, now = Date.now()): boolean {
  const age = now - Date.parse(location.createdAt ?? "");
  return !(age >= LEFTOVER_MIN_AGE_MS);
}

const ACTIVE = ["WAITING", "CALLED", "IN_PROGRESS"];

/**
 * The suite visitor's active tickets, except at the names in `inUse` (another run's `E2E `
 * locations). The visitor is the suite's own (QM-200), so a ticket anywhere else is a leftover: left
 * in place, the visitor journey would end on "Other open queues" instead of "Join a queue".
 */
export function ticketsToCancel<T extends { status: string; locationName: string }>(entries: T[], inUse: ReadonlySet<string>): T[] {
  return entries.filter((entry) => !inUse.has(entry.locationName) && ACTIVE.includes(entry.status));
}

export async function deleteLeftoverLocations(api: Api, keep: (location: Location) => boolean = () => false): Promise<number> {
  const leftovers = (await ownLocations(api)).filter((location) => location.name.startsWith(E2E_PREFIX) && !keep(location));
  for (const location of leftovers) await api.ok("DELETE", `/locations/${location.id}`);
  return leftovers.length;
}

/**
 * Deletes the `E2E ` leftovers at least LEFTOVER_MIN_AGE_MS old and returns the names of the recent
 * ones it kept, as another run may be using them.
 */
export async function deleteOldLeftovers(api: Api, now = Date.now()): Promise<{ removed: number; inUse: Set<string> }> {
  const inUse = new Set<string>();
  const removed = await deleteLeftoverLocations(api, (location) => {
    if (!isRecent(location, now)) return false;
    inUse.add(location.name);
    return true;
  });
  return { removed, inUse };
}

export default async function globalSetup(): Promise<void> {
  const ids = await setUpRun(config());
  for (const [kind, variable] of Object.entries(RUN_LOCATIONS) as [RunLocationKind, string][]) process.env[variable] = ids[kind];
}

export type RunLocationKind = keyof typeof RUN_LOCATIONS;

/**
 * The setup above for a run that signs in through the API: the web suite's global setup, and
 * QM-145's Android runner (src/android/runAndroid.ts). Returns this run's location ids by kind.
 */
export async function setUpRun(cfg: ApiConfig): Promise<Record<RunLocationKind, string>> {
  // The free dev API may be asleep: wake it before the first sign-in (up to about a minute).
  await fetch(`${cfg.apiUrl}/health`, { signal: AbortSignal.timeout(120_000) }).catch(() => undefined);

  const owner = await Api.signIn(cfg.apiUrl, cfg.ownerEmail, cfg.demoPassword);
  const ids: Partial<Record<RunLocationKind, string>> = {};
  let inUse: Set<string>;
  try {
    const leftovers = await deleteOldLeftovers(owner.api);
    inUse = leftovers.inUse;
    if (leftovers.removed > 0) console.log(`e2e setup: deleted ${leftovers.removed} leftover E2E location(s) from earlier runs`);
    if (inUse.size > 0) console.log(`e2e setup: kept ${inUse.size} recent E2E location(s): another run may be using them`);
    for (const kind of Object.keys(RUN_LOCATIONS) as RunLocationKind[]) {
      const { location } = await owner.api.ok<{ location: Location }>("POST", "/locations", {
        name: runLocationName(cfg.runId, kind),
        address: "Test location created by the automated e2e suite (QM-142)",
        isQueueOpen: true,
        notifyThreshold: 2,
      });
      ids[kind] = location.id;
    }
    // QM-155: the demo desk joins this run's desk location. "ASSIGNED" means no email was sent.
    const { outcome } = await owner.api.ok<{ outcome: string }>("POST", "/auth/invite-operator", {
      locationId: ids.desk,
      name: `${E2E_PREFIX}front desk`,
      email: cfg.deskEmail,
    });
    if (outcome !== "ASSIGNED") throw new Error(`Assigning the demo desk answered ${outcome}, not ASSIGNED.`);
  } finally {
    await owner.api.signOut(owner.refreshToken);
  }

  const visitor = await Api.signIn(cfg.apiUrl, cfg.visitorEmail, cfg.demoPassword);
  try {
    const { entries } = await visitor.api.ok<{ entries: { id: string; status: string; locationName: string }[] }>("GET", "/queue/my");
    for (const entry of ticketsToCancel(entries, inUse)) {
      await visitor.api.call("POST", `/queue/${entry.id}/cancel`);
    }
  } finally {
    await visitor.api.signOut(visitor.refreshToken);
  }
  return ids as Record<RunLocationKind, string>;
}
