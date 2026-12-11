import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Switch, Text, View } from "react-native";
import { ProfileDtoSchema, type ProfileDto, type ServiceLocationDto } from "@qm/shared";
import { useAuth } from "../auth/AuthContext";
import { QueueDayControls } from "../queue/QueueDayControls";
import { readApiErrorMessage } from "../ui/apiError";
import { Button } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { useAnnouncer } from "../ui/useAnnouncer";
import { LocationForm } from "./LocationForm";
import { OperatorsSection } from "./OperatorsSection";
import { clinicReviewBanner, firstLocationLead, locationAddedNotice } from "./reviewBanner";

/**
 * The provider's Clinic tab (QM-67): add and edit locations, switch a queue on or off, close or
 * reopen the day, and invite or remove operators, so a new owner can go from registration to an
 * open queue with front-desk staff inside the app.
 */
export function ClinicView() {
  const { user, authFetch } = useAuth();
  const signedIn = Boolean(user);
  const [locations, setLocations] = useState<ServiceLocationDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [review, setReview] = useState<ProfileDto | null>(null);
  const { announce, region } = useAnnouncer("polite");
  const banner = review ? clinicReviewBanner(review) : null;
  const reviewBanner = banner ? (
    <View
      style={[styles.banner, banner.tone === "error" ? styles.bannerError : styles.bannerInfo]}
      accessibilityRole="summary"
    >
      <Text style={styles.bannerTitle}>{banner.title}</Text>
      {banner.lines.map((line, index) => (
        // By position: the founder's note can repeat the reason's label word for word.
        <Text key={index} style={styles.bannerLine}>
          {line}
        </Text>
      ))}
    </View>
  ) : null;

  // QM-81: whether the founder has approved the clinic. Read alongside the locations; if it can't
  // be read, no banner is shown and the tab works as before.
  const loadReview = useCallback(async () => {
    try {
      const res = await authFetch(`/auth/me`);
      if (!res.ok) return;
      const parsed = ProfileDtoSchema.safeParse(((await res.json()) as { user: unknown }).user);
      if (parsed.success) setReview(parsed.data);
    } catch {
      // Offline: the locations load reports it.
    }
  }, [authFetch]);

  const load = useCallback(async () => {
    if (!signedIn) {
      setLoading(false);
      return;
    }
    setLoadError(null);
    void loadReview();
    try {
      const res = await authFetch(`/queue/locations`);
      if (!res.ok) {
        setLoadError(await readApiErrorMessage(res, "Couldn't load your locations. Try again."));
        return;
      }
      const data = (await res.json()) as { locations: ServiceLocationDto[] };
      setLocations(data.locations ?? []);
    } catch {
      setLoadError("No connection. Check your internet and try again.");
    } finally {
      setLoading(false);
    }
  }, [signedIn, authFetch, loadReview]);

  useEffect(() => {
    void load();
  }, [load]);

  function say(message: string) {
    setNotice(message);
    announce(message);
  }

  function replaceLocation(updated: ServiceLocationDto) {
    setLocations((list) => list.map((l) => (l.id === updated.id ? updated : l)));
  }

  function handleSaved(saved: ServiceLocationDto, created: boolean) {
    if (created) {
      setLocations((list) => [...list, saved]);
      setAdding(false);
      say(locationAddedNotice(saved.name, review?.organizationReviewStatus));
    } else {
      replaceLocation(saved);
      setEditingId(null);
      say(`${saved.name} saved.`);
    }
  }

  async function handleToggle(location: ServiceLocationDto, isQueueOpen: boolean) {
    if (togglingId) return;
    setTogglingId(location.id);
    setRowError(null);
    try {
      const res = await authFetch(`/locations/${encodeURIComponent(location.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isQueueOpen }),
      });
      if (!res.ok) {
        setRowError({ id: location.id, message: await readApiErrorMessage(res, "Couldn't change the queue. Try again.") });
        return;
      }
      const data = (await res.json()) as { location: ServiceLocationDto };
      replaceLocation(data.location);
      say(
        isQueueOpen
          ? `${location.name} is accepting patients.`
          : `${location.name} is no longer accepting new patients.`,
      );
    } catch {
      setRowError({ id: location.id, message: "No connection. Check your internet and try again." });
    } finally {
      setTogglingId(null);
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.ink} />
        <Text style={styles.muted}>Loading your clinic...</Text>
      </View>
    );
  }

  if (loadError && locations.length === 0) {
    return (
      <View style={styles.center}>
        <Text style={styles.error} accessibilityRole="alert">
          {loadError}
        </Text>
        <Button label="Try again" variant="secondary" onPress={() => void load()} />
      </View>
    );
  }

  if (locations.length === 0) {
    return (
      <View style={styles.container}>
        {region}
        {reviewBanner}
        <View style={styles.panel}>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            Add your first location
          </Text>
          <Text style={styles.lead}>{firstLocationLead(review?.organizationReviewStatus)}</Text>
          <LocationForm onSaved={handleSaved} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {region}
      {reviewBanner}
      {loadError ? (
        <Text style={styles.error} accessibilityRole="alert">
          {loadError}
        </Text>
      ) : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      {locations.map((location) => {
        const editing = editingId === location.id;
        return (
          <View key={location.id} style={styles.panel}>
            {editing ? (
              <>
                <Text style={styles.sectionTitle} accessibilityRole="header">
                  Edit {location.name}
                </Text>
                <LocationForm location={location} onSaved={handleSaved} onCancel={() => setEditingId(null)} />
              </>
            ) : (
              <>
                <View style={styles.cardHeader}>
                  <View style={styles.cardTitle}>
                    <Text style={styles.sectionTitle} accessibilityRole="header">
                      {location.name}
                    </Text>
                    {location.address ? <Text style={styles.meta}>{location.address}</Text> : null}
                    <Text style={styles.meta}>
                      Turn alert when {location.notifyThreshold} {location.notifyThreshold === 1 ? "is" : "are"} ahead
                    </Text>
                  </View>
                  <Button
                    label="Edit"
                    accessibilityLabel={`Edit ${location.name}`}
                    variant="secondary"
                    onPress={() => {
                      setEditingId(location.id);
                      setAdding(false);
                    }}
                  />
                </View>

                <View style={styles.switchRow}>
                  <Text style={styles.switchLabel}>Accepting patients</Text>
                  <Switch
                    value={location.isQueueOpen}
                    disabled={togglingId !== null}
                    onValueChange={(value) => void handleToggle(location, value)}
                    accessibilityLabel={`Accepting patients at ${location.name}`}
                  />
                </View>
                {rowError?.id === location.id ? (
                  <Text style={styles.error} accessibilityRole="alert">
                    {rowError.message}
                  </Text>
                ) : null}

                <QueueDayControls
                  location={location}
                  reviewStatus={review?.organizationReviewStatus}
                  onChanged={replaceLocation}
                />

                <OperatorsSection location={location} />
              </>
            )}
          </View>
        );
      })}

      {adding ? (
        <View style={styles.panel}>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            Add a location
          </Text>
          <LocationForm onSaved={handleSaved} onCancel={() => setAdding(false)} />
        </View>
      ) : (
        <Button
          label="Add another location"
          variant="secondary"
          style={styles.addButton}
          onPress={() => {
            setAdding(true);
            setEditingId(null);
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: space.l },
  center: { alignItems: "center", gap: space.m, paddingVertical: space.xl },
  panel: { backgroundColor: colors.surface, borderRadius: radius.panel, padding: space.l, gap: space.l },
  sectionTitle: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink },
  lead: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 24, color: colors.muted },
  // Wraps so a long clinic name takes the full width and Edit moves below it, instead of the name breaking mid-word.
  cardHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: space.m },
  cardTitle: { flexShrink: 1, gap: space.xs },
  meta: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.m, minHeight: 44 },
  switchLabel: { fontFamily: fonts.medium, fontSize: type.body, color: colors.ink },
  muted: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted, textAlign: "center" },
  notice: { fontFamily: fonts.medium, fontSize: type.small, color: colors.tealText },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
  addButton: { alignSelf: "flex-start" },
  // QM-81: the review banner. Ink text on the light washes keeps AA contrast.
  banner: { borderRadius: radius.panel, padding: space.l, gap: space.s, borderLeftWidth: 4 },
  bannerInfo: { backgroundColor: colors.amberWash, borderLeftColor: colors.amber },
  bannerError: { backgroundColor: colors.roseWash, borderLeftColor: colors.rose },
  bannerTitle: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.ink },
  bannerLine: { fontFamily: fonts.body, fontSize: type.small, lineHeight: 20, color: colors.ink },
});
