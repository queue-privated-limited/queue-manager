import { Api } from "./api";
import { config, type ApiConfig } from "./env";
import { deleteLeftoverLocations, runLocationName } from "./globalSetup";

/**
 * QM-142: deletes this run's `E2E ` locations, so dev visitors don't see them. Only this run's: a
 * run going on at the same time (CI and a local run) keeps its own. The next run's setup deletes
 * any older leftover.
 */
export default async function globalTeardown(): Promise<void> {
  await tearDownRun(config());
}

/** The teardown above for a run that signs in through the API (QM-145's Android runner too). */
export async function tearDownRun(cfg: ApiConfig): Promise<void> {
  const owner = await Api.signIn(cfg.apiUrl, cfg.ownerEmail, cfg.demoPassword);
  try {
    const prefix = runLocationName(cfg.runId, "visit").slice(0, -"visit".length);
    await deleteLeftoverLocations(owner.api, (location) => !location.name.startsWith(prefix));
  } finally {
    await owner.api.signOut(owner.refreshToken);
  }
}
