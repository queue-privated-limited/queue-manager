interface AuthRouter {
  canDismiss(): boolean;
  dismissAll(): void;
  replace(href: "/"): void;
}

/**
 * Leaves exactly one Home screen after sign-in or registration (QM-48).
 * `router.replace("/")` alone left the original Home under the new one ([Home, Home]); on web
 * both stayed mounted, doubling queue loads and live streams and showing a Back arrow on Home.
 */
export function goHomeAfterAuth(router: AuthRouter): void {
  if (router.canDismiss()) {
    router.dismissAll(); // auth screen was pushed over Home: go back to that Home
  } else {
    router.replace("/"); // auth screen opened directly (deep link / refresh): it becomes Home
  }
}
