import { StyleSheet } from "react-native";

/** Readable column width on wide (web/tablet) screens; see docs/01-product/Web-UX-Spec.md. */
export const CONTENT_MAX_WIDTH = 720;
/** Narrower cap for single-column forms (login, register, forgot password). */
export const FORM_MAX_WIDTH = 420;
/** Wider column for staff desks: room for two columns on desktop (QM-54). */
export const WIDE_MAX_WIDTH = 1120;

export const layout = StyleSheet.create({
  /** Centers a full-height column, capped at CONTENT_MAX_WIDTH. */
  contentColumn: {
    flex: 1,
    width: "100%",
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: "center",
  },
  /** Caps a form at FORM_MAX_WIDTH while filling narrow screens. */
  formColumn: {
    width: "100%",
    maxWidth: FORM_MAX_WIDTH,
    alignSelf: "center",
  },
});
