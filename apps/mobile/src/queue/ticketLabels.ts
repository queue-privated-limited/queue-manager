/**
 * Accessibility labels for the visitor's ticket controls (QM-77). A visitor can hold tickets at
 * several clinics, so every control on a ticket card names its clinic and token, and the join
 * alerts switch names the clinic it applies to. Each label starts with the control's visible text
 * (WCAG 2.5.3 Label in Name), so voice control still finds it by what it shows.
 *
 * Also the labels that group a number and its words into one screen-reader item (QM-141): the
 * ticket's "people ahead" row and token ring, and the desk's token rows.
 */

import { alertChannelName, type AlertChannel } from "./alertCopy";

interface TicketRef {
  locationName?: string | null;
  tokenNumber: number;
}

/** " at Apollo Andheri, token 12", or ", token 12" when the ticket has no clinic name. */
function ticketPlace({ locationName, tokenNumber }: TicketRef): string {
  const name = locationName?.trim();
  return name ? ` at ${name}, token ${tokenNumber}` : `, token ${tokenNumber}`;
}

/** The ticket's "Leave queue" button, and the confirmation's "Leave queue" button. */
export function leaveQueueLabel(ticket: TicketRef): string {
  return `Leave queue${ticketPlace(ticket)}`;
}

/** The confirmation's "Stay in the queue" button. */
export function stayInQueueLabel(ticket: TicketRef): string {
  return `Stay in the queue${ticketPlace(ticket)}`;
}

/**
 * The ticket's own "Text me when my turn is near" switch (QM-75): it applies to this ticket only.
 * It ends with the one channel alerts use (QM-222).
 */
export function ticketAlertsLabel(ticket: TicketRef, channel: AlertChannel): string {
  return `Text me when my turn is near${ticketPlace(ticket)}, by ${alertChannelName(channel)}`;
}

/**
 * The "Text me when my turn is near" switch. It applies to the next queue the visitor joins, so it
 * names that clinic when it is the only one that can be joined (`moreToLoad` false), and says so
 * plainly when there is a choice. It ends with the one channel alerts use (QM-222).
 */
export function joinAlertsLabel(joinableNames: readonly string[], moreToLoad: boolean, channel: AlertChannel): string {
  const only = joinableNames.length === 1 && !moreToLoad ? joinableNames[0]?.trim() : undefined;
  const scope = only ? `at ${only}` : "for the next clinic I join";
  return `Text me when my turn is near, ${scope}, by ${alertChannelName(channel)}`;
}

/**
 * The visible words after the count in the ticket's "people ahead" row (QM-53): "person ahead of
 * you" for one, "people ahead of you" otherwise, including zero.
 */
export function aheadOfYouText(ahead: number): string {
  return ahead === 1 ? "person ahead of you" : "people ahead of you";
}

/**
 * The "people ahead" row's single screen-reader label, "3 people ahead of you" (QM-141). The row
 * shows the count and the words as two Texts; read separately, TalkBack stopped on the bare "3".
 * The row is the one place the count is read, because it is also the live region that announces
 * changes; the token ring's label leaves the count out (tokenRingLabel).
 */
export function aheadCountLabel(ahead: number): string {
  return `${ahead} ${aheadOfYouText(ahead)}`;
}

/**
 * The token ring's label. It leaves out the count of people ahead, which the row just below reads
 * (aheadCountLabel), so the count isn't heard twice in a row (QM-141).
 */
export function tokenRingLabel({
  tokenNumber,
  aheadNow,
  percent,
}: {
  tokenNumber: number;
  aheadNow: number;
  percent: number;
}): string {
  return aheadNow === 0
    ? `Token ${tokenNumber}. It's your turn or almost your turn.`
    : `Token ${tokenNumber}. ${percent}% of the wait done.`;
}

/**
 * A desk row's single label: "Token 12, Ravi Kumar, Walk-in, 34 yrs, Waiting" (QM-141). Without
 * it TalkBack stopped on the bare token number, then on each Text of the row. The row's buttons
 * stay separate and keep their own labels, which already name the token.
 */
export function tokenRowLabel(tokenNumber: number, parts: readonly (string | null | undefined)[]): string {
  const text = parts.map((part) => part?.trim()).filter((part): part is string => Boolean(part));
  return [`Token ${tokenNumber}`, ...text].join(", ");
}

/** The visible text beside the desk walk-in form's consent switch, naming the one channel (QM-222). */
export function walkInAlertsSwitchText(channel: AlertChannel): string {
  return `Visitor agrees to turn alerts by ${alertChannelName(channel)}`;
}

/**
 * The desk walk-in form's consent switch (QM-133). While the clinic's alerts don't go out yet, the
 * note shown beside the switch is read with it, after the switch's visible text.
 */
export function walkInAlertsLabel(note: string | null, channel: AlertChannel): string {
  const text = walkInAlertsSwitchText(channel);
  return note ? `${text}. ${note}` : text;
}
