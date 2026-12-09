import { useEffect, useSyncExternalStore } from "react";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { View } from "react-native";
import { useFonts } from "expo-font";
// Per-weight imports: the packages' index modules would bundle every weight (~1.5 MB).
import { InstrumentSans_400Regular } from "@expo-google-fonts/instrument-sans/400Regular";
import { InstrumentSans_500Medium } from "@expo-google-fonts/instrument-sans/500Medium";
import { InstrumentSans_600SemiBold } from "@expo-google-fonts/instrument-sans/600SemiBold";
import { updateRequired, wakeServer } from "../src/api/client";
import { ServerWakeBanner } from "../src/api/ServerWakeBanner";
import { UpdateRequiredScreen } from "../src/api/UpdateRequiredScreen";
import { screensBehindProps, showsServerWakeBanner } from "../src/api/updateRequiredModal";
import { AuthProvider } from "../src/auth/AuthContext";
import { colors, fonts } from "../src/ui/theme";
import { StatusBar } from "expo-status-bar";

// Keep the splash up until the brand fonts are ready (QM-52).
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    // This package version has no per-weight subpaths, so require the two files directly.
    BigShouldersDisplay_700Bold: require("@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_700Bold.ttf"),
    BigShouldersDisplay_800ExtraBold: require("@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_800ExtraBold.ttf"),
    InstrumentSans_400Regular,
    InstrumentSans_500Medium,
    InstrumentSans_600SemiBold,
  });
  // If fonts fail to load, carry on with system fonts rather than blocking the app.
  const ready = fontsLoaded || Boolean(fontError);
  // QM-116: the API said this phone app is too old. Never set on web, which sends no version.
  const outdated = useSyncExternalStore(updateRequired.subscribe, updateRequired.get, updateRequired.get);
  const updateChecks = useSyncExternalStore(updateRequired.subscribe, updateRequired.clearedCount, updateRequired.clearedCount);

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  // QM-70: start waking an idle server straight away, before the fonts or a sign-in.
  useEffect(() => wakeServer(), []);

  if (!ready) return null;

  return (
    <AuthProvider>
      {/* Column width is set per page by Screen (720px, or 1120px for staff desks). */}
      <View style={{ flex: 1, backgroundColor: colors.paper }}>
        {/* Under "Update required" the screens are hidden from view, touch and screen readers, so
            the screen is modal (QM-119). Try again remounts them (the key), so they load afresh;
            the sign-in lives in AuthProvider and is kept. */}
        <View key={updateChecks} {...screensBehindProps(outdated !== null)}>
          <Stack
            screenOptions={{
              headerStyle: { backgroundColor: colors.surface },
              headerTintColor: colors.ink,
              headerTitleStyle: { fontFamily: fonts.semibold, color: colors.ink },
              headerShadowVisible: false,
              contentStyle: { backgroundColor: colors.paper },
            }}
          >
            <Stack.Screen name="index" options={{ title: "Queue Manager" }} />
            <Stack.Screen name="login" options={{ title: "Sign in" }} />
            <Stack.Screen name="register" options={{ title: "Create account" }} />
            <Stack.Screen name="forgot-password" options={{ title: "Reset password" }} />
            <Stack.Screen name="reset-password" options={{ title: "New password" }} />
            <Stack.Screen name="verify-email" options={{ title: "Confirm email" }} />
            <Stack.Screen name="privacy" options={{ title: "Privacy policy" }} />
            <Stack.Screen name="delete-account" options={{ title: "Delete account" }} />
          </Stack>
        </View>
        {outdated ? <UpdateRequiredScreen info={outdated} /> : null}
        {showsServerWakeBanner(outdated !== null) ? <ServerWakeBanner /> : null}
        {/* QM-93: the app has one light theme, so the status bar always needs dark icons. Without
            this, a phone in dark mode drew white clock and battery icons on the white header. */}
        <StatusBar style="dark" />
      </View>
    </AuthProvider>
  );
}
