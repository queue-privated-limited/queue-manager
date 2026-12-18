import { Prisma } from "../../generated/prisma/client";

/**
 * An in-memory stand-in for the Prisma calls behind operator management (QM-67): enough of
 * users, location assignments, set-password tokens, sessions and the audit log to run invite,
 * list, remove, reset-password and the staff access checks against one shared state.
 */
type UserRow = {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: "USER" | "OPERATOR" | "SERVICE_PROVIDER";
  pendingInviteAt: Date | null;
  /** When the holder confirmed the address (QM-112). */
  emailVerifiedAt: Date | null;
  /** The organization that owns an operator account (QM-67); null for other roles and old rows. */
  operatorOrganizationId: string | null;
  deletedAt: Date | null;
};
type LocationRow = {
  id: string;
  organizationId: string;
  name: string;
  address: string | null;
  timezone: string;
  isQueueOpen: boolean;
  closedOn: Date | null;
  notifyThreshold: number;
  createdAt: Date;
  deletedAt: Date | null;
};
type LinkRow = { id: string; locationId: string; userId: string; isActive: boolean };
type TokenRow = { id: string; userId: string; tokenHash: string; expiresAt: Date; usedAt: Date | null };
/** A sign-up waiting for its confirmation link (QM-112). */
type PendingSignupRow = {
  id: string;
  email: string;
  name: string;
  chosenPasswordHash: string;
  dob: Date | null;
  phone: string | null;
  role: UserRow["role"];
  organizationName: string | null;
  category: string | null;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
};
type SessionRow = { id: string; userId: string; revokedAt: Date | null };
type AuditRow = { actorId: string | null; action: string; entityType: string; entityId: string; metadata?: unknown; createdAt?: Date };

type LinkWhere = {
  locationId?: string;
  userId?: string;
  isActive?: boolean;
  location?: { deletedAt?: null; organizationId?: { not: string } };
  /** The shape `workingOperatorsWhere` uses: not deleted, and no recorded owner or this owner. */
  user?: { deletedAt?: null; OR?: [{ operatorOrganizationId: null }, { operatorOrganizationId: string }] };
  /** Only the shape `workingAssignmentWhere` uses: no recorded owner, or owned by the location's organization. */
  OR?: [{ user: { operatorOrganizationId: null } }, { location: { organization: { operatorAccounts: { some: { id: string } } } } }];
};

type TokenWhere = {
  id?: string;
  userId?: string;
  tokenHash?: string;
  usedAt: null;
  expiresAt?: { gt: Date };
  /** Only `{ deletedAt: null }`, from `spendableLinkWhere`. */
  user?: { deletedAt: null };
};

type FindManyArgs = {
  where: LinkWhere;
  select: { user?: { select: { passwordResetTokens: { where: { expiresAt: { gt: Date } } } } }; location?: unknown };
  orderBy?: { user?: { name: "asc" } };
};

export function createOperatorsDb() {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}_${seq++}`;
  const users: UserRow[] = [];
  const locations: LocationRow[] = [];
  const links: LinkRow[] = [];
  const tokens: TokenRow[] = [];
  const sessions: SessionRow[] = [];
  const pendingSignups: PendingSignupRow[] = [];
  type LiveWhere = { email: string; usedAt: null; expiresAt: { gt: Date } };
  const isLive = (p: PendingSignupRow, where: LiveWhere) =>
    p.email === where.email && p.usedAt === null && p.expiresAt > where.expiresAt.gt;
  const audit: AuditRow[] = [];

  const userOf = (id: string) => users.find((u) => u.id === id)!;
  const locationOf = (id: string) => locations.find((l) => l.id === id)!;

  const TOKEN_FILTERS = new Set(["id", "userId", "tokenHash", "usedAt", "expiresAt", "user"]);

  /** Every set-password token filter the code uses: unused, by id, account or hash, unexpired, account not deleted. */
  function matchToken(token: TokenRow, where: TokenWhere): boolean {
    // A filter this stand-in doesn't know must fail the test, not match every row.
    const unknown = Object.keys(where).filter((key) => !TOKEN_FILTERS.has(key));
    if (unknown.length > 0) throw new Error(`operatorsDb: unsupported token filter ${unknown.join(", ")}`);
    if (where.usedAt !== null) throw new Error("operatorsDb: token filters always ask for unused links");
    if (token.usedAt !== null) return false;
    if (where.id !== undefined && token.id !== where.id) return false;
    if (where.userId !== undefined && token.userId !== where.userId) return false;
    if (where.tokenHash !== undefined && token.tokenHash !== where.tokenHash) return false;
    if (where.expiresAt !== undefined && !(token.expiresAt > where.expiresAt.gt)) return false;
    if (where.user !== undefined) {
      if (Object.keys(where.user).join() !== "deletedAt" || where.user.deletedAt !== null) {
        throw new Error("operatorsDb: the only account filter on tokens is { deletedAt: null }");
      }
      const account = users.find((u) => u.id === token.userId);
      if (!account || account.deletedAt !== null) return false;
    }
    return true;
  }

  const LINK_FILTERS = new Set(["locationId", "userId", "isActive", "location", "user", "OR"]);

  function matchLink(link: LinkRow, where: LinkWhere): boolean {
    // A filter this stand-in doesn't know must fail the test, not match every row.
    const unknown = Object.keys(where).filter((key) => !LINK_FILTERS.has(key));
    if (unknown.length > 0) throw new Error(`operatorsDb: unsupported assignment filter ${unknown.join(", ")}`);
    if (where.locationId !== undefined && link.locationId !== where.locationId) return false;
    if (where.userId !== undefined && link.userId !== where.userId) return false;
    if (where.isActive !== undefined && link.isActive !== where.isActive) return false;
    if (where.location) {
      const location = locationOf(link.locationId);
      if (where.location.deletedAt === null && location.deletedAt !== null) return false;
      if (where.location.organizationId && location.organizationId === where.location.organizationId.not) return false;
    }
    if (where.user?.deletedAt === null && userOf(link.userId).deletedAt !== null) return false;
    if (where.user?.OR) {
      const owner = userOf(link.userId).operatorOrganizationId;
      if (owner !== null && owner !== where.user.OR[1].operatorOrganizationId) return false;
    }
    if (where.OR) {
      const owner = userOf(link.userId).operatorOrganizationId;
      if (owner !== null && owner !== locationOf(link.locationId).organizationId) return false;
    }
    return true;
  }

  const db = {
    // QM-81: these clinics are approved (the invite route reads the review status); account
    // deletion clears an owner's review note, which these fixtures don't have.
    organization: {
      findUnique: async () => ({ reviewStatus: "APPROVED" }),
      updateMany: async () => ({ count: 0 }),
    },
    serviceLocation: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        locations.find((l) => l.id === where.id && l.deletedAt === null) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<LocationRow> }) =>
        Object.assign(locationOf(where.id), data),
    },
    user: {
      // A copy, as a row read from a real database is: later writes don't change it.
      findUnique: async ({ where }: { where: { email?: string; id?: string } }) => {
        const found = users.find((u) => u.email === where.email || u.id === where.id);
        return found ? { ...found } : null;
      },
      create: async ({
        data,
      }: {
        data: Omit<UserRow, "id" | "deletedAt" | "pendingInviteAt" | "emailVerifiedAt" | "operatorOrganizationId"> & Partial<UserRow>;
      }) => {
        if (users.some((u) => u.email === data.email)) throw Object.assign(new Error("unique"), { code: "P2002" });
        const user: UserRow = {
          id: nextId("usr"),
          pendingInviteAt: null,
          emailVerifiedAt: null,
          operatorOrganizationId: null,
          deletedAt: null,
          ...data,
        };
        users.push(user);
        return { ...user };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<UserRow> }) => ({
        ...Object.assign(userOf(where.id), data),
      }),
      /** Only "confirm this account's address unless it already is" (QM-112). */
      updateMany: async ({ where, data }: { where: { id: string; emailVerifiedAt: null }; data: Partial<UserRow> }) => {
        const hit = users.filter((u) => u.id === where.id && u.emailVerifiedAt === null);
        hit.forEach((u) => Object.assign(u, data));
        return { count: hit.length };
      },
      /** Only the shape the lapsed-invite sweep uses (QM-104). */
      findMany: async ({
        where,
        take,
      }: {
        where: {
          role: UserRow["role"];
          deletedAt: null;
          pendingInviteAt: { lte: Date };
          passwordResetTokens: { none: { usedAt: null; expiresAt: { gt: Date } } };
        };
        take: number;
      }) =>
        users
          .filter(
            (u) =>
              u.role === where.role &&
              u.deletedAt === null &&
              u.pendingInviteAt !== null &&
              u.pendingInviteAt <= where.pendingInviteAt.lte &&
              !tokens.some((t) => t.userId === u.id && t.usedAt === null && t.expiresAt > where.passwordResetTokens.none.expiresAt.gt),
          )
          .sort((a, b) => a.pendingInviteAt!.getTime() - b.pendingInviteAt!.getTime())
          .slice(0, take)
          .map((u) => ({ id: u.id })),
      delete: async ({ where }: { where: { id: string } }) => {
        const user = userOf(where.id);
        users.splice(users.indexOf(user), 1);
        // onDelete: Cascade
        for (const rows of [links, tokens, sessions] as Array<Array<{ userId: string }>>) {
          for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i]!.userId === user.id) rows.splice(i, 1);
        }
        // onDelete: SetNull
        for (const row of audit) if (row.actorId === user.id) row.actorId = null;
        return user;
      },
    },
    // An operator has no queue history of their own; account deletion still looks for it.
    queueEntry: {
      findMany: async () => [] as Array<{ id: string; locationId: string; queueDate: Date }>,
      updateMany: async () => ({ count: 0 }),
    },
    notificationLog: { updateMany: async () => ({ count: 0 }) },
    phoneVerification: { updateMany: async () => ({ count: 0 }) },
    locationOperator: {
      findFirst: async ({ where, include }: { where: LinkWhere; include?: { location?: boolean } }) => {
        const link = links.find((l) => matchLink(l, where));
        if (!link) return null;
        return include?.location ? { ...link, location: locationOf(link.locationId) } : link;
      },
      findMany: async ({ where, select, orderBy }: FindManyArgs) =>
        links
          .filter((l) => matchLink(l, where))
          .sort((a, b) => (orderBy?.user ? userOf(a.userId).name.localeCompare(userOf(b.userId).name) : 0))
          .map((l) => {
            const user = userOf(l.userId);
            const liveAfter = select.user?.select.passwordResetTokens.where.expiresAt.gt;
            return {
              ...(liveAfter
                ? {
                    user: {
                      ...user,
                      passwordResetTokens: tokens
                        .filter((t) => t.userId === user.id && t.usedAt === null && t.expiresAt > liveAfter)
                        .map((t) => ({ id: t.id })),
                    },
                  }
                : {}),
              ...(select.location ? { location: locationOf(l.locationId) } : {}),
            };
          }),
      upsert: async ({
        where,
        update,
        create,
      }: {
        where: { locationId_userId: { locationId: string; userId: string } };
        update: Partial<LinkRow>;
        create: Omit<LinkRow, "id">;
      }) => {
        const found = links.find((l) => matchLink(l, where.locationId_userId));
        if (found) return Object.assign(found, update);
        const link = { id: nextId("lo"), ...create };
        links.push(link);
        return link;
      },
      updateMany: async ({ where, data }: { where: LinkWhere; data: Partial<LinkRow> }) => {
        const hit = links.filter((l) => matchLink(l, where));
        hit.forEach((l) => Object.assign(l, data));
        return { count: hit.length };
      },
      count: async ({ where }: { where: LinkWhere }) => links.filter((l) => matchLink(l, where)).length,
    },
    passwordResetToken: {
      /** Only "links that still work for this account" (QM-104 lapsed invites). */
      count: async ({ where }: { where: { userId: string; usedAt: null; expiresAt: { gt: Date } } }) =>
        tokens.filter((t) => t.userId === where.userId && t.usedAt === null && t.expiresAt > where.expiresAt.gt).length,
      create: async ({ data }: { data: Omit<TokenRow, "id" | "usedAt"> }) => {
        const token = { id: nextId("prt"), usedAt: null, ...data };
        tokens.push(token);
        return token;
      },
      /** Only `spendableLinkWhere` (QM-219). */
      findFirst: async ({ where }: { where: TokenWhere }) => {
        const token = tokens.find((t) => matchToken(t, where));
        return token ? { id: token.id, userId: token.userId } : null;
      },
      updateMany: async ({ where, data }: { where: TokenWhere; data: Partial<TokenRow> }) => {
        const hit = tokens.filter((t) => matchToken(t, where));
        hit.forEach((t) => Object.assign(t, data));
        return { count: hit.length };
      },
    },
    refreshToken: {
      // A sign-up's session (QM-104 tests register over an invite).
      create: async ({ data }: { data: { userId: string } }) => {
        const session = { id: nextId("rt"), userId: data.userId, revokedAt: null };
        sessions.push(session);
        return session;
      },
      updateMany: async ({ where, data }: { where: { userId: string; revokedAt: null }; data: Partial<SessionRow> }) => {
        const hit = sessions.filter((s) => s.userId === where.userId && s.revokedAt === null);
        hit.forEach((s) => Object.assign(s, data));
        return { count: hit.length };
      },
    },
    pendingSignup: {
      create: async ({ data }: { data: Omit<PendingSignupRow, "id" | "usedAt" | "createdAt"> }) => {
        const row: PendingSignupRow = { id: nextId("ps"), usedAt: null, createdAt: new Date(), ...data };
        pendingSignups.push(row);
        return { ...row };
      },
      findUnique: async ({ where }: { where: { tokenHash?: string; id?: string } }) => {
        const row = pendingSignups.find((p) => p.tokenHash === where.tokenHash || p.id === where.id);
        return row ? { ...row } : null;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<PendingSignupRow> }) => ({
        ...Object.assign(pendingSignups.find((p) => p.id === where.id)!, data),
      }),
      /** Only "this address's unconfirmed sign-ups whose link still works, oldest first". */
      findMany: async ({ where, take }: { where: LiveWhere; take: number }) =>
        pendingSignups
          .filter((p) => isLive(p, where))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, take)
          .map((p) => ({ ...p })),
      count: async ({ where }: { where: LiveWhere }) => pendingSignups.filter((p) => isLive(p, where)).length,
      updateMany: async ({ where, data }: { where: { id: string; usedAt: null; expiresAt?: { gt: Date } }; data: Partial<PendingSignupRow> }) => {
        const hit = pendingSignups.filter(
          (p) => p.id === where.id && p.usedAt === null && (!where.expiresAt || p.expiresAt > where.expiresAt.gt),
        );
        hit.forEach((p) => Object.assign(p, data));
        return { count: hit.length };
      },
      /** By address, or "link expired before". */
      deleteMany: async ({ where }: { where: { email: string } | { expiresAt: { lt: Date } } }) => {
        const before = pendingSignups.length;
        const hit = (p: PendingSignupRow) => ("email" in where ? p.email === where.email : p.expiresAt < where.expiresAt.lt);
        for (let i = pendingSignups.length - 1; i >= 0; i -= 1) {
          if (hit(pendingSignups[i]!)) pendingSignups.splice(i, 1);
        }
        return { count: before - pendingSignups.length };
      },
    },
    auditLog: {
      create: async ({ data }: { data: AuditRow }) => {
        audit.push(data);
        return data;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          action: string;
          entityType?: string;
          entityId: { endsWith: string } | { not: string } | string;
          createdAt?: { lt: Date };
        };
        data: { metadata?: unknown; entityId?: string };
      }) => {
        const filter = where.entityId;
        // endsWith is a LIKE pattern whose wildcards the caller escaped (escapeLike); "\x" matches "x".
        const likeLiteral = (pattern: string) => pattern.replace(/\\(.)/g, "$1");
        const entityMatches = (entityId: string) =>
          typeof filter === "string"
            ? entityId === filter
            : "not" in filter
              ? entityId !== filter.not
              : entityId.endsWith(likeLiteral(filter.endsWith));
        const hit = audit.filter(
          (row) =>
            row.action === where.action &&
            (where.entityType === undefined || row.entityType === where.entityType) &&
            entityMatches(row.entityId) &&
            // Rows here carry no creation time unless a test gives one: they count as new.
            (where.createdAt === undefined || (row.createdAt !== undefined && row.createdAt < where.createdAt.lt)),
        );
        // A column set to Prisma.DbNull reads back as null.
        const values = "metadata" in data ? { ...data, metadata: data.metadata === Prisma.DbNull ? null : data.metadata } : data;
        hit.forEach((row) => Object.assign(row, values));
        return { count: hit.length };
      },
    },
    // The row locks (SELECT ... FOR UPDATE) have nothing to wait for in one process.
    $queryRaw: async () => [],
    /**
     * Runs the work on the shared state and puts every table back if it throws, as a rollback
     * would. There is no isolation between concurrent transactions; that is checked against a
     * real database, not here.
     */
    $transaction: async <T>(work: (tx: unknown) => Promise<T>): Promise<T> => {
      const tables = [users, locations, links, tokens, sessions, pendingSignups, audit] as unknown[][];
      const before = tables.map((rows) => rows.map((row) => ({ ...(row as object) })));
      try {
        return await work(db);
      } catch (err) {
        tables.forEach((rows, i) => rows.splice(0, rows.length, ...before[i]!));
        throw err;
      }
    },
  };

  return {
    db,
    users,
    locations,
    links,
    tokens,
    sessions,
    pendingSignups,
    audit,
    addLocation(id: string, organizationId: string): LocationRow {
      const location: LocationRow = {
        id,
        organizationId,
        name: id,
        address: null,
        timezone: "Asia/Kolkata",
        isQueueOpen: true,
        closedOn: null,
        notifyThreshold: 2,
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        deletedAt: null,
      };
      locations.push(location);
      return location;
    },
    addUser(email: string, role: UserRow["role"], operatorOrganizationId: string | null = null): UserRow {
      const user: UserRow = {
        id: nextId("usr"),
        name: email,
        email,
        passwordHash: "x:y",
        role,
        pendingInviteAt: null,
        emailVerifiedAt: new Date("2026-12-01T00:00:00.000Z"),
        operatorOrganizationId,
        deletedAt: null,
      };
      users.push(user);
      return user;
    },
    addLink(locationId: string, userId: string, isActive = true): LinkRow {
      const link = { id: nextId("lo"), locationId, userId, isActive };
      links.push(link);
      return link;
    },
    addSession(userId: string): SessionRow {
      const session = { id: nextId("rt"), userId, revokedAt: null };
      sessions.push(session);
      return session;
    },
  };
}
