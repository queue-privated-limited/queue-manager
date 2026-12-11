import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ServiceLocationDto } from "@qm/shared";
import { useAuth } from "../auth/AuthContext";
import {
  closeDayMessage,
  queueDayLine,
  queueDayStatus,
  reopenedMessage,
  type QueueDayOutcome,
} from "../clinic/clinicForms";
import type { ReviewStatus } from "../clinic/reviewBanner";
import { readApiError } from "../ui/apiError";
import { deskRefusalMessage, type AccessLostOutcome } from "./accessLost";
import { createDeskSelection } from "./deskSelection";
import { Button } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { useAnnouncer } from "../ui/useAnnouncer";

/**
 * Close day and Reopen for one location (QM-67), for the desk and the provider. Closing expires
 * the tickets still waiting and stops new ones until tomorrow, so it asks first; Reopen is always
 * one tap away, so a close by mistake never locks the clinic out.
 */
export function QueueDayControls({
  location,
  waitingCount,
  reviewStatus,
  onAccessLost,
  onChanged,
}: {
  location: ServiceLocationDto;
  /** People still waiting, when the caller knows (the desk does): shown before closing. */
  waitingCount?: number;
  /** The clinic's review status from /auth/me (the Clinic tab, QM-135; the desk, QM-138). */
  reviewStatus?: ReviewStatus;
  /**
   * The desk's access check (QM-149): a refusal that may mean the operator lost this location asks
   * it, and once it confirms the loss its access-lost line shows instead of this control's error.
   */
  onAccessLost?: () => AccessLostOutcome | Promise<AccessLostOutcome>;
  onChanged: (location: ServiceLocationDto) => void;
}) {
  const { user, authFetch } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The last action here, shown while the location is still in the state it led to. Its sentence is
  // worded at render time, so a later review status re-read rewords it (QM-144).
  const [result, setResult] = useState<QueueDayOutcome | null>(null);
  const { announce, region } = useAnnouncer("polite");
  // A double tap must not send two requests.
  const inFlight = useRef(false);
  // An answer that lands after the control moved to another location is not shown there (QM-153).
  const [selection] = useState(createDeskSelection);

  useEffect(() => {
    selection.pick(location.id);
    setConfirming(false);
    setError(null);
    setResult(null);
  }, [location.id, selection]);

  const status = queueDayStatus(location, reviewStatus);

  async function send(action: "close-day" | "reopen") {
    if (inFlight.current) return;
    inFlight.current = true;
    const at = selection.start(location.id);
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await authFetch(`/queue/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationId: location.id }),
      });
      if (!res.ok) {
        const refusal = await readApiError(
          res,
          action === "close-day" ? "Couldn't close the day. Try again." : "Couldn't reopen the queue. Try again.",
        );
        const message = await deskRefusalMessage(res.status, refusal, selection.checkWhileCurrent(at, onAccessLost));
        if (selection.isCurrent(at)) setError(message);
        return;
      }
      const data = (await res.json()) as { location: ServiceLocationDto; expired?: number };
      const state = queueDayStatus(data.location).state;
      const expired = data.expired ?? 0;
      const message = action === "close-day" ? closeDayMessage(expired) : reopenedMessage(data.location, reviewStatus);
      // The caller still gets the changed location; only this control's line and message are dropped.
      onChanged(data.location);
      if (!selection.isCurrent(at)) return;
      setConfirming(false);
      setResult(action === "close-day" ? { action, state, expired } : { action, state });
      announce(message);
    } catch {
      if (selection.isCurrent(at)) setError("No connection. Check your internet and try again.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const waiting =
    waitingCount === undefined || waitingCount === 0
      ? "Anyone still waiting"
      : `${waitingCount} ${waitingCount === 1 ? "person" : "people"} still waiting`;

  return (
    <View style={styles.box}>
      {region}
      <View style={styles.row}>
        <Text style={[styles.status, status.state !== "open" && styles.statusClosed]}>{queueDayLine(location, reviewStatus, result)}</Text>
        {/* Offered even while the provider's switch is off, so the tickets still waiting can be closed out. */}
        {!location.closedForToday && !confirming ? (
          <Button label="Close day" variant="secondary" onPress={() => setConfirming(true)} />
        ) : null}
        {location.closedForToday ? (
          <Button label="Reopen" loadingLabel="Reopening..." loading={busy} onPress={() => void send("reopen")} />
        ) : null}
      </View>

      {status.state === "notAccepting" ? (
        <Text style={styles.hint}>
          {user?.role === "SERVICE_PROVIDER"
            ? "Turn on Accepting patients in the Clinic tab to open the queue."
            : "Your provider can open the queue from the Clinic tab."}
        </Text>
      ) : null}

      {!location.closedForToday && confirming ? (
        <View style={styles.confirm}>
          <Text style={styles.confirmText} accessibilityRole="alert">
            Close for today? {waiting} will lose their place, and no one new can join until tomorrow. The patient being
            seen is not affected. You can reopen later, but places that were lost are not given back.
          </Text>
          <View style={styles.actions}>
            <Button
              label="Close day"
              loadingLabel="Closing..."
              variant="danger"
              loading={busy}
              onPress={() => void send("close-day")}
            />
            <Button label="Keep open" variant="secondary" disabled={busy} onPress={() => setConfirming(false)} />
          </View>
        </View>
      ) : null}

      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: space.m },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: space.m },
  status: { flexShrink: 1, fontFamily: fonts.medium, fontSize: type.small, color: colors.ink },
  statusClosed: { color: colors.amber },
  hint: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  confirm: { gap: space.m, backgroundColor: colors.roseWash, borderRadius: radius.row, padding: space.l },
  confirmText: { fontFamily: fonts.body, fontSize: type.small, lineHeight: 20, color: colors.ink },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space.m },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
});
