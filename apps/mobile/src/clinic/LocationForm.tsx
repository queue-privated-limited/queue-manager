import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ServiceLocationDto } from "@qm/shared";
import { useAuth } from "../auth/AuthContext";
import { readApiErrorMessage } from "../ui/apiError";
import { Button, TextField } from "../ui/components";
import { colors, fonts, space, type } from "../ui/theme";
import { buildLocationRequest, emptyLocationForm, locationFormFrom, type LocationField } from "./clinicForms";
import { withoutFieldError } from "../ui/formErrors";

/** The device's IANA time zone; when it can't be read the API's default applies. */
function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** Create a location, or edit one when `location` is given (QM-67). */
export function LocationForm({
  location,
  onSaved,
  onCancel,
}: {
  location?: ServiceLocationDto;
  onSaved: (location: ServiceLocationDto, created: boolean) => void;
  onCancel?: () => void;
}) {
  const { authFetch } = useAuth();
  const [form, setForm] = useState(location ? locationFormFrom(location) : emptyLocationForm);
  const [errors, setErrors] = useState<Partial<Record<LocationField | "_form", string>>>({});
  const [saving, setSaving] = useState(false);
  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double submits.
  const inFlight = useRef(false);
  const timezone = location ? location.timezone : deviceTimeZone();

  async function handleSubmit() {
    if (inFlight.current) return;
    const request = buildLocationRequest(form, location ? { mode: "update" } : { mode: "create", timezone });
    if (!request.ok) {
      setErrors(request.errors);
      return;
    }
    setErrors({});
    inFlight.current = true;
    setSaving(true);
    try {
      const res = await authFetch(location ? `/locations/${encodeURIComponent(location.id)}` : `/locations`, {
        method: location ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request.body),
      });
      if (!res.ok) {
        setErrors({ _form: await readApiErrorMessage(res, "Couldn't save the location. Try again.") });
        return;
      }
      const data = (await res.json()) as { location: ServiceLocationDto };
      onSaved(data.location, !location);
    } catch {
      setErrors({ _form: "No connection. Check your internet and try again." });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <View style={styles.form}>
      <TextField
        label="Location name"
        hint="What visitors see, such as the clinic or counter name."
        value={form.name}
        onChangeText={(name) => {
          setForm((f) => ({ ...f, name }));
          setErrors((e) => withoutFieldError(e, "name"));
        }}
        error={errors.name}
        maxLength={120}
        autoCapitalize="words"
      />
      <TextField
        label="Address (optional)"
        value={form.address}
        onChangeText={(address) => {
          setForm((f) => ({ ...f, address }));
          setErrors((e) => withoutFieldError(e, "address"));
        }}
        error={errors.address}
        maxLength={255}
      />
      <TextField
        label="Send the turn alert when this many are ahead"
        hint="From 1 to 20. Visitors who asked for alerts get one when they are this close."
        value={form.notifyThresholdText}
        onChangeText={(notifyThresholdText) => {
          setForm((f) => ({ ...f, notifyThresholdText }));
          setErrors((e) => withoutFieldError(e, "notifyThreshold"));
        }}
        error={errors.notifyThreshold}
        keyboardType="number-pad"
        inputMode="numeric"
        maxLength={2}
        onSubmitEditing={() => void handleSubmit()}
      />
      {timezone ? (
        <Text style={styles.hint}>
          {location ? `Time zone: ${timezone}.` : `Time zone: ${timezone}, from this device.`} The queue day starts at 4 am.
        </Text>
      ) : null}
      {errors._form ? (
        <Text style={styles.error} accessibilityRole="alert">
          {errors._form}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button
          label={location ? "Save changes" : "Add location"}
          loadingLabel="Saving..."
          loading={saving}
          onPress={() => void handleSubmit()}
        />
        {onCancel ? <Button label="Cancel" variant="secondary" disabled={saving} onPress={onCancel} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: space.l },
  hint: { fontFamily: fonts.body, fontSize: type.caption, color: colors.muted },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space.m },
});
