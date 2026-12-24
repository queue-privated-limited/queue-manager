/**
 * The typed client for the API (QM-189): one function per endpoint the app calls. Each one sends
 * through the app's own fetches, `authFetch` (the session, ADR-003) or `apiFetch` (timeouts,
 * retries and version headers, ADR-005), and answers with the response body parsed by its shared
 * schema, or with the API's refusal (status, code, message, details).
 *
 * A dropped connection still throws, as fetch does. So does a successful answer whose body isn't
 * what the contract says (`ContractError`): the screens already treat an unreadable body that way.
 *
 * Plain module (no React Native imports) so it can be unit-tested.
 */
import {
  AuthResponseSchema,
  InsightsResponseSchema,
  InviteOperatorResponseSchema,
  LiveQueueResponseSchema,
  LocationResponseSchema,
  MyQueueResponseSchema,
  OperatorListResponseSchema,
  PhoneVerifyStartResponseSchema,
  ProfileResponseSchema,
  QueueDayResponseSchema,
  QueueEntryResponseSchema,
  StaffLocationsResponseSchema,
  TicketAlertsResponseSchema,
  WalkInPhoneCheckResponseSchema,
  type AuthResponse,
  type CreateLocationRequest,
  type DeleteAccountRequest,
  type ForgotPasswordRequest,
  type LoginRequest,
  type RegisterRequest,
  type InsightsResponse,
  type InviteOperatorRequest,
  type InviteOperatorResponse,
  type JoinQueueRequest,
  type LiveQueueResponse,
  type LocationResponse,
  type MyQueueResponse,
  type OperatorListResponse,
  type PhoneVerifyCheckRequest,
  type PhoneVerifyStartRequest,
  type PhoneVerifyStartResponse,
  type ProfileResponse,
  type QueueDayResponse,
  type QueueEntryResponse,
  type QueueStatusUpdateRequest,
  type StaffLocationsResponse,
  type TicketAlertsResponse,
  type UpdateLocationRequest,
  type UpdateProfileRequest,
  type UpdateTicketAlertsRequest,
  type WalkInPhoneCheckResponse,
  type WalkInRequest,
} from "@qm/shared";
import type { ApiRequestInit } from "./apiFetch";

/** What a shared Zod schema offers here; structural, so the app needn't depend on zod itself. */
export type ResponseSchema<T> = {
  safeParse(input: unknown): { success: true; data: T } | { success: false; error: unknown };
};

/** The API said no: its status and, when the body is the API's error envelope, code, message and details. */
export type ApiRefusal = {
  ok: false;
  status: number;
  /** null when the body isn't the API's (a proxy's HTML page, say). */
  code: string | null;
  /** "" when the API gave none; show a fallback then (`refusalMessage`). */
  message: string;
  details?: unknown;
};

export type ApiResult<T> = { ok: true; status: number; data: T } | ApiRefusal;

/** A successful answer whose body doesn't match its schema. */
export class ContractError extends Error {
  constructor(path: string) {
    super(`Unexpected response from ${path}`);
    this.name = "ContractError";
  }
}

/** The refusal in a failed response. Never throws: an unreadable body gives code null and no message. */
export async function readRefusal(res: Pick<Response, "status" | "json">): Promise<ApiRefusal> {
  let error: unknown;
  try {
    const body: unknown = await res.json();
    error = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
  } catch {
    error = undefined;
  }
  const fields = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  return {
    ok: false,
    status: res.status,
    code: typeof fields.code === "string" ? fields.code : null,
    message: typeof fields.message === "string" ? fields.message : "",
    ...(fields.details === undefined ? {} : { details: fields.details }),
  };
}

/** The refusal's message, or the fallback when the API gave none. */
export function refusalMessage(refusal: Pick<ApiRefusal, "message">, fallback: string): string {
  return refusal.message || fallback;
}

type Fetch = (path: string, init?: ApiRequestInit) => Promise<Response>;

const json = (method: string, body: unknown): ApiRequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function parsed<T>(res: Response, path: string, schema: ResponseSchema<T>): Promise<ApiResult<T>> {
  if (!res.ok) return readRefusal(res);
  const result = schema.safeParse(await res.json());
  if (!result.success) {
    const error = new ContractError(path);
    // The screen shows its connection error; the log says what really happened.
    console.warn(error.message, result.error);
    throw error;
  }
  return { ok: true, status: res.status, data: result.data };
}

/** For answers the app reads nothing from (`{ deleted: true }` and the like). */
async function done(res: Response): Promise<ApiResult<null>> {
  return res.ok ? { ok: true, status: res.status, data: null } : readRefusal(res);
}

/**
 * Sends the request and parses the answer. The schema must be the one `RESPONSE_SCHEMAS` lists for
 * the endpoint, the table the screen tests' fake API checks against: an endpoint missing from it
 * would let its fakes drift unnoticed, so calling it fails at once (QM-189).
 */
async function call<T>(fetch: Fetch, path: string, init: ApiRequestInit | undefined, schema: ResponseSchema<T>) {
  const method = (init?.method ?? "GET").toUpperCase();
  if (responseSchemaFor(method, path.split("?")[0] ?? path) !== schema) {
    throw new Error(`RESPONSE_SCHEMAS has no matching entry for ${method} ${path}`);
  }
  return parsed(await fetch(path, init), path, schema);
}

const id = encodeURIComponent;

/**
 * The response schema of each endpoint whose body the app reads, by method and path pattern. The
 * client below uses them, and the screen tests' fake API checks its canned bodies against them, so
 * a fake that drifts from the contract fails its test.
 */
export const RESPONSE_SCHEMAS: ReadonlyArray<{ method: string; path: RegExp; schema: ResponseSchema<unknown> }> = [
  { method: "GET", path: /^\/queue\/locations$/, schema: StaffLocationsResponseSchema },
  { method: "GET", path: /^\/queue\/live$/, schema: LiveQueueResponseSchema },
  { method: "GET", path: /^\/queue\/my$/, schema: MyQueueResponseSchema },
  { method: "POST", path: /^\/queue\/(join|walk-in|call-next)$/, schema: QueueEntryResponseSchema },
  { method: "POST", path: /^\/queue\/[^/]+\/cancel$/, schema: QueueEntryResponseSchema },
  { method: "PATCH", path: /^\/queue\/[^/]+\/status$/, schema: QueueEntryResponseSchema },
  { method: "PATCH", path: /^\/queue\/[^/]+\/alerts$/, schema: TicketAlertsResponseSchema },
  { method: "POST", path: /^\/queue\/[^/]+\/alerts\/off$/, schema: TicketAlertsResponseSchema },
  { method: "POST", path: /^\/queue\/[^/]+\/phone\/verify\/start$/, schema: PhoneVerifyStartResponseSchema },
  { method: "POST", path: /^\/queue\/[^/]+\/phone\/verify\/check$/, schema: WalkInPhoneCheckResponseSchema },
  { method: "POST", path: /^\/queue\/(close-day|reopen)$/, schema: QueueDayResponseSchema },
  { method: "POST", path: /^\/locations$/, schema: LocationResponseSchema },
  { method: "PATCH", path: /^\/locations\/[^/]+$/, schema: LocationResponseSchema },
  { method: "GET", path: /^\/locations\/[^/]+\/operators$/, schema: OperatorListResponseSchema },
  { method: "POST", path: /^\/auth\/invite-operator$/, schema: InviteOperatorResponseSchema },
  { method: "GET", path: /^\/insights$/, schema: InsightsResponseSchema },
  { method: "GET", path: /^\/auth\/me$/, schema: ProfileResponseSchema },
  { method: "PATCH", path: /^\/auth\/me$/, schema: ProfileResponseSchema },
  { method: "POST", path: /^\/auth\/phone\/verify\/start$/, schema: PhoneVerifyStartResponseSchema },
  { method: "POST", path: /^\/auth\/phone\/verify\/check$/, schema: ProfileResponseSchema },
  { method: "POST", path: /^\/auth\/login$/, schema: AuthResponseSchema },
];

/** The schema for a method and path (no base URL or query), or undefined when the app reads no body there. */
export function responseSchemaFor(method: string, path: string): ResponseSchema<unknown> | undefined {
  return RESPONSE_SCHEMAS.find((r) => r.method === method && r.path.test(path))?.schema;
}

/** The endpoints that need no session; `publicFetch` is `apiFetch` on the API's base URL. */
export function createPublicApi(publicFetch: Fetch) {
  return {
    locations: {
      /**
       * `GET /locations` (the path from `clinicListPath`). The raw body: `readClinicPage` reads it,
       * an older API's unpaged answer included, so it isn't held to the current schema here.
       */
      list: async (path: `/locations?${string}`): Promise<ApiResult<unknown>> => {
        const res = await publicFetch(path);
        if (!res.ok) return readRefusal(res);
        const body: unknown = await res.json();
        return { ok: true, status: res.status, data: body };
      },
    },
    auth: {
      /** `POST /auth/reset-password`, also an invited operator's first password; only whether it worked is read. */
      resetPassword: async (body: { token: string; newPassword: string }): Promise<ApiResult<null>> =>
        done(await publicFetch("/auth/reset-password", json("POST", body))),
      login: (body: LoginRequest): Promise<ApiResult<AuthResponse>> =>
        call(publicFetch, "/auth/login", json("POST", body), AuthResponseSchema),
      /** `POST /auth/register` (202); only whether it worked and the refusal's code are read. */
      register: async (body: RegisterRequest): Promise<ApiResult<null>> =>
        done(await publicFetch("/auth/register", json("POST", body))),
      verifyEmail: async (body: { token: string; password: string }): Promise<ApiResult<null>> =>
        done(await publicFetch("/auth/verify-email", json("POST", body))),
      /** Answers the same whether or not the email has an account; only the status is read. */
      forgotPassword: async (body: ForgotPasswordRequest): Promise<ApiResult<null>> =>
        done(await publicFetch("/auth/forgot-password", json("POST", body))),
      resendVerification: async (body: { email: string; password: string }): Promise<ApiResult<null>> =>
        done(await publicFetch("/auth/resend-verification", json("POST", body))),
    },
  };
}

export type PublicApi = ReturnType<typeof createPublicApi>;

export function createApiClient({ authFetch, publicFetch }: { authFetch: Fetch; publicFetch: Fetch }) {
  const publicApi = createPublicApi(publicFetch);
  return {
    queue: {
      /** The locations the caller runs a desk at. */
      staffLocations: (): Promise<ApiResult<StaffLocationsResponse>> =>
        call(authFetch, "/queue/locations", undefined, StaffLocationsResponseSchema),
      live: (locationId: string): Promise<ApiResult<LiveQueueResponse>> =>
        call(authFetch, `/queue/live?locationId=${id(locationId)}`, undefined, LiveQueueResponseSchema),
      my: (): Promise<ApiResult<MyQueueResponse>> => call(authFetch, "/queue/my", undefined, MyQueueResponseSchema),
      join: (body: JoinQueueRequest): Promise<ApiResult<QueueEntryResponse>> =>
        call(authFetch, "/queue/join", json("POST", body), QueueEntryResponseSchema),
      cancel: (entryId: string): Promise<ApiResult<QueueEntryResponse>> =>
        call(authFetch, `/queue/${entryId}/cancel`, { method: "POST" }, QueueEntryResponseSchema),
      /** Turns SMS alerts on or off for one of the visitor's own tickets (QM-75). */
      setAlerts: (entryId: string, body: UpdateTicketAlertsRequest): Promise<ApiResult<TicketAlertsResponse>> =>
        call(authFetch, `/queue/${id(entryId)}/alerts`, json("PATCH", body), TicketAlertsResponseSchema),
      walkIn: (body: WalkInRequest): Promise<ApiResult<QueueEntryResponse>> =>
        call(authFetch, "/queue/walk-in", json("POST", body), QueueEntryResponseSchema),
      /** Texts a one-time code to a walk-in's phone (QM-215); 202 whether or not one could be sent. */
      startWalkInCode: (entryId: string): Promise<ApiResult<PhoneVerifyStartResponse>> =>
        call(authFetch, `/queue/${id(entryId)}/phone/verify/start`, { method: "POST" }, PhoneVerifyStartResponseSchema),
      /** Checks the code the visitor read out; on success that ticket gets alerts. */
      checkWalkInCode: (entryId: string, body: PhoneVerifyCheckRequest): Promise<ApiResult<WalkInPhoneCheckResponse>> =>
        call(authFetch, `/queue/${id(entryId)}/phone/verify/check`, json("POST", body), WalkInPhoneCheckResponseSchema),
      /** Turns a walk-in's alerts off, when the visitor asks the desk (QM-227). There is no way back on. */
      turnOffWalkInAlerts: (entryId: string): Promise<ApiResult<TicketAlertsResponse>> =>
        call(authFetch, `/queue/${id(entryId)}/alerts/off`, { method: "POST" }, TicketAlertsResponseSchema),
      callNext: (locationId: string): Promise<ApiResult<QueueEntryResponse>> =>
        call(authFetch, "/queue/call-next", json("POST", { locationId }), QueueEntryResponseSchema),
      setStatus: (entryId: string, body: QueueStatusUpdateRequest): Promise<ApiResult<QueueEntryResponse>> =>
        call(authFetch, `/queue/${entryId}/status`, json("PATCH", body), QueueEntryResponseSchema),
      /** Close day or Reopen (QM-67). */
      day: (action: "close-day" | "reopen", locationId: string): Promise<ApiResult<QueueDayResponse>> =>
        call(authFetch, `/queue/${action}`, json("POST", { locationId }), QueueDayResponseSchema),
    },
    locations: {
      ...publicApi.locations,
      /** Creates a location (no id) or updates one. */
      save: (
        locationId: string | undefined,
        body: Partial<CreateLocationRequest> | UpdateLocationRequest,
      ): Promise<ApiResult<LocationResponse>> =>
        locationId
          ? call(authFetch, `/locations/${id(locationId)}`, json("PATCH", body), LocationResponseSchema)
          : call(authFetch, "/locations", json("POST", body), LocationResponseSchema),
    },
    operators: {
      list: (locationId: string): Promise<ApiResult<OperatorListResponse>> =>
        call(authFetch, `/locations/${id(locationId)}/operators`, undefined, OperatorListResponseSchema),
      invite: (body: InviteOperatorRequest): Promise<ApiResult<InviteOperatorResponse>> =>
        call(authFetch, "/auth/invite-operator", json("POST", body), InviteOperatorResponseSchema),
      remove: async (locationId: string, userId: string): Promise<ApiResult<null>> =>
        done(await authFetch(`/locations/${id(locationId)}/operators/${id(userId)}`, { method: "DELETE" })),
    },
    /** `query` is the search part: `?range=7d` and so on. */
    insights: (query: string): Promise<ApiResult<InsightsResponse>> =>
      call(authFetch, `/insights${query}`, undefined, InsightsResponseSchema),
    me: {
      get: (): Promise<ApiResult<ProfileResponse>> => call(authFetch, "/auth/me", undefined, ProfileResponseSchema),
      update: (body: UpdateProfileRequest): Promise<ApiResult<ProfileResponse>> =>
        call(authFetch, "/auth/me", json("PATCH", body), ProfileResponseSchema),
      delete: async (body: DeleteAccountRequest): Promise<ApiResult<null>> =>
        done(await authFetch("/auth/me", json("DELETE", body))),
      /** Sends a one-time code to the phone (QM-214); 202 whether or not one could be sent. */
      startPhoneVerification: (body: PhoneVerifyStartRequest): Promise<ApiResult<PhoneVerifyStartResponse>> =>
        call(authFetch, "/auth/phone/verify/start", json("POST", body), PhoneVerifyStartResponseSchema),
      /** Checks the code; on success the profile, its phone verified. */
      checkPhoneVerification: (body: PhoneVerifyCheckRequest): Promise<ApiResult<ProfileResponse>> =>
        call(authFetch, "/auth/phone/verify/check", json("POST", body), ProfileResponseSchema),
    },
    auth: publicApi.auth,
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
