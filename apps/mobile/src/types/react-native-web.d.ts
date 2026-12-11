import "react-native";

declare module "react-native" {
  interface ViewProps {
    /**
     * Web only: react-native-web renders it as `aria-atomic`, so a live region announces all of
     * its text when any part changes (QM-141). React Native's types don't list it. Use this, not
     * `aria-atomic`: react-native-web 0.21.4 drops `aria-atomic` (createDOMProps reads the
     * aria-activedescendant value in its place). Native platforms ignore it.
     */
    accessibilityAtomic?: boolean;
  }
}
