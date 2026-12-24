import { useEffect, useRef, useState, type ComponentRef } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import {
  IndianMobileSchema,
  PHONE_CODE_LENGTH,
  PHONE_RESEND_COOLDOWN_SECONDS,
  PhoneVerifyCheckRequestSchema,
  type ProfileDto,
} from "@qm/shared";
import { useApi } from "../api/useApi";
import { Button, TextField } from "../ui/components";
import { colors, fonts, space, type } from "../ui/theme";
import { checkFailure, resendLabel, sendLabel, startFailure, verifyStatusText } from "./phoneVerify";

const OFFLINE = "No connection. Check your internet and try again.";

/**
 * Profile's phone change when phone verification is available (QM-214, ADR-008 decision 10): enter
 * the number and get a code, then enter the code. The phone is saved only by a correct code, never
 * by `PATCH /auth/me`. Start always answers the same, so the screen says a code is on its way "if
 * it can receive one", and the resend button waits out the cooldown.
 *
 * States: default (the number, and whether it is verified), loading (Sending... / Checking...),
 * error (beside the field that caused it) and rate limited (the wait, from the API).
 */
export function PhoneVerifyFlow({ profile, onVerified }: { profile: ProfileDto; onVerified: (user: ProfileDto) => void }) {
  const api = useApi();
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState(profile.phone ?? "");
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  // Enter (onSubmitEditing) bypasses a disabled button, so guard against double sends.
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const codeRef = useRef<ComponentRef<typeof TextInput>>(null);

  const secondsLeft = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const counting = secondsLeft > 0;
  // Ticks once a second while the resend button is waiting, and stops when it is free.
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);

  useEffect(() => {
    if (step === "code") codeRef.current?.focus();
  }, [step]);

  async function run(task: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await task();
    } catch {
      setError(OFFLINE);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function sendCode() {
    // Enter in a field bypasses the disabled button: the cooldown holds here too.
    if (counting) return;
    setError(null);
    setSuccess(null);
    const parsed = IndianMobileSchema.safeParse(phone);
    if (!parsed.success) {
      setError("Enter an Indian mobile number.");
      return;
    }
    void run(async () => {
      const res = await api.me.startPhoneVerification({ phone: parsed.data });
      if (!res.ok) {
        setError(startFailure(res));
        return;
      }
      setSentTo(parsed.data);
      setCode("");
      setStep("code");
      setNow(Date.now());
      setResendAt(Date.now() + PHONE_RESEND_COOLDOWN_SECONDS * 1000);
    });
  }

  function checkCode() {
    setError(null);
    const parsed = PhoneVerifyCheckRequestSchema.safeParse({ code: code.trim() });
    if (!parsed.success) {
      setError(`Enter the ${PHONE_CODE_LENGTH}-digit code from the text message.`);
      return;
    }
    void run(async () => {
      const res = await api.me.checkPhoneVerification(parsed.data);
      if (!res.ok) {
        setError(checkFailure(res));
        return;
      }
      onVerified(res.data.user);
      setPhone(res.data.user.phone ?? "");
      setStep("phone");
      setSuccess("Phone number verified.");
    });
  }

  if (step === "code") {
    return (
      <View style={styles.box}>
        <Text style={styles.body} accessibilityLiveRegion="polite">
          We've sent a {PHONE_CODE_LENGTH}-digit code to {sentTo} if it can receive one. If a code doesn't arrive in a
          minute, check the number and try again.
        </Text>
        <TextField
          ref={codeRef}
          label={`${PHONE_CODE_LENGTH}-digit code`}
          value={code}
          onChangeText={(v) => {
            setCode(v);
            setError(null);
          }}
          error={error}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          maxLength={PHONE_CODE_LENGTH}
          returnKeyType="done"
          onSubmitEditing={checkCode}
        />
        <Button label="Verify" loadingLabel="Checking..." loading={busy} onPress={checkCode} />
        <Button
          label={resendLabel(secondsLeft)}
          variant="secondary"
          disabled={busy || counting}
          onPress={sendCode}
        />
        <Button
          label="Change number"
          variant="secondary"
          disabled={busy}
          onPress={() => {
            setStep("phone");
            setError(null);
          }}
        />
      </View>
    );
  }

  const status = verifyStatusText(profile);
  return (
    <View style={styles.box}>
      <TextField
        label="Phone number"
        hint="We text a one-time code to confirm it's yours before we send alerts. Indian mobile numbers only."
        error={error}
        autoComplete="tel"
        keyboardType="phone-pad"
        returnKeyType="done"
        onSubmitEditing={sendCode}
        value={phone}
        onChangeText={(v) => {
          setPhone(v);
          setError(null);
          setSuccess(null);
        }}
      />
      {success ? (
        <Text style={styles.success} accessibilityLiveRegion="polite">
          {success}
        </Text>
      ) : null}
      {status ? <Text style={styles.body}>{status}</Text> : null}
      {/* Back from the code step inside the cooldown: say when a new code can be asked for. */}
      <Button
        label={sendLabel(secondsLeft)}
        loadingLabel="Sending..."
        loading={busy}
        disabled={counting}
        onPress={sendCode}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: space.l },
  body: { fontFamily: fonts.body, fontSize: type.small, lineHeight: 20, color: colors.ink },
  success: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink }, // teal is reserved for live states
});
