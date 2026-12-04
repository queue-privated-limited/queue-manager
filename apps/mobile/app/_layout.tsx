import { Stack } from "expo-router";
import { View } from "react-native";
import { AuthProvider } from "../src/auth/AuthContext";
import { layout } from "../src/ui/layout";

export default function RootLayout() {
  return (
    <AuthProvider>
      <View style={layout.contentColumn}>
        <Stack>
          <Stack.Screen name="index" options={{ title: "Queue Manager" }} />
          <Stack.Screen name="login" options={{ title: "Sign In" }} />
          <Stack.Screen name="register" options={{ title: "Create Account" }} />
          <Stack.Screen
            name="forgot-password"
            options={{ title: "Forgot Password" }}
          />
        </Stack>
      </View>
    </AuthProvider>
  );
}
