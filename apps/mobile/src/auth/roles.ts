import type { Role } from "@qm/shared";

export type HomeTab = "Queue" | "Clinic" | "Insights" | "Profile";

/**
 * Role-specific home navigation tabs from `UX-flow.drawio` (`home-page`).
 */
export function getTabsForRole(role: Role): readonly HomeTab[] {
  if (role === "SERVICE_PROVIDER") {
    return ["Queue", "Clinic", "Insights", "Profile"];
  }
  return ["Queue", "Profile"];
}
