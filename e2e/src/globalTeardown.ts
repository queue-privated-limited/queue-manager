import { Api } from "./api";
import { config } from "./env";
import { deleteLeftoverLocations } from "./globalSetup";

/** QM-142: deletes this run's `E2E ` locations (and any other leftover), so dev visitors don't see them. */
export default async function globalTeardown(): Promise<void> {
  const cfg = config();
  const owner = await Api.signIn(cfg.apiUrl, cfg.ownerEmail, cfg.demoPassword);
  try {
    await deleteLeftoverLocations(owner.api);
  } finally {
    await owner.api.signOut(owner.refreshToken);
  }
}
