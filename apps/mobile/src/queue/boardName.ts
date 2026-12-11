import { colors, fonts, type } from "../ui/theme";

/**
 * Text props and style for the name on the desk's Now serving / Up next board (QM-54). Plain
 * module (no React Native imports) so the board's text rules can be unit-tested. Set the name's
 * text props here, not on the board's <Text>, or the test can't see them.
 *
 * QM-140: no line limit. At 200% text size a one-line limit cut "Meera (demo walk-in)" to
 * "Meera (dem...", so two people whose names start the same couldn't be told apart. The name
 * wraps and shows in full, as in the Live queue rows; at normal size most names still fit on one
 * line, and the board grows only for a long one.
 */
export const boardNameProps: { numberOfLines?: number } = {};

export const boardNameStyle: { fontFamily: string; fontSize: number; lineHeight?: number; color: string } = {
  fontFamily: fonts.semibold,
  fontSize: type.title,
  lineHeight: 26,
  color: colors.onInk,
};
