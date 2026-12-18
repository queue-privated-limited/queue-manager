import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useApi } from "../api/useApi";
import { useAuth } from "../auth/AuthContext";
import { useCalledSignal } from "./useCalledSignal";
import { useQueueLiveSync } from "./useQueueLiveSync";
import { createVisitorController, type VisitorDeps } from "./visitorController";
import { watchedLocationIds } from "./watchedLocations";

/**
 * The visitor controller (QM-191) for a screen: one per mounted queue view, on the signed-in
 * session, with the live sync of every clinic whose desk can change what is shown (QM-90, QM-91)
 * and the called signal (QM-68). The screen renders `state` and calls `visitor`'s verbs.
 */
export function useVisitorController({ announce, clinics }: Pick<VisitorDeps, "announce" | "clinics">) {
  const { user, authFetch } = useAuth();
  const api = useApi();
  const signedIn = Boolean(user);
  const [visitor] = useState(() => createVisitorController({ api, signedIn, announce, clinics }));
  const state = useSyncExternalStore(visitor.subscribe, visitor.getState, visitor.getState);

  useEffect(() => visitor.setDeps({ api, signedIn, announce, clinics }), [visitor, api, signedIn, announce, clinics]);
  // Declared after setDeps, so the load runs on the session it was started for.
  useEffect(() => {
    void visitor.load();
    void visitor.loadAlerts();
  }, [visitor, api, signedIn]);
  useEffect(() => () => visitor.dispose(), [visitor]);

  // QM-68: vibrate, title the tab and notify once per call.
  const { alertState, askForAlerts } = useCalledSignal(state.entries, !state.loading);

  const watchedIds = useMemo(() => watchedLocationIds(state.entries), [state.entries]);
  const liveStatus = useQueueLiveSync({
    enabled: signedIn,
    authFetch,
    locationIds: watchedIds,
    onRefresh: visitor.syncRefresh,
  });

  return { visitor, state, liveStatus, alertState, askForAlerts };
}
