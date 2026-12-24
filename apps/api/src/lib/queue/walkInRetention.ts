import type { PrismaClient } from "../../../generated/prisma/client";

export const ERASED_WALK_IN_NAME = "Name removed";

export async function eraseOldWalkInDetails(
  _db: Pick<PrismaClient, "$queryRaw">,
  _now: Date = new Date(),
  _limits: { batchSize?: number; maxBatches?: number } = {},
): Promise<number> {
  return 0;
}
