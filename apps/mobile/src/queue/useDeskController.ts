import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useApi } from "../api/useApi";
import { useAuth } from "../auth/AuthContext";
import { createDeskController, type DeskDeps } from "./deskController";
import { useQueueLiveSync } from "./useQueueLiveSync";

/**
 * The desk controller (QM-191) for a screen: one per mounted desk, on the signed-in session, with
 * the live sync of its selected location. The screen renders `state` and calls `desk`'s verbs.
 */
export function useDeskController({ announce, chime }: Pick<DeskDeps, "announce" | "chime">) {
  const { user, authFetch } = useAuth();
  const api = useApi();
  const signedIn = Boolean(user);
  const [desk] = useState(() => createDeskController({ api, signedIn, announce, chime }));
  const state = useSyncExternalStore(desk.subscribe, desk.getState, desk.getState);

  useEffect(() => desk.setDeps({ api, signedIn, announce, chime }), [desk, api, signedIn, announce, chime]);
  // Declared after setDeps, so the load runs on the session it was started for.
  useEffect(() => {
    void desk.loadLocations();
  }, [desk, api, signedIn]);
  useEffect(() => () => desk.dispose(), [desk]);

  const selectedId = state.selectedLocationId;
  const liveLocationIds = useMemo(() => (selectedId ? [selectedId] : []), [selectedId]);
  const liveStatus = useQueueLiveSync({
    enabled: Boolean(signedIn && selectedId),
    authFetch,
    locationIds: liveLocationIds,
    onRefresh: desk.refreshFromSync,
    onAccessLost: desk.handleAccessLost,
  });

  return { desk, state, liveStatus };
}
