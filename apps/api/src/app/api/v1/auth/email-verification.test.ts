import { afterEach, beforeEach, describe, expect, vi, type MockInstance } from "vitest";
import { fenced, fenceEmail, fencePrisma, fenceRateLimits, it } from "@/test/testFence";
import { RegisterResponseSchema } from "@qm/shared";
import { knownPassword } from "@/lib/auth/accountPassword";
import * as passwordModule from "@/lib/auth/password";
import { hashToken } from "@/lib/auth/password";
import { deleteLapsedPendingSignups } from "@/lib/auth/pendingSignupSweep";
import * as resendModule from "@/lib/email/resend";
import { signAccessToken } from "@/lib/auth/jwt";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { createOperatorsDb } from "@/test/operatorsDb";
import * as inviteOperator_ from "./invite-operator/route";
import * as login_ from "./login/route";
import * as register_ from "./register/route";
import { runAfterTasks } from "@/test/after-response";
import * as resendVerification_ from "./resend-verification/route";
import * as verifyEmail_ from "./verify-email/route";

// QM-198: these tests send many requests, so each is fenced (see test/testFence.ts): a request that
// outlives its test, as one from a timed-out test does, is refused before it reaches the next test.
const invitePost = fenced(inviteOperator_.POST);
const loginPost = fenced(login_.POST);
const registerPost = fenced(register_.POST);
const resendRoute = fenced(resendVerification_.POST);
const verifyEmailPost = fenced(verifyEmail_.POST);

// QM-126: these tests are about confirmation and its limits, not scrypt's cost; see lowCostPasswordHash.ts.
vi.mock("@/lib/auth/password", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/password")>()),
  ...(await import("@/test/lowCostPasswordHash")).lowCostPasswordHashing,
}));

/**
 * QM-112: sign-up confirms the address before an account exists. Runs the routes against the
 * in-memory database the operator tests use; races and the migration are checked against
 * Postgres in `lib/auth/pendingSignup.db.test.ts`.
 */
const HOUR_MS = 60 * 60 * 1000;
const START = new Date("2026-12-09T06:00:00.000Z");
const EMAIL = "asha@example.com";
const PASSWORD = "MyOwnPassword1";

let state: ReturnType<typeof createOperatorsDb>;
let send: MockInstance<typeof resendModule.sendEmail>;

const post = (url: string, body: unknown, ip = "198.51.100.1") =>
  new Request(`http://localhost/api/v1/auth/${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
    body: JSON.stringify(body),
  });

const signUp = (email = EMAIL, password = PASSWORD, ip?: string) =>
  registerPost(post("register", { name: "Asha", email, password, role: "USER", phone: "+919876543210" }, ip));
const signIn = (email = EMAIL, password = PASSWORD) => loginPost(post("login", { email, password }));
const resend = (email = EMAIL, password = PASSWORD) => resendPost(post("resend-verification", { email, password }));
const confirm = (token: string, password = PASSWORD, ip?: string) => verifyEmailPost(post("verify-email", { token, password }, ip));
const later = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));
const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

/** Resend, then the work it does after its response (renewing and emailing the link), as Next would. */
async function resendPost(request: Request): Promise<Response> {
  const response = await resendRoute(request);
  await runAfterTasks();
  return response;
}

/** Confirmation tokens emailed so far, oldest first (the email is the only place one exists). */
function emailedTokens(): string[] {
  return send.mock.calls.flatMap(([message]) => {
    const token = /verify-email\?token=([a-f0-9]+)/.exec(message.text)?.[1];
    return token ? [token] : [];
  });
}
const latestToken = () => emailedTokens().at(-1)!;

describe("email confirmation at sign-up (QM-112)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ["Date"], now: START });
    resetRateLimiterForTests();
    fenceRateLimits();
    process.env.WEB_APP_URL = "https://app.example.com";
    state = createOperatorsDb();
    state.addLocation("loc_1", "org_1");
    fencePrisma(state.db);
    send = fenceEmail();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("happy path", () => {
    it("emails a confirmation link instead of signing in, and the account signs in only once the link is used", async () => {
      const res = await signUp();
      expect(res.status).toBe(202);
      const body = RegisterResponseSchema.parse(await res.json());
      expect(body).toMatchObject({ status: "VERIFICATION_SENT", email: EMAIL });
      expect(JSON.stringify(body)).not.toContain(latestToken());
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]![0].to).toBe(EMAIL);
      expect(state.users).toEqual([]);

      // Before the link: the right password gets its own answer, a wrong one the usual 401.
      const early = await signIn();
      expect(early.status).toBe(403);
      expect(await errorCode(early)).toBe("EMAIL_NOT_VERIFIED");
      expect((await signIn(EMAIL, "NotMyPassword1")).status).toBe(401);

      const confirmed = await confirm(latestToken());
      expect(confirmed.status).toBe(200);
      expect(await confirmed.json()).toMatchObject({ email: EMAIL });
      expect(state.users).toEqual([
        expect.objectContaining({ email: EMAIL, role: "USER", phone: "+919876543210", emailVerifiedAt: START, pendingInviteAt: null }),
      ]);

      const signedIn = await signIn();
      expect(signedIn.status).toBe(200);
      expect(await signedIn.json()).toMatchObject({ user: { email: EMAIL, role: "USER" } });
    });

    it("creates a clinic owner's organization only when the link is used", async () => {
      const organizations: unknown[] = [];
      Object.assign(state.db, {
        organization: { create: vi.fn(async ({ data }: { data: object }) => (organizations.push(data), { id: "org_new", ...data })) },
        serviceProviderProfile: { create: vi.fn(async ({ data }: { data: object }) => ({ id: "sp_new", ...data })) },
      });
      const res = await registerPost(
        post("register", { name: "Dr Rao", email: "rao@clinic.example", password: PASSWORD, role: "SERVICE_PROVIDER", organizationName: "Rao Clinic" }),
      );
      expect(res.status).toBe(202);
      expect(organizations).toEqual([]);

      expect((await confirm(latestToken())).status).toBe(200);
      expect(organizations).toEqual([expect.objectContaining({ name: "Rao Clinic" })]);
      // QM-81: created without a review status, so the database's default (PENDING) applies.
      expect(organizations[0]).not.toHaveProperty("reviewStatus");
      expect(state.users).toEqual([expect.objectContaining({ email: "rao@clinic.example", role: "SERVICE_PROVIDER" })]);
    });

    // QM-81: the founder hears about a clinic waiting for review once its owner's confirmation has
    // committed, after the response (not awaited); a visitor's confirmation sends nothing.
    it("emails the founder after a clinic owner's confirmation, and not for a visitor", async () => {
      process.env.FOUNDER_REVIEW_EMAIL = "founder@example.com";
      try {
        Object.assign(state.db, {
          organization: {
            create: vi.fn(async ({ data }: { data: object }) => ({ id: "org_new", ...data })),
            findUnique: vi.fn(async () => ({
              id: "org_new",
              name: "Rao Clinic",
              createdAt: START,
              reviewStatus: "PENDING",
              deletedAt: null,
              _count: { locations: 0 },
              members: [{ category: "Dental", user: { email: "rao@clinic.example" } }],
            })),
            findMany: vi.fn(async () => []),
          },
          serviceProviderProfile: { create: vi.fn(async ({ data }: { data: object }) => ({ id: "sp_new", ...data })) },
        });
        await registerPost(
          post("register", { name: "Dr Rao", email: "rao@clinic.example", password: PASSWORD, role: "SERVICE_PROVIDER", organizationName: "Rao Clinic", category: "Dental" }),
        );
        expect((await confirm(latestToken())).status).toBe(200);
        const toFounder = () => send.mock.calls.filter(([message]) => message.to === "founder@example.com");
        expect(toFounder()).toHaveLength(0);
        await runAfterTasks();
        expect(toFounder()).toHaveLength(1);
        expect(toFounder()[0]![0].text).toContain("org_new");

        await signUp();
        expect((await confirm(latestToken())).status).toBe(200);
        await runAfterTasks();
        expect(toFounder()).toHaveLength(1);
      } finally {
        delete process.env.FOUNDER_REVIEW_EMAIL;
      }
    });

    it("sends a new link from the 'check your email' screen; the previous one stops working", async () => {
      await signUp();
      const first = latestToken();
      later(10 * 60_000);
      const res = await resend();
      expect(res.status).toBe(200);
      const second = latestToken();
      expect(second).not.toBe(first);

      expect(await errorCode(await confirm(first))).toBe("VERIFICATION_LINK_INVALID");
      expect((await confirm(second)).status).toBe(200);
    });
  });

  describe("an unconfirmed sign-up does not hold the address", () => {
    it("lets someone else sign up with the address meanwhile; whichever is confirmed first gets it", async () => {
      await signUp(EMAIL, "SomeoneElse123");
      const stranger = latestToken();
      const res = await signUp();
      expect(res.status).toBe(202);
      const own = latestToken();

      expect((await confirm(own)).status).toBe(200);
      // The address's other sign-ups were removed with the confirmation (security review).
      const late = await confirm(stranger, "SomeoneElse123");
      expect(late.status).toBe(400);
      expect(await errorCode(late)).toBe("VERIFICATION_LINK_INVALID");
      expect(state.pendingSignups.filter((p) => p.email === EMAIL)).toEqual([]);
      expect(state.users).toHaveLength(1);
      expect((await signIn()).status).toBe(200);
      expect((await signIn(EMAIL, "SomeoneElse123")).status).toBe(401);
    });

    it("lapses with its link after 24 hours: the link says so, sign-in forgets it, and the address can sign up again", async () => {
      await signUp();
      const token = latestToken();
      later(24 * HOUR_MS);

      const expired = await confirm(token);
      expect(expired.status).toBe(400);
      expect(await errorCode(expired)).toBe("VERIFICATION_LINK_EXPIRED");
      expect((await signIn()).status).toBe(401);
      expect(state.users).toEqual([]);

      // Nothing to resend for a lapsed sign-up; signing up again starts a new one.
      await resend();
      expect(emailedTokens()).toHaveLength(1);
      expect((await signUp()).status).toBe(202);
      expect((await confirm(latestToken())).status).toBe(200);
    });

    it("lets an invite take the address while a sign-up waits", async () => {
      await signUp();
      const { token } = await signAccessToken({ sub: "sp_1", email: "sp_1@clinic.example", role: "SERVICE_PROVIDER", organizationId: "org_1" });
      const res = await invitePost(
        new Request("http://localhost/api/v1/auth/invite-operator", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ locationId: "loc_1", name: "Front Desk", email: EMAIL }),
        }),
      );
      expect(res.status).toBe(201);
      expect(state.users).toEqual([expect.objectContaining({ email: EMAIL, role: "OPERATOR" })]);
    });

    it("is deleted by the sweep a day after its link expired", async () => {
      await signUp();
      later(24 * HOUR_MS + 24 * HOUR_MS - 1);
      expect(await deleteLapsedPendingSignups(state.db as never)).toBe(0);
      later(2);
      expect(await deleteLapsedPendingSignups(state.db as never)).toBe(1);
      expect(state.pendingSignups).toEqual([]);
    });
  });

  // Security review: the link proves the address, the password proves who signed up. A stranger
  // who signs up with the owner's address can't get an account from the owner's click.
  describe("confirmation needs the password chosen at sign-up", () => {
    it("creates nothing for the link with another password, and the link still works with the right one", async () => {
      await signUp(EMAIL, "AttackerPass99");
      const token = latestToken();

      const owner = await confirm(token, PASSWORD);
      expect(owner.status).toBe(400);
      expect(await errorCode(owner)).toBe("VERIFICATION_PASSWORD_MISMATCH");
      expect(state.users).toEqual([]);
      expect(state.pendingSignups[0]!.usedAt).toBeNull();

      expect((await confirm(token, "AttackerPass99")).status).toBe(200);
    });

    it("refuses a link without a password at the boundary", async () => {
      await signUp();
      expect((await verifyEmailPost(post("verify-email", { token: latestToken() }))).status).toBe(400);
      expect(state.users).toEqual([]);
    });

    it("stops guessing after 5 wrong passwords for one sign-up in 15 minutes, from any network", async () => {
      await signUp();
      const token = latestToken();
      for (let i = 0; i < 5; i += 1) {
        expect(await errorCode(await confirm(token, `Guess-${i}-pass`, `203.0.113.${i}`))).toBe("VERIFICATION_PASSWORD_MISMATCH");
      }
      const blocked = await confirm(token, PASSWORD, "198.51.100.9");
      expect(blocked.status).toBe(429);
      expect(state.users).toEqual([]);

      later(15 * 60_000);
      expect((await confirm(token)).status).toBe(200);
    });

    it("doesn't count the right password against the guess limit", async () => {
      await signUp(EMAIL, PASSWORD);
      const first = latestToken();
      await signUp(EMAIL, "SomeoneElse123");
      for (let i = 0; i < 4; i += 1) await confirm(first, `Guess-${i}-pass`);
      expect((await confirm(first)).status).toBe(200);
    });
  });

  describe("links are single use and expire", () => {
    it("refuses a used link with a code that says so, and keeps only the token's hash", async () => {
      await signUp();
      const token = latestToken();
      expect(state.pendingSignups).toEqual([expect.objectContaining({ tokenHash: hashToken(token) })]);
      expect(JSON.stringify(state.pendingSignups)).not.toContain(token);

      expect((await confirm(token)).status).toBe(200);
      const again = await confirm(token);
      expect(again.status).toBe(400);
      expect(await errorCode(again)).toBe("VERIFICATION_LINK_USED");
      expect(state.users).toHaveLength(1);
      // The password hash moved to the account; the used sign-up keeps no copy.
      expect(state.pendingSignups[0]!.chosenPasswordHash).toBe("");
    });

    it("refuses a link it never issued", async () => {
      const res = await confirm("f".repeat(64));
      expect(res.status).toBe(400);
      expect(await errorCode(res)).toBe("VERIFICATION_LINK_INVALID");
    });

    it("accepts a link up to the moment it expires", async () => {
      await signUp();
      later(24 * HOUR_MS - 1);
      expect((await confirm(latestToken())).status).toBe(200);
    });
  });

  describe("answers reveal no more than the QM-76 cap allows", () => {
    it("answers sign-up the same for a new address, one with a waiting sign-up, and one with an unaccepted invite", async () => {
      state.addUser("invited@example.com", "OPERATOR", "org_1").pendingInviteAt = new Date();
      await signUp("waiting@example.com");
      const answers = [];
      for (const email of ["fresh@example.com", "waiting@example.com", "invited@example.com"]) {
        const res = await signUp(email);
        answers.push({ status: res.status, body: { ...(await res.json()), email: "?" } });
      }
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);
    });

    it("answers 409 only for an account whose holder knows its password", async () => {
      state.addUser(EMAIL, "USER");
      const res = await signUp();
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("EMAIL_EXISTS");
      expect(send).not.toHaveBeenCalled();
    });

    it("answers a resend the same whether or not anything was sent, and sends only for the sign-up's own password", async () => {
      await signUp();
      state.addUser("member@example.com", "USER");
      const answers = await Promise.all([
        resend(EMAIL, "NotMyPassword1"),
        resend("nobody@example.com"),
        resend("member@example.com"),
      ]).then((all) => Promise.all(all.map(async (r) => ({ status: r.status, body: await r.json() }))));
      const own = await resend();
      expect(answers).toEqual([answers[0], answers[0], answers[0]]);
      expect({ status: own.status, body: await own.json() }).toEqual(answers[0]);
      expect(emailedTokens()).toHaveLength(2); // the sign-up's, and the one resend with its password
    });

    // Security review: a flood for one address must stay bounded in rows, emails and password
    // checks, and must not put the owner's sign-up out of reach.
    it("keeps at most 3 waiting sign-ups per address; past that nothing is stored or sent, with the same answer", async () => {
      const answers: unknown[] = [];
      for (let i = 0; i < 6; i += 1) {
        const res = await signUp(EMAIL, `Someone-${i}-pass`, `203.0.113.${i + 1}`);
        answers.push({ status: res.status, body: await res.json() });
      }
      expect(answers).toEqual(Array(6).fill(answers[0]));
      expect(answers[0]).toMatchObject({ status: 202 });
      expect(state.pendingSignups).toHaveLength(3);
      expect(emailedTokens()).toHaveLength(3);
    });

    it("never puts a stored sign-up out of reach: later sign-ups can't push it out of what login and resend check", async () => {
      await signUp(EMAIL, PASSWORD, "198.51.100.7");
      for (let i = 0; i < 30; i += 1) await signUp(EMAIL, `Stranger-${i}-pass`, `203.0.113.${i + 1}`);
      expect(state.pendingSignups).toHaveLength(3);

      expect(await errorCode(await signIn())).toBe("EMAIL_NOT_VERIFIED");
      await resend();
      expect((await confirm(latestToken())).status).toBe(200);
      expect((await signIn()).status).toBe(200);
    });

    it("holds the address against the owner at most until strangers' sign-ups lapse, 24 hours; resending doesn't extend them", async () => {
      for (let i = 0; i < 3; i += 1) await signUp(EMAIL, `Stranger-${i}-pass`, `203.0.113.${i + 1}`);
      await signUp(EMAIL, PASSWORD, "198.51.100.7");
      expect(emailedTokens()).toHaveLength(3); // the owner's wasn't stored
      // A stranger keeps resending (they know their password); that doesn't keep theirs alive.
      for (let h = 0; h < 23; h += 1) {
        later(HOUR_MS);
        await resend(EMAIL, "Stranger-0-pass");
      }
      expect(await errorCode(await signIn())).toBe("INVALID_CREDENTIALS");

      later(HOUR_MS);
      expect((await signUp(EMAIL, PASSWORD, "198.51.100.7")).status).toBe(202);
      expect((await confirm(latestToken())).status).toBe(200);
      expect((await signIn()).status).toBe(200);
    });

    it("stores at most 20 sign-ups an hour from one network, whatever the address", async () => {
      for (let i = 0; i < 25; i += 1) {
        if (i > 0 && i % 10 === 0) later(61_000); // past sign-up's per-minute limit
        expect((await signUp(`person-${i}@example.com`, PASSWORD, "203.0.113.50")).status).toBe(202);
      }
      expect(state.pendingSignups).toHaveLength(20);
      expect(emailedTokens()).toHaveLength(20);
    });

    it("spends a network's budget only on sign-ups it stores, and answers the same past either cap", async () => {
      const ip = "203.0.113.60";
      const stored = await signUp("first@example.com", PASSWORD, ip);
      for (let i = 0; i < 2; i += 1) await signUp("first@example.com", PASSWORD, ip);
      // The address is full: these are refused before the network's budget is touched.
      later(61_000);
      const addressFull = await signUp("first@example.com", PASSWORD, ip);
      for (let i = 0; i < 9; i += 1) await signUp("first@example.com", PASSWORD, ip);
      for (let i = 0; i < 17; i += 1) {
        if (i % 10 === 0) later(61_000);
        await signUp(`other-${i}@example.com`, PASSWORD, ip);
      }
      expect(state.pendingSignups).toHaveLength(20); // 3 + 17: the refusals cost nothing
      later(61_000);
      const networkSpent = await signUp("last@example.com", PASSWORD, ip);
      expect(state.pendingSignups).toHaveLength(20);

      const shape = async (r: Response) => ({ status: r.status, body: await r.json() });
      const [a, b, c] = await Promise.all([shape(stored), shape(addressFull), shape(networkSpent)]);
      expect(b).toEqual({ ...a, body: { ...a.body, email: "first@example.com" } });
      expect(c).toEqual({ ...a, body: { ...a.body, email: "last@example.com" } });
    });

    it("gives each sign-up its own 3 resends an hour, which only its password can spend", async () => {
      await signUp();
      await signUp(EMAIL, "SomeoneElse123", "203.0.113.66");
      // A stranger's resends spend only their own sign-up's budget; wrong passwords spend nothing.
      for (let i = 0; i < 5; i += 1) await resend(EMAIL, "SomeoneElse123");
      for (let i = 0; i < 5; i += 1) await resend(EMAIL, "NotMyPassword1");
      expect(emailedTokens()).toHaveLength(2 + 3);

      later(61_000); // past resend's per-minute limit for one network
      for (let i = 0; i < 5; i += 1) expect((await resend()).status).toBe(200);
      expect(emailedTokens()).toHaveLength(5 + 3);
      later(HOUR_MS);
      await resend();
      expect(emailedTokens()).toHaveLength(9);
      expect((await confirm(latestToken())).status).toBe(200);
    });

    // Security review: the work a password check does mustn't show whether an account exists, or
    // how many sign-ups wait.
    it("checks a password the same number of times on every sign-in path, and 3 times on every resend", async () => {
      const checks = vi.spyOn(passwordModule, "verifyPassword");
      const count = async (request: () => Promise<Response>) => {
        checks.mockClear();
        await request();
        return checks.mock.calls.length;
      };
      const member = state.addUser("member@example.com", "USER");
      Object.assign(member, knownPassword(await passwordModule.hashPassword("MemberPassword1")));
      await signUp();
      const { token } = await signAccessToken({ sub: "sp_1", email: "sp_1@clinic.example", role: "SERVICE_PROVIDER", organizationId: "org_1" });
      await invitePost(
        new Request("http://localhost/api/v1/auth/invite-operator", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ locationId: "loc_1", name: "Front Desk", email: "invited@example.com" }),
        }),
      );
      const gone = state.addUser("gone@example.com", "USER");
      gone.deletedAt = new Date();
      const signIns = {
        unacceptedInvite: await count(() => signIn("invited@example.com", "NotMyPassword1")),
        deletedAccount: await count(() => signIn("gone@example.com", "NotMyPassword1")),
        noAccount: await count(() => signIn("nobody@example.com", "NotMyPassword1")),
        accountWrongPassword: await count(() => signIn("member@example.com", "NotMyPassword1")),
        accountRightPassword: await count(() => signIn("member@example.com", "MemberPassword1")),
        waitingWrongPassword: await count(() => signIn(EMAIL, "NotMyPassword1")),
        waitingRightPassword: await count(() => signIn()),
      };
      expect(signIns).toEqual({
        unacceptedInvite: 3,
        deletedAccount: 3,
        noAccount: 3,
        accountWrongPassword: 3,
        accountRightPassword: 3,
        waitingWrongPassword: 3,
        waitingRightPassword: 3,
      });

      await signUp(EMAIL, "SomeoneElse123", "203.0.113.5");
      expect(await count(() => resend("nobody@example.com", "NotMyPassword1"))).toBe(3);
      expect(await count(() => resend(EMAIL, "NotMyPassword1"))).toBe(3);
      expect(await count(() => resend())).toBe(3);
    });

    it("answers a matching resend before renewing or emailing anything, so it takes as long as a miss", async () => {
      await signUp();
      const tokenHash = state.pendingSignups[0]!.tokenHash;
      const res = await resendRoute(post("resend-verification", { email: EMAIL, password: PASSWORD }));
      expect(res.status).toBe(200);
      expect(state.pendingSignups[0]!.tokenHash).toBe(tokenHash); // not renewed yet
      expect(emailedTokens()).toHaveLength(1); // only the sign-up's
      await runAfterTasks();
      expect(state.pendingSignups[0]!.tokenHash).not.toBe(tokenHash);
      expect(emailedTokens()).toHaveLength(2);
    });

    it("stops checking one network's resend passwords for an address after 10 wrong ones, with the same answer and work", async () => {
      await signUp();
      const fromA = (password: string) => resendPost(post("resend-verification", { email: EMAIL, password }, "203.0.113.70"));
      const wrong = [];
      for (let i = 0; i < 10; i += 1) {
        const res = await fromA(`Guess-${i}-pass`);
        wrong.push({ status: res.status, body: await res.json() });
      }
      later(61_000); // past resend's per-minute limit for one network
      const checks = vi.spyOn(passwordModule, "verifyPassword");
      const capped = await fromA(PASSWORD);
      expect(checks).toHaveBeenCalledTimes(3); // padded, though no sign-up is checked
      expect({ status: capped.status, body: await capped.json() }).toEqual(wrong[0]);
      expect(emailedTokens()).toHaveLength(1); // the sign-up's own; the capped resend sent nothing

      // Another network isn't stopped by the guesses from the first.
      await resendPost(post("resend-verification", { email: EMAIL, password: PASSWORD }, "198.51.100.80"));
      expect(emailedTokens()).toHaveLength(2);

      later(15 * 60_000);
      await fromA(PASSWORD);
      expect(emailedTokens()).toHaveLength(3);
    });

    it("tells the person a sign-up waits only when they give its password, and lets failed guesses count", async () => {
      await signUp();
      // A wrong password at an address with a waiting sign-up looks like any unknown address.
      expect(await errorCode(await signIn(EMAIL, "NotMyPassword1"))).toBe("INVALID_CREDENTIALS");
      expect(await errorCode(await signIn("nobody@example.com", "NotMyPassword1"))).toBe("INVALID_CREDENTIALS");
      // The right one is not a failure: it doesn't use up the per-account guess limit.
      for (let i = 0; i < 12; i += 1) expect((await signIn()).status).toBe(403);
    });
  });
});
