import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import type { InviteOperatorRequest, InviteOperatorResponse, OperatorDto, ServiceLocationDto } from "@qm/shared";
import { useAuth } from "../auth/AuthContext";
import { readApiErrorMessage } from "../ui/apiError";
import { Button, TextField } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { useAnnouncer } from "../ui/useAnnouncer";
import {
  buildInviteRequest,
  canResendInvite,
  emptyInviteForm,
  inviteOutcomeMessage,
  operatorStatusText,
  withOperator,
  type InviteField,
} from "./operators";
import { withoutFieldError } from "../ui/formErrors";

const NO_CONNECTION = "No connection. Check your internet and try again.";
/** sendInvite's answer to a repeat tap: nothing was sent and nothing should change on screen. */
const IGNORED = "ignored";

/**
 * The operators of one location, in the provider's Clinic tab (QM-67): who can run the queue,
 * whose invite is still waiting, inviting by email and removing. An invited operator sets their
 * own password from an emailed link, so no password is ever typed or shown here.
 */
export function OperatorsSection({ location }: { location: ServiceLocationDto }) {
  const { authFetch } = useAuth();
  const [operators, setOperators] = useState<OperatorDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [form, setForm] = useState(emptyInviteForm);
  const [formErrors, setFormErrors] = useState<Partial<Record<InviteField | "_form", string>>>({});
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  // What is being sent: "invite" for the form, or the operator's id for a row action.
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  // The outcome of the last invite or removal; `warn` when it needs the owner to do something.
  const [notice, setNotice] = useState<{ text: string; warn: boolean } | null>(null);
  const { announce, region } = useAnnouncer("polite");
  // Enter (onSubmitEditing) and double taps must not send two requests.
  const inFlight = useRef(false);
  const operatorsPath = `/locations/${encodeURIComponent(location.id)}/operators`;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await authFetch(operatorsPath);
      if (!res.ok) {
        setLoadError(await readApiErrorMessage(res, "Couldn't load the operators. Try again."));
        return;
      }
      const data = (await res.json()) as { operators: OperatorDto[] };
      setOperators(data.operators ?? []);
    } catch {
      setLoadError(NO_CONNECTION);
    } finally {
      setLoading(false);
    }
  }, [authFetch, operatorsPath]);

  useEffect(() => {
    void load();
  }, [load]);

  function say(text: string, warn = false) {
    setNotice({ text, warn });
    announce(text);
  }

  /**
   * Sends an invite (new, or a fresh link for someone listed). Returns null when the invite went
   * through, the error to show when it didn't, and "ignored" for a repeat tap while one is in flight.
   */
  async function sendInvite(body: InviteOperatorRequest, busyKey: string): Promise<string | null> {
    if (inFlight.current) return IGNORED;
    inFlight.current = true;
    setBusy(busyKey);
    setNotice(null);
    setRowError(null);
    try {
      const res = await authFetch(`/auth/invite-operator`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) return await readApiErrorMessage(res, "Couldn't send the invite. Try again.");
      const data = (await res.json()) as InviteOperatorResponse;
      setOperators((list) => withOperator(list, data.operator));
      say(inviteOutcomeMessage(data.outcome, data.operator), data.outcome === "INVITE_NOT_SENT");
      return null;
    } catch {
      return NO_CONNECTION;
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  async function handleInvite() {
    const request = buildInviteRequest(location.id, form);
    if (!request.ok) {
      setFormErrors(request.errors);
      return;
    }
    setFormErrors({});
    const error = await sendInvite(request.body, "invite");
    if (error === IGNORED) return;
    if (error) {
      setFormErrors({ _form: error });
      return;
    }
    setForm(emptyInviteForm);
    setInviting(false);
  }

  async function handleResend(operator: OperatorDto) {
    const error = await sendInvite({ locationId: location.id, name: operator.name, email: operator.email }, operator.id);
    if (error && error !== IGNORED) setRowError({ id: operator.id, message: error });
  }

  async function handleRemove(operator: OperatorDto) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(operator.id);
    setNotice(null);
    setRowError(null);
    try {
      const res = await authFetch(`${operatorsPath}/${encodeURIComponent(operator.id)}`, { method: "DELETE" });
      // 404: someone already removed them, which is what was asked for.
      if (!res.ok && res.status !== 404) {
        setRowError({ id: operator.id, message: await readApiErrorMessage(res, "Couldn't remove them. Try again.") });
        return;
      }
      setOperators((list) => list.filter((o) => o.id !== operator.id));
      setConfirmingId(null);
      say(`${operator.name} was removed and signed out. They can no longer run this queue.`);
    } catch {
      setRowError({ id: operator.id, message: NO_CONNECTION });
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  return (
    <View style={styles.box}>
      {region}
      <Text style={styles.title} accessibilityRole="header">
        Operators
      </Text>

      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator color={colors.ink} />
          <Text style={styles.muted}>Loading operators...</Text>
        </View>
      ) : loadError ? (
        <>
          <Text style={styles.error} accessibilityRole="alert">
            {loadError}
          </Text>
          <Button
            label="Try again"
            accessibilityLabel={`Try loading the operators of ${location.name} again`}
            variant="secondary"
            style={styles.start}
            onPress={() => void load()}
          />
        </>
      ) : (
        <>
          {operators.length === 0 ? (
            <Text style={styles.muted}>
              No operators yet. You can run this queue yourself from the Queue tab. To hand the desk to someone else,
              invite them by email: they get a link to set their own password, then sign in and run this queue.
            </Text>
          ) : (
            operators.map((operator) => {
              const statusText = operatorStatusText(operator.status);
              const confirming = confirmingId === operator.id;
              return (
                <View key={operator.id} style={styles.row}>
                  <View style={styles.rowHeader}>
                    <View style={styles.who}>
                      <Text style={styles.name}>{operator.name}</Text>
                      <Text style={styles.muted}>{operator.email}</Text>
                      {statusText ? <Text style={styles.pending}>{statusText}</Text> : null}
                    </View>
                    {!confirming ? (
                      <View style={styles.actions}>
                        {canResendInvite(operator.status) ? (
                          <Button
                            label="Send new link"
                            loadingLabel="Sending..."
                            accessibilityLabel={`Send a new invite link to ${operator.name}`}
                            variant="secondary"
                            loading={busy === operator.id}
                            disabled={busy !== null}
                            onPress={() => void handleResend(operator)}
                          />
                        ) : null}
                        <Button
                          label="Remove"
                          accessibilityLabel={`Remove ${operator.name} from ${location.name}`}
                          variant="secondary"
                          disabled={busy !== null}
                          onPress={() => {
                            setConfirmingId(operator.id);
                            setRowError(null);
                          }}
                        />
                      </View>
                    ) : null}
                  </View>

                  {confirming ? (
                    <View style={styles.confirm}>
                      <Text style={styles.confirmText} accessibilityRole="alert">
                        Remove {operator.name} from {location.name}? They are signed out on every device and can no
                        longer see or run this queue. You can invite them again later.
                      </Text>
                      <View style={styles.actions}>
                        <Button
                          label="Remove"
                          loadingLabel="Removing..."
                          accessibilityLabel={`Remove ${operator.name}`}
                          variant="danger"
                          loading={busy === operator.id}
                          onPress={() => void handleRemove(operator)}
                        />
                        <Button
                          label="Keep"
                          accessibilityLabel={`Keep ${operator.name}`}
                          variant="secondary"
                          disabled={busy !== null}
                          onPress={() => setConfirmingId(null)}
                        />
                      </View>
                    </View>
                  ) : null}

                  {rowError?.id === operator.id ? (
                    <Text style={styles.error} accessibilityRole="alert">
                      {rowError.message}
                    </Text>
                  ) : null}
                </View>
              );
            })
          )}

          {notice ? <Text style={[styles.notice, notice.warn && styles.noticeWarn]}>{notice.text}</Text> : null}

          {inviting ? (
            <View style={styles.form}>
              <TextField
                label="Operator's name"
                value={form.name}
                onChangeText={(name) => {
                  setForm((f) => ({ ...f, name }));
                  setFormErrors((e) => withoutFieldError(e, "name"));
                }}
                error={formErrors.name}
                maxLength={120}
                autoCapitalize="words"
              />
              <TextField
                label="Operator's email"
                hint="We email them a link to set their own password. It works once and expires in 72 hours; an invite not used by then is cancelled."
                value={form.email}
                onChangeText={(email) => {
                  setForm((f) => ({ ...f, email }));
                  setFormErrors((e) => withoutFieldError(e, "email"));
                }}
                error={formErrors.email}
                keyboardType="email-address"
                inputMode="email"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                onSubmitEditing={() => void handleInvite()}
              />
              {formErrors._form ? (
                <Text style={styles.error} accessibilityRole="alert">
                  {formErrors._form}
                </Text>
              ) : null}
              <View style={styles.actions}>
                <Button
                  label="Send invite"
                  loadingLabel="Sending..."
                  loading={busy === "invite"}
                  disabled={busy !== null}
                  onPress={() => void handleInvite()}
                />
                <Button
                  label="Cancel"
                  variant="secondary"
                  disabled={busy === "invite"}
                  onPress={() => {
                    setInviting(false);
                    setFormErrors({});
                  }}
                />
              </View>
            </View>
          ) : (
            <Button
              label="Invite an operator"
              accessibilityLabel={`Invite an operator to ${location.name}`}
              variant="secondary"
              style={styles.start}
              onPress={() => {
                setInviting(true);
                setNotice(null);
              }}
            />
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: space.m, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: space.l },
  title: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.ink },
  loading: { flexDirection: "row", alignItems: "center", gap: space.m },
  row: { gap: space.m },
  rowHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: space.m },
  who: { flexShrink: 1, gap: space.xs },
  name: { fontFamily: fonts.medium, fontSize: type.body, color: colors.ink },
  muted: { fontFamily: fonts.body, fontSize: type.small, lineHeight: 20, color: colors.muted },
  pending: { fontFamily: fonts.medium, fontSize: type.small, color: colors.amber },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space.m },
  confirm: { gap: space.m, backgroundColor: colors.roseWash, borderRadius: radius.row, padding: space.l },
  confirmText: { fontFamily: fonts.body, fontSize: type.small, lineHeight: 20, color: colors.ink },
  form: { gap: space.l },
  notice: { fontFamily: fonts.medium, fontSize: type.small, color: colors.tealText },
  noticeWarn: { color: colors.amber },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
  start: { alignSelf: "flex-start" },
});
