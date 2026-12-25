import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { Platform, StyleSheet, Text, View, type TextInput } from "react-native";
import { PHONE_CODE_LENGTH, PHONE_RESEND_COOLDOWN_SECONDS } from "@qm/shared";
import { resendLabel } from "../profile/phoneVerify";
import { Button, TextField } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import type { DeskController } from "./deskController";
import { operatorIsTyping } from "./useUndoFocus";
import { CODE_SENT_TEXT, NO_CODE, type WalkInCode } from "./walkInCode";

/**
 * QM-215: confirming a walk-in's phone at the desk. The visitor agreed to alerts, so staff send a
 * code, the visitor reads it out, and staff enter it; no alert goes out before that. Shown on the
 * issued-token card for the walk-in just added, and in the queue row of any other that needs it.
 * Skipping it is fine: staff call that visitor by token number.
 */
export function WalkInCodePanel({
  entry,
  code = NO_CODE,
  desk,
  onConfirm,
}: {
  entry: { id: string; tokenNumber: number };
  code?: WalkInCode;
  desk: Pick<DeskController, "sendWalkInCode" | "editWalkInCode">;
  /** Checks the code; the desk also moves focus on, since a confirmed ticket's panel goes. */
  onConfirm: () => void;
}) {
  const { tokenNumber } = entry;
  const [now, setNow] = useState(() => Date.now());
  // `now` is from the press, a little before the answer that set `resendAt`; never show more than the wait.
  const secondsLeft = Math.min(PHONE_RESEND_COOLDOWN_SECONDS, Math.max(0, Math.ceil((code.resendAt - now) / 1000)));
  const counting = secondsLeft > 0;
  // Ticks once a second while the resend button waits, and stops when it is free.
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);

  // The pressed Send code button goes when the code field comes, so focus moves to the field, unless
  // the operator is typing somewhere else by then.
  const codeField = useRef<ComponentRef<typeof TextInput>>(null);
  const pressedSend = useRef(false);
  useEffect(() => {
    if (!code.sent || !pressedSend.current) return;
    pressedSend.current = false;
    if (!operatorIsTyping()) codeField.current?.focus();
  }, [code.sent]);

  /**
   * QM-235: Resend is unavailable while it counts down, so it is disabled, and Android moves keyboard focus
   * off a disabled view, to the first control on the page. Focus moves to the code field instead, as after
   * Send code: the code is what comes next. Only when Resend has focus, which a tap doesn't give it. A layout
   * effect, so it reads focus before Android's own move. The browser keeps its own place in the page.
   */
  const resendFocused = useRef(false);
  useLayoutEffect(() => {
    if (counting && resendFocused.current && Platform.OS === "android" && !operatorIsTyping()) codeField.current?.focus();
  }, [counting]);

  const send = () => {
    pressedSend.current = !code.sent;
    setNow(Date.now());
    void desk.sendWalkInCode(entry);
  };

  return (
    // QM-201: one native view holding its content, so Android's Tab order reads it whole.
    <View style={styles.box} collapsable={false}>
      {code.sent ? (
        <>
          <Text style={styles.text}>{CODE_SENT_TEXT}</Text>
          <TextField
            ref={codeField}
            label={`Code for token ${tokenNumber}`}
            value={code.code}
            onChangeText={(text) => desk.editWalkInCode(entry.id, text)}
            error={code.error}
            keyboardType="number-pad"
            autoComplete="off"
            maxLength={PHONE_CODE_LENGTH}
            returnKeyType="done"
            onSubmitEditing={onConfirm}
          />
          <View style={styles.actions}>
            <Button
              label="Confirm code"
              loadingLabel="Checking..."
              accessibilityLabel={`Confirm code, token ${tokenNumber}`}
              loading={code.busy === "check"}
              disabled={code.busy !== null}
              onPress={onConfirm}
            />
            <Button
              label={resendLabel(secondsLeft)}
              accessibilityLabel={`${resendLabel(secondsLeft)}, token ${tokenNumber}`}
              variant="secondary"
              loading={code.busy === "send"}
              disabled={code.busy !== null || counting}
              onPress={send}
              onFocus={() => (resendFocused.current = true)}
              onBlur={() => (resendFocused.current = false)}
            />
          </View>
        </>
      ) : (
        <>
          {/* QM-227: consent is asked for with how to withdraw it (DPDP); a walk-in may never see the policy. */}
          <Text style={styles.text}>
            Agreed to turn alerts. Confirm their phone with a code to start them. Tell them they can ask the desk to stop
            alerts at any time.
          </Text>
          {code.error ? (
            <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {code.error}
            </Text>
          ) : null}
          <View style={styles.actions}>
            <Button
              label="Send code"
              loadingLabel="Sending..."
              accessibilityLabel={`Send code for alerts, token ${tokenNumber}`}
              variant="secondary"
              loading={code.busy === "send"}
              onPress={send}
            />
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: space.s, padding: space.m, borderRadius: radius.row, backgroundColor: colors.paper, alignSelf: "stretch" },
  text: { fontFamily: fonts.body, fontSize: type.small, lineHeight: 20, color: colors.ink },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space.s },
});
