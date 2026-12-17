import { useMemo } from "react";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { apiFetch } from "./client";
import { createApiClient, type ApiClient } from "./qmApi";

/** The typed API client (QM-189) on the signed-in session's `authFetch` and the app's `apiFetch`. */
export function useApi(): ApiClient {
  const { authFetch } = useAuth();
  return useMemo(
    () => createApiClient({ authFetch, publicFetch: (path, init) => apiFetch(`${API_BASE_URL}${path}`, init) }),
    [authFetch],
  );
}
