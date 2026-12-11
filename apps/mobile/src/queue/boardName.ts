import { colors, fonts, type } from "../ui/theme";

/**
 * Text props and style for the name on the desk's Now serving / Up next board (QM-54). Plain
 * module (no React Native imports) so the board's text rules can be unit-tested.
 */
export const boardNameProps: { numberOfLines?: number } = { numberOfLines: 1 };

export const boardNameStyle: { fontFamily: string; fontSize: number; lineHeight?: number; color: string } = {
  fontFamily: fonts.semibold,
  fontSize: type.title,
  color: colors.onInk,
};
