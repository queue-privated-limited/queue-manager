/**
 * Postgres aborted the transaction to break a lock cycle (SQLSTATE 40P01; Prisma reports it as
 * P2034, or passes the driver's code through). Safe to retry: nothing was committed.
 */
export function isDeadlockError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { code, cause, meta } = err as { code?: string; cause?: { code?: string }; meta?: { code?: string } };
  return code === "P2034" || code === "40P01" || cause?.code === "40P01" || meta?.code === "40P01";
}

/** A unique index refused the write (Prisma P2002), e.g. two requests creating the same email. */
export function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "P2002"
  );
}
