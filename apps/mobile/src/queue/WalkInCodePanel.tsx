import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { PHONE_CODE_LENGTH, PHONE_RESEND_COOLDOWN_SECONDS } from "@qm/shared";
import { resendLabel } from "../profile/phoneVerify";
import { Button, TextField } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import type { DeskController } from "./deskController";
import { NO_CODE, type WalkInCode } from "./walkInCode";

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
}: {
  entry: { id: string; tokenNumber: number };
  code?: WalkInCode;
  desk: Pick<DeskController, "sendWalkInCode" | "checkWalkInCode" | "editWalkInCode">;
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

  const send = () => {
    setNow(Date.now());
    void desk.sendWalkInCode(entry);
  };

  return (
    // QM-201: one native view holding its content, so Android's Tab order reads it whole.
    <View style={styles.box} collapsable={false}>
      {code.sent ? (
        <>
          <Text style={styles.text} accessibilityLiveRegion="polite">
            {`We've sent a ${PHONE_CODE_LENGTH}-digit code to the visitor's phone if it can receive one. Ask them to read it out.`}
          </Text>
          <TextField
            label={`Code for token ${tokenNumber}`}
            value={code.code}
            onChangeText={(text) => desk.editWalkInCode(entry.id, text)}
            error={code.error}
            keyboardType="number-pad"
            autoComplete="off"
            maxLength={PHONE_CODE_LENGTH}
            returnKeyType="done"
            onSubmitEditing={() => void desk.checkWalkInCode(entry)}
          />
          <View style={styles.actions}>
            <Button
              label="Confirm code"
              loadingLabel="Checking..."
              accessibilityLabel={`Confirm code, token ${tokenNumber}`}
              loading={code.busy === "check"}
              disabled={code.busy !== null}
              onPress={() => void desk.checkWalkInCode(entry)}
            />
            <Button
              label={resendLabel(secondsLeft)}
              accessibilityLabel={`${resendLabel(secondsLeft)}, token ${tokenNumber}`}
              variant="secondary"
              loading={code.busy === "send"}
              disabled={code.busy !== null || counting}
              onPress={send}
            />
          </View>
        </>
      ) : (
        <>
          <Text style={styles.text}>Agreed to turn alerts. Confirm their phone with a code to start them.</Text>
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
