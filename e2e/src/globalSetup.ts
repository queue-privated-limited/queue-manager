import { Api, ownLocations, type Location } from "./api";
import { E2E_PREFIX, config } from "./env";

/**
 * QM-142: before the specs, as the demo owner (seeded each deploy), delete leftover `E2E ` locations
 * from earlier runs, then create this run's own locations: a fresh queue each, so no spec depends on
 * a demo queue, the seed's walk-ins or what a tester left. Their ids reach the workers through the
 * environment. As the demo visitor, cancel only tickets at `E2E ` locations (this suite's leftovers);
 * a tester's tickets elsewhere are left alone.
 */
export const RUN_LOCATIONS = { visit: "E2E_VISIT_LOCATION_ID", desk: "E2E_DESK_LOCATION_ID" } as const;

export const runLocationName = (runId: string, kind: keyof typeof RUN_LOCATIONS) => `${E2E_PREFIX}${runId} ${kind}`;

export async function deleteLeftoverLocations(api: Api, keep: (location: Location) => boolean = () => false): Promise<number> {
  const leftovers = (await ownLocations(api)).filter((location) => location.name.startsWith(E2E_PREFIX) && !keep(location));
  for (const location of leftovers) await api.ok("DELETE", `/locations/${location.id}`);
  return leftovers.length;
}

export default async function globalSetup(): Promise<void> {
  const cfg = config();
  // The free dev API may be asleep: wake it before the first sign-in (up to about a minute).
  await fetch(`${cfg.apiUrl}/health`, { signal: AbortSignal.timeout(120_000) }).catch(() => undefined);

  const owner = await Api.signIn(cfg.apiUrl, cfg.ownerEmail, cfg.demoPassword);
  try {
    const removed = await deleteLeftoverLocations(owner.api);
    if (removed > 0) console.log(`e2e setup: deleted ${removed} leftover E2E location(s) from earlier runs`);
    for (const [kind, variable] of Object.entries(RUN_LOCATIONS) as [keyof typeof RUN_LOCATIONS, string][]) {
      const { location } = await owner.api.ok<{ location: Location }>("POST", "/locations", {
        name: runLocationName(cfg.runId, kind),
        address: "Test location created by the automated e2e suite (QM-142)",
        isQueueOpen: true,
        notifyThreshold: 2,
      });
      process.env[variable] = location.id;
    }
  } finally {
    await owner.api.signOut(owner.refreshToken);
  }

  const visitor = await Api.signIn(cfg.apiUrl, cfg.visitorEmail, cfg.demoPassword);
  try {
    const { entries } = await visitor.api.ok<{ entries: { id: string; status: string; locationName: string }[] }>("GET", "/queue/my");
    for (const entry of entries) {
      if (entry.locationName.startsWith(E2E_PREFIX) && ["WAITING", "CALLED", "IN_PROGRESS"].includes(entry.status)) {
        await visitor.api.call("POST", `/queue/${entry.id}/cancel`);
      }
    }
  } finally {
    await visitor.api.signOut(visitor.refreshToken);
  }
}
