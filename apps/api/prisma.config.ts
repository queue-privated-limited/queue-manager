import "dotenv/config";
import { defineConfig } from "prisma/config";

/**
 * QM-117: there is no default database. Prisma reads `datasource.url` only for commands that
 * connect (migrate deploy/dev/reset/status, db push/pull/seed/execute, studio), so the getter
 * below throws there when DATABASE_URL is unset, and `prisma generate` (CI, the Docker build,
 * worktree setup) still runs without it. A fallback URL here once made `migrate deploy` apply
 * migrations to whichever local database it named.
 */
function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Set it in apps/api/.env or in the shell to the database this command should use; there is no default database.",
    );
  }
  return url;
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    get url() {
      return databaseUrl();
    },
  },
});
