import { useMemo } from "react";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { apiFetch } from "./client";
import { createApiClient, createPublicApi, type ApiClient } from "./qmApi";
import type { ApiRequestInit } from "./apiFetch";

const publicFetch = (path: string, init?: ApiRequestInit) => apiFetch(`${API_BASE_URL}${path}`, init);

/** The endpoints that need no session, for code outside a component (QM-189). */
export const publicApi = createPublicApi(publicFetch);

/** The typed API client (QM-189) on the signed-in session's `authFetch` and the app's `apiFetch`. */
export function useApi(): ApiClient {
  const { authFetch } = useAuth();
  return useMemo(() => createApiClient({ authFetch, publicFetch }), [authFetch]);
}
