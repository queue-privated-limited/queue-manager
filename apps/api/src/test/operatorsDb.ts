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
type SessionRow = { id: string; userId: string; revokedAt: Date | null };
type AuditRow = { actorId: string | null; action: string; entityType: string; entityId: string; metadata?: unknown };

type LinkWhere = {
  locationId?: string;
  userId?: string;
  isActive?: boolean;
  location?: { deletedAt?: null; organizationId?: { not: string } };
  user?: { deletedAt?: null };
  /** Only the shape `workingAssignmentWhere` uses: no recorded owner, or owned by the location's organization. */
  OR?: [{ user: { operatorOrganizationId: null } }, { location: { organization: { operatorAccounts: { some: { id: string } } } } }];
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
  const audit: AuditRow[] = [];

  const userOf = (id: string) => users.find((u) => u.id === id)!;
  const locationOf = (id: string) => locations.find((l) => l.id === id)!;

  function matchLink(link: LinkRow, where: LinkWhere): boolean {
    if (where.locationId !== undefined && link.locationId !== where.locationId) return false;
    if (where.userId !== undefined && link.userId !== where.userId) return false;
    if (where.isActive !== undefined && link.isActive !== where.isActive) return false;
    if (where.location) {
      const location = locationOf(link.locationId);
      if (where.location.deletedAt === null && location.deletedAt !== null) return false;
      if (where.location.organizationId && location.organizationId === where.location.organizationId.not) return false;
    }
    if (where.user?.deletedAt === null && userOf(link.userId).deletedAt !== null) return false;
    if (where.OR) {
      const owner = userOf(link.userId).operatorOrganizationId;
      if (owner !== null && owner !== locationOf(link.locationId).organizationId) return false;
    }
    return true;
  }

  const db = {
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
      create: async ({ data }: { data: Omit<UserRow, "id" | "deletedAt" | "pendingInviteAt" | "operatorOrganizationId"> & Partial<UserRow> }) => {
        if (users.some((u) => u.email === data.email)) throw Object.assign(new Error("unique"), { code: "P2002" });
        const user: UserRow = { id: nextId("usr"), pendingInviteAt: null, operatorOrganizationId: null, deletedAt: null, ...data };
        users.push(user);
        return { ...user };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<UserRow> }) => ({
        ...Object.assign(userOf(where.id), data),
      }),
      deleteMany: async ({ where }: { where: { id: string; role: UserRow["role"]; pendingInviteAt: { not: null } } }) => {
        const hit = users.filter((u) => u.id === where.id && u.role === where.role && u.pendingInviteAt !== null);
        for (const user of hit) {
          users.splice(users.indexOf(user), 1);
          // onDelete: Cascade
          for (const rows of [links, tokens, sessions] as Array<Array<{ userId: string }>>) {
            for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i]!.userId === user.id) rows.splice(i, 1);
          }
        }
        return { count: hit.length };
      },
    },
    locationOperator: {
      findFirst: async ({ where }: { where: LinkWhere }) => links.find((l) => matchLink(l, where)) ?? null,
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
      create: async ({ data }: { data: Omit<TokenRow, "id" | "usedAt"> }) => {
        const token = { id: nextId("prt"), usedAt: null, ...data };
        tokens.push(token);
        return token;
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) => {
        const token = tokens.find((t) => t.tokenHash === where.tokenHash);
        return token ? { ...token, user: { ...userOf(token.userId) } } : null;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id?: string; userId?: string; usedAt: null };
        data: Partial<TokenRow>;
      }) => {
        const hit = tokens.filter(
          (t) =>
            t.usedAt === null &&
            (where.id === undefined || t.id === where.id) &&
            (where.userId === undefined || t.userId === where.userId),
        );
        hit.forEach((t) => Object.assign(t, data));
        return { count: hit.length };
      },
    },
    refreshToken: {
      updateMany: async ({ where, data }: { where: { userId: string; revokedAt: null }; data: Partial<SessionRow> }) => {
        const hit = sessions.filter((s) => s.userId === where.userId && s.revokedAt === null);
        hit.forEach((s) => Object.assign(s, data));
        return { count: hit.length };
      },
    },
    auditLog: {
      create: async ({ data }: { data: AuditRow }) => {
        audit.push(data);
        return data;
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
      const tables = [users, locations, links, tokens, sessions, audit] as unknown[][];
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
