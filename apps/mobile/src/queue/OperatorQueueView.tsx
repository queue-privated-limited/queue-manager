import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { bringBackPlacement, isWaitingStatus, type Gender } from "@qm/shared";
import { useAuth } from "../auth/AuthContext";
import { walkInAlertsNote } from "../clinic/reviewBanner";
import {
  Button,
  Chip,
  DarkSurface,
  FocusGroup,
  FocusPressable,
  FocusWithin,
  Numeral,
  StatusPill,
  SwitchRow,
  TextField,
  useRevealInScreen,
} from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { statusPill } from "../ui/statusPill";
import { walkInPhoneHint } from "./alertCopy";
import { tokenRowLabel, walkInAlertsLabel, walkInAlertsSwitchText } from "./ticketLabels";
import { LiveSyncBanner } from "./LiveSyncBanner";
import { QueueDayControls } from "./QueueDayControls";
import { boardEntry } from "./boardEntry";
import { boardNameProps, boardNameStyle } from "./boardName";
import { revealUndoNow, undoSlot } from "./deskUndo";
import { useAnnouncer } from "../ui/useAnnouncer";
import { browserChime, browserStorage, readFlag, SHORTCUTS_OFF_KEY, writeFlag } from "./chime";
import { isTypingTarget, type DeskShortcut } from "./deskShortcuts";
import { useChimeUnlock, useDeskShortcuts } from "./useDeskShortcuts";
import { ShortcutHelp } from "./ShortcutHelp";
import {
  accessLostNote as accessLostNoteOf,
  deskLoadErrorShown,
  deskQueueState,
  issuedElsewhereText as issuedElsewhereTextOf,
  type UndoOffer,
} from "./deskController";
import { useDeskController } from "./useDeskController";
import { operatorIsTyping, useUndoFocus } from "./useUndoFocus";
import { WalkInCodePanel } from "./WalkInCodePanel";
import { needsWalkInCode } from "./walkInCode";

const GENDERS: Gender[] = ["MALE", "FEMALE", "OTHER"];

/**
 * Staff desk (QM-54): Now serving board, live queue rows, walk-in intake (two columns ≥900px). What
 * the desk does lives in its controller (QM-191, deskController); this screen renders its state.
 */
export function OperatorQueueView({ onSetUpClinic }: { onSetUpClinic?: () => void }) {
  const { user } = useAuth();
  const wide = useWindowDimensions().width >= 900;
  const { announce, region: announcer } = useAnnouncer("polite");
  // QM-73: keyboard shortcuts and a chime when a visitor joins, both web only.
  const isWeb = Platform.OS === "web";
  const [chime] = useState(() => (isWeb ? browserChime() : null));
  useChimeUnlock(chime);
  const { desk, state, liveStatus } = useDeskController({ announce, chime });
  const {
    loading,
    locations,
    reviewStatus,
    smsAlerts,
    alertChannel,
    selectedLocationId,
    entries,
    missed,
    queueLoaded,
    queueError,
    refreshing,
    callingNext,
    updatingEntryId,
    notesByEntryId,
    undo,
    confirmRemoveId,
    error,
    walkIn,
    submitting,
    duplicatePhone,
    intakeError,
    issued,
    walkInCodes,
    alertsOff,
  } = state;

  const undoBarRef = useRef<ComponentRef<typeof View>>(null);
  const reveal = useRevealInScreen();
  /**
   * QM-95: the offer the bar has been scrolled into view for after its own action settled. Until
   * then (the action's refresh may still move the bar) every layout reveals it; after that, live
   * refreshes that only move the bar do not pull the screen back (see revealUndoNow).
   */
  const revealedUndo = useRef<UndoOffer | null>(null);
  const undoSettling = undo !== null && updatingEntryId === undo.entryId;
  const revealUndoBar = () => {
    if (!undo || !revealUndoNow(undoSettling, revealedUndo.current === undo)) return;
    if (!undoSettling) revealedUndo.current = undo;
    reveal(undoBarRef.current);
  };
  // Once the action's refresh is in, the bar is where it will stay: show it there once more.
  useEffect(() => {
    revealUndoBar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undo, undoSettling]);

  // QM-210: keyboard focus moves to Undo after a keyed desk action, and back to the list after it.
  const { focusTarget, holdFocus, onQueueFocusChange, hideRing, rowFocus, tryAgainFocus, deskTouches, undoButton } = useUndoFocus({
    undo,
    entries,
    updatingEntryId,
    shown: !loading && locations.length > 0,
  });

  const [chimeOn, setChimeOn] = useState(() => !(chime?.muted ?? true));
  const [shortcutsOn, setShortcutsOn] = useState(() => !readFlag(browserStorage(), SHORTCUTS_OFF_KEY));
  const [helpOpen, setHelpOpen] = useState(false);
  // QM-235: Try again stays itself while the locations reload. The controller clears the error first, and a
  // provider's focused button would become Set up your clinic, for a second Enter to press.
  const [retrying, setRetrying] = useState(false);
  async function retryLocations() {
    if (retrying) return;
    setRetrying(true);
    await desk.loadLocations();
    setRetrying(false);
  }
  const helpButton = useRef<ComponentRef<typeof Pressable>>(null);
  const nameField = useRef<ComponentRef<typeof TextInput>>(null);

  const accessLostNote = accessLostNoteOf(state);
  const issuedElsewhereText = issuedElsewhereTextOf(state);

  // QM-215: on the web, the token whose Start button takes focus once its code panel is gone.
  // For one render only (the button takes focus in its own effect, before this one), so a Start that
  // comes back later doesn't take focus again.
  const [confirmedId, setConfirmedId] = useState<string | null>(null);
  useEffect(() => {
    if (confirmedId) setConfirmedId(null);
  }, [confirmedId]);
  /**
   * Confirms a walk-in's code. Its panel then goes with the focused button or field, so on the web
   * focus moves to the form for the next walk-in, or to the row's Start, unless the operator is
   * already typing. Android shows a focus ring for that even after a tap, so it is left alone there.
   */
  async function confirmCode(entry: { id: string; tokenNumber: number }, onIssuedCard: boolean) {
    if (!(await desk.checkWalkInCode(entry)) || !isWeb || operatorIsTyping()) return;
    if (onIssuedCard) nameField.current?.focus();
    else setConfirmedId(entry.id);
  }

  /**
   * QM-227: turns a walk-in's alerts off. Its buttons then go, so focus moves to the row's first
   * action. After a failure it goes back to the confirm button, which lost it while disabled. Not on
   * Android, where the button keeps focus while it is there, and the row gets it after (QM-210).
   */
  async function turnOffAlerts(entry: { id: string; tokenNumber: number }) {
    const moveFocus = holdFocus();
    await desk.turnOffAlerts(entry);
    if (Platform.OS === "android") return;
    const now = desk.getState();
    if (now.selectedLocationId !== selectedLocationId) return;
    if (now.alertsOff && now.alertsOff.entryId !== entry.id) return; // the operator has moved on to another row
    if (now.alertsOff) moveFocus({ to: "confirmAlertsOff", entryId: entry.id });
    else moveFocus(now.entries.some((e) => e.id === entry.id) ? { to: "row", entryId: entry.id } : { to: "refresh" });
  }

  /** A row's action: Start, Complete, No-show, Remove or Bring back. An Undo offer takes focus if it was keyed. */
  const setStatus: typeof desk.setStatus = (...action) => {
    holdFocus();
    return desk.setStatus(...action);
  };

  /** The alerts question closed unanswered: focus goes back to the button that asked it. */
  function keepAlerts(entryId: string) {
    if (alertsOff?.busy) return;
    const moveFocus = holdFocus();
    desk.keepAlerts();
    moveFocus({ to: "alertsOff", entryId });
  }

  /** Focus goes back to the button that opened the list, unless the operator is typing in a field. */
  function closeHelp(returnFocus = true) {
    setHelpOpen(false);
    if (returnFocus) helpButton.current?.focus();
  }

  function setChime(on: boolean) {
    chime?.setMuted(!on);
    setChimeOn(on);
    announce(on ? "New-arrival chime on." : "New-arrival chime off.");
  }

  function setShortcuts(on: boolean) {
    writeFlag(browserStorage(), SHORTCUTS_OFF_KEY, !on);
    setShortcutsOn(on);
  }

  /**
   * QM-73: a key does what its button does, and nothing where the button is missing or busy (the
   * controller decides for the keys that act on the queue). Returns false only for an Esc with
   * nothing to close, so the browser still gets it.
   */
  function handleShortcut(shortcut: DeskShortcut, target: unknown): boolean {
    switch (shortcut) {
      case "escape":
        if (helpOpen) closeHelp(!isTypingTarget(target));
        else if (confirmRemoveId) desk.keepEntry();
        else if (alertsOff) keepAlerts(alertsOff.entryId);
        else return false;
        return true;
      case "toggleHelp":
        if (helpOpen) closeHelp();
        else setHelpOpen(true);
        return true;
      case "toggleChime":
        if (chime) setChime(!chimeOn);
        return true;
      case "walkIn":
        nameField.current?.focus();
        return true;
      default:
        desk.shortcut(shortcut);
        return true;
    }
  }
  useDeskShortcuts(isWeb && shortcutsOn && !loading && locations.length > 0, handleShortcut);

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.ink} />
        <Text style={styles.muted}>Loading the desk...</Text>
      </View>
    );
  }

  const queueState = deskQueueState(state);

  // QM-67: a provider with no location yet sets one up in the Clinic tab; there is no one to ask.
  if (locations.length === 0 && !error && !retrying && user?.role === "SERVICE_PROVIDER") {
    return (
      // QM-235: this can take Try again's place, and React then keeps the button, focus included, so both are
      // wrapped alike.
      <FocusWithin {...tryAgainFocus}>
        <View style={styles.center}>
          <Text style={styles.muted}>You have no locations yet. Add your first one to start a queue.</Text>
          {onSetUpClinic ? <Button label="Set up your clinic" onPress={onSetUpClinic} /> : null}
        </View>
      </FocusWithin>
    );
  }

  if (locations.length === 0) {
    return (
      <FocusWithin {...tryAgainFocus}>
        <View style={styles.center}>
          <Text style={error ? styles.error : styles.muted} accessibilityRole={!retrying && (error || accessLostNote) ? "alert" : undefined}>
            {retrying ? "Loading the desk..." : error ?? accessLostNote ?? "No service locations are assigned to your account yet. Ask your provider to add you."}
          </Text>
          <Button label="Try again" variant="secondary" onPress={() => void retryLocations()} />
        </View>
      </FocusWithin>
    );
  }

  // QM-133: alerts don't go out until the clinic is approved, so the consent switch says so. Nor can
  // desk codes (QM-215), so they aren't offered.
  const alertsNote = walkInAlertsNote(reviewStatus);
  const { entry: shown, serving } = boardEntry(entries);
  const waitingCount = entries.filter((e) => isWaitingStatus(e.status)).length;
  const selectedLocation = locations.find((l) => l.id === selectedLocationId);

  const board = (
    <View style={styles.board} accessibilityRole="summary">
      <DarkSurface>
        <View style={styles.boardMain}>
          <Text style={styles.boardLabel}>{serving ? "Now serving" : "Up next"}</Text>
          {shown ? (
            <>
              <Numeral size={type.display.m} color={colors.onInk}>
                {shown.tokenNumber}
              </Numeral>
              <Text style={styles.boardName} {...boardNameProps}>
                {shown.patientName}
              </Text>
            </>
          ) : (
            <Text style={styles.boardName}>{queueState === "error" ? "Queue unavailable" : queueState === "loading" ? "Loading..." : "No one waiting"}</Text>
          )}
        </View>
        {/* Right-aligned beside the token on wide screens; left-aligned when the board stacks. */}
        <View style={[styles.boardSide, { alignItems: wide ? "flex-end" : "flex-start" }]}>
          <Text style={styles.boardLabel} accessibilityLiveRegion="polite">
            {queueLoaded ? `${waitingCount} waiting` : " "}
          </Text>
          <Button
            label="Call next"
            loadingLabel="Calling..."
            variant="secondary"
            loading={callingNext}
            onPress={() => void desk.callNext()}
          />
        </View>
      </DarkSurface>
    </View>
  );

  // QM-95: Undo shows where the action was taken (in the row's place in the list), not above a
  // list that may be scrolled out of view, and scrolls into view if it still isn't visible.
  const undoAt = undo ? undoSlot(entries.map((e) => e.id), undo.entryId, undo.anchor) : -1;
  const undoBar = undo ? (
    <View
      key="undo"
      ref={undoBarRef}
      onLayout={revealUndoBar}
      style={[styles.undoBar, queueState === "list" && styles.undoBarInList]}
      collapsable={false} // QM-201: see the list below
    >
      <DarkSurface>
        <Text style={styles.undoText}>{undo.message}</Text>
        <Button
          label="Undo"
          accessibilityLabel={`Undo: ${undo.message}`}
          variant="secondary"
          loading={updatingEntryId === undo.entryId}
          onPress={() => {
            holdFocus();
            void desk.undo(undo);
          }}
          {...undoButton}
        />
      </DarkSurface>
    </View>
  ) : null;

  const queue = (
    // QM-204: one native view holding the queue section. A View that only lays out is flattened, so its
    // content was mounted beside the walk-in panel; side by side, the tall panel overlaps it all, and
    // Android's Tab order read the panel and the column as one row by left edge, the list before Refresh.
    <View style={[styles.column, wide && styles.columnWide]} collapsable={false}>
      <View style={styles.queueHeader}>
        <Text
          style={styles.sectionTitle}
          accessibilityRole="header"
          accessibilityLabel={queueLoaded ? `Live queue, ${entries.length} active` : "Live queue, loading"}
        >
          Live queue
        </Text>
        <View style={styles.headerActions}>
          {isWeb ? (
            <FocusPressable
              ref={helpButton}
              onPress={() => (helpOpen ? closeHelp() : setHelpOpen(true))}
              accessibilityRole="button"
              aria-expanded={helpOpen}
              style={({ pressed }) => [styles.textButton, pressed && styles.textButtonPressed]}
            >
              <Text style={styles.textButtonLabel}>Keyboard shortcuts (?)</Text>
            </FocusPressable>
          ) : null}
          <Button
            label="Refresh"
            loadingLabel="Refreshing..."
            variant="secondary"
            loading={refreshing}
            onPress={() => void desk.refresh()}
            takeFocus={focusTarget?.to === "refresh"}
          />
        </View>
      </View>

      {helpOpen ? (
        <ShortcutHelp
          shortcutsOn={shortcutsOn}
          onShortcutsOnChange={setShortcuts}
          chimeOn={chimeOn}
          onChimeOnChange={setChime}
          onClose={() => closeHelp()}
        />
      ) : null}

      {queueError && queueLoaded ? (
        <Text style={styles.error} accessibilityRole="alert">
          {queueError} Showing the last loaded queue.
        </Text>
      ) : null}

      {/* While the queue is loading or couldn't load, the bar heads the section. */}
      {queueState === "loading" || queueState === "error" ? undoBar : null}

      {queueState === "loading" ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.ink} />
          <Text style={styles.muted}>Loading the live queue...</Text>
        </View>
      ) : queueState === "error" ? (
        <View style={styles.center}>
          <Text style={styles.error} accessibilityRole="alert">
            {queueError}
          </Text>
          <FocusWithin {...tryAgainFocus}>
            <Button label="Try again" variant="secondary" onPress={() => void desk.refresh()} />
          </FocusWithin>
        </View>
      ) : (
        // QM-210: the empty queue shares the list's View, so when the last row leaves, the Undo bar stays the
        // same view and keeps keyboard focus. Moved to another parent, it would be made anew without it.
        //
        // QM-201: collapsable={false} keeps the list, each row and each box in it one native view holding
        // its content. A View that only paints is mounted beside its children, and Android's Tab order then
        // read the whole list as one row, left to right: every row's first button, then the tokens, then
        // every row's next button.
        <View style={queueState === "empty" ? styles.emptyQueue : styles.list} collapsable={false}>
          {queueState === "empty"
            ? [undoBar, <Text key="empty" style={styles.muted}>No one is in the queue. Add a walk-in to start.</Text>]
            : entries.flatMap((entry, i) => {
            const isUpdating = updatingEntryId === entry.id;
            // QM-210: the row's first action (Start or Complete) takes focus back from a gone Undo bar.
            const takesFocus = focusTarget?.to === "row" && focusTarget.entryId === entry.id;
            const details = [
              entry.entryType === "WALK_IN" ? "Walk-in" : "Online",
              entry.phoneConfirmed ? "alerts on" : null, // QM-215: only a walk-in has phoneConfirmed
              entry.gender ? GENDER_LABELS[entry.gender] : null,
              entry.age !== null && entry.age !== undefined ? `${entry.age} yrs` : null,
            ]
              .filter(Boolean)
              .join(", ");
            return [
              // QM-95: the Undo bar sits as a keyed sibling just above the row at its slot.
              ...(undoAt === i ? [undoBar] : []),
              <DeskRow key={entry.id} first={i === 0} focus={rowFocus(entry.id)}>
                {/* One screen-reader item, not the bare token number then each Text (QM-141). */}
                <FocusGroup
                  style={styles.rowTop}
                  accessibilityLabel={tokenRowLabel(entry.tokenNumber, [
                    entry.patientName,
                    details,
                    statusPill(entry.status).label,
                  ])}
                >
                  <Numeral size={36} style={styles.rowToken}>
                    {entry.tokenNumber}
                  </Numeral>
                  {/* The pill sits under the name, not beside it: beside it, a long name on a phone was squeezed
                      into a narrow column and broke mid-word (QM-99). */}
                  <View style={styles.rowText}>
                    <Text style={styles.rowName}>{entry.patientName}</Text>
                    <View style={styles.rowMetaLine}>
                      <Text style={styles.rowMeta}>{details}</Text>
                      <StatusPill status={entry.status} />
                    </View>
                  </View>
                </FocusGroup>
                {entry.status === "IN_PROGRESS" ? (
                  <TextField
                    label="Visit notes (optional, non-clinical)"
                    maxLength={1000}
                    value={notesByEntryId[entry.id] ?? ""}
                    onChangeText={(text) => desk.setNote(entry.id, text)}
                    accessibilityLabel={`Visit notes for token ${entry.tokenNumber}`}
                  />
                ) : null}
                {/* QM-215: the walk-in just added is asked for its code on the issued card instead. */}
                {!alertsNote && needsWalkInCode(entry) && issued?.entryId !== entry.id ? (
                  <WalkInCodePanel
                    entry={entry}
                    code={walkInCodes[entry.id]}
                    desk={desk}
                    onConfirm={() => void confirmCode(entry, false)}
                  />
                ) : null}
                <View style={styles.actions}>
                  {isWaitingStatus(entry.status) ? (
                    <Button
                      label="Start"
                      accessibilityLabel={`Start token ${entry.tokenNumber}`}
                      loading={isUpdating}
                      onPress={() => void setStatus(entry, "IN_PROGRESS")}
                      takeFocus={takesFocus || confirmedId === entry.id}
                    />
                  ) : null}
                  {entry.status === "IN_PROGRESS" ? (
                    <Button
                      label="Complete"
                      accessibilityLabel={`Complete token ${entry.tokenNumber}`}
                      loading={isUpdating}
                      onPress={() => void setStatus(entry, "COMPLETED")}
                      takeFocus={takesFocus}
                    />
                  ) : null}
                  <Button
                    label="No-show"
                    accessibilityLabel={`Mark token ${entry.tokenNumber} as no-show`}
                    variant="secondary"
                    busy={isUpdating}
                    onPress={() => void setStatus(entry, "NO_SHOW")}
                  />
                  <Button
                    label="Remove"
                    accessibilityLabel={`Remove token ${entry.tokenNumber}`}
                    variant="secondary"
                    busy={isUpdating}
                    onPress={() => desk.askRemove(entry.id)}
                  />
                  {/* QM-227: only a walk-in that agreed to alerts has phoneConfirmed, whatever became of its code. */}
                  {entry.phoneConfirmed !== undefined ? (
                    <Button
                      label="Turn off alerts"
                      accessibilityLabel={`Turn off alerts for token ${entry.tokenNumber}`}
                      variant="secondary"
                      onPress={() => desk.askAlertsOff(entry.id)}
                      takeFocus={focusTarget?.to === "alertsOff" && focusTarget.entryId === entry.id}
                    />
                  ) : null}
                </View>
                {entry.phoneConfirmed !== undefined && alertsOff?.entryId === entry.id ? (
                  <View style={styles.confirmBox} collapsable={false}>
                    <Text style={styles.confirmText}>
                      Turn off alerts for token {entry.tokenNumber}? They can't be turned on again for this visit. Call
                      them by token number.
                    </Text>
                    {alertsOff.error ? (
                      <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
                        {alertsOff.error}
                      </Text>
                    ) : null}
                    <View style={styles.actions}>
                      <Button
                        label="Turn off alerts"
                        loadingLabel="Turning off..."
                        accessibilityLabel={`Turn off alerts for token ${entry.tokenNumber}, confirm`}
                        variant="danger"
                        loading={alertsOff.busy}
                        takeFocus={focusTarget?.to === "confirmAlertsOff" && focusTarget.entryId === entry.id}
                        onPress={() => void turnOffAlerts(entry)}
                      />
                      <Button
                        label="Keep"
                        accessibilityLabel={`Keep alerts for token ${entry.tokenNumber}`}
                        variant="secondary"
                        disabled={alertsOff.busy}
                        onPress={() => keepAlerts(entry.id)}
                      />
                    </View>
                  </View>
                ) : null}
                {confirmRemoveId === entry.id ? (
                  <View style={styles.confirmBox} collapsable={false}>
                    <Text style={styles.confirmText}>
                      Remove token {entry.tokenNumber}? Use this only for an entry made by mistake. Their ticket
                      will show as cancelled.
                    </Text>
                    <View style={styles.actions}>
                      <Button
                        label="Remove token"
                        accessibilityLabel={`Confirm removing token ${entry.tokenNumber}`}
                        variant="danger"
                        loading={isUpdating}
                        onPress={() => void setStatus(entry, "CANCELLED", { reason: "Entered by mistake" })}
                      />
                      <Button
                        label="Keep"
                        accessibilityLabel={`Keep token ${entry.tokenNumber}`}
                        variant="secondary"
                        onPress={() => desk.keepEntry()}
                      />
                    </View>
                  </View>
                ) : null}
              </DeskRow>,
              // After the last row; one flat list keeps the bar's identity (and focus) when it moves.
              ...(i === entries.length - 1 && undoAt === entries.length ? [undoBar] : []),
            ];
          })}
        </View>
      )}

      {missed.length > 0 ? (
        <>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            Missed today
          </Text>
          {/* QM-201: one native view each, as the queue list above. */}
          <View style={styles.list} collapsable={false}>
            {missed.map((m, i) => {
              const placement = bringBackPlacement(m.missedAt);
              const label = placement === "original" ? "Bring back" : "Add to end of line";
              const note =
                placement === "original"
                  ? "Returns to their original place"
                  : "Missed over 30 minutes ago: gets a new token at the end";
              return (
                <DeskRow key={m.id} first={i === 0} focus={rowFocus(m.id)}>
                  {/* One screen-reader item, not the bare token number then each Text (QM-141). */}
                  <FocusGroup style={styles.rowTop} accessibilityLabel={tokenRowLabel(m.tokenNumber, [m.patientName, note])}>
                    <Numeral size={28} style={styles.rowToken}>
                      {m.tokenNumber}
                    </Numeral>
                    <View style={styles.rowText}>
                      <Text style={styles.rowName}>{m.patientName}</Text>
                      <Text style={styles.rowMeta}>{note}</Text>
                    </View>
                  </FocusGroup>
                  {/* Below the name, like the queue rows' actions, so the name keeps the full row width. */}
                  <View style={styles.actions}>
                    <Button
                      label={label}
                      accessibilityLabel={`${label}: token ${m.tokenNumber}`}
                      variant="secondary"
                      loading={updatingEntryId === m.id}
                      onPress={() =>
                        void setStatus({ id: m.id, tokenNumber: m.tokenNumber, status: "NO_SHOW" }, "WAITING", {
                          isUndo: true,
                          placement,
                        })
                      }
                    />
                  </View>
                </DeskRow>
              );
            })}
          </View>
        </>
      ) : null}
    </View>
  );
  // QM-210: tells the desk when keyboard focus is in the queue section.
  const queueSection = (
    <FocusWithin onFocusChange={onQueueFocusChange} hideRing={hideRing} announce={announce}>
      {queue}
    </FocusWithin>
  );

  const issuedEntry = issued ? entries.find((e) => e.id === issued.entryId) : undefined;
  const intake = (
    // QM-201: one native view holding the form, as the queue list (see there).
    <View style={[styles.column, wide && styles.columnWide, styles.panel]} collapsable={false}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        Add a walk-in
      </Text>
      {issued ? (
        <View style={styles.issued} accessibilityRole="summary">
          <Text style={styles.issuedLabel}>Token issued</Text>
          <Numeral size={56} style={styles.issuedToken}>
            {issued.tokenNumber}
          </Numeral>
          <Text style={styles.issuedText}>
            {issued.patientName}
            {issued.positionAhead === 0 ? ", next in line" : `, ${issued.positionAhead} ahead`}. Tell them their token
            number.
          </Text>
          {!alertsNote && issuedEntry && needsWalkInCode(issuedEntry) ? (
            <WalkInCodePanel
              entry={issuedEntry}
              code={walkInCodes[issuedEntry.id]}
              desk={desk}
              onConfirm={() => void confirmCode(issuedEntry, true)}
            />
          ) : null}
        </View>
      ) : null}
      <TextField ref={nameField} label="Name" value={walkIn.patientName} onChangeText={(patientName) => desk.editWalkIn({ patientName })} autoComplete="off" />
      <TextField
        label="Phone number (optional)"
        hint={walkInPhoneHint(alertChannel)}
        value={walkIn.phoneNumber}
        onChangeText={(phoneNumber) => desk.editWalkIn({ phoneNumber })}
        keyboardType="phone-pad"
      />
      <TextField label="Age (optional)" value={walkIn.ageText} onChangeText={(ageText) => desk.editWalkIn({ ageText })} keyboardType="number-pad" />
      <View style={styles.choiceGroup} accessibilityRole="radiogroup" accessibilityLabel="Gender (optional)">
        <Text style={styles.fieldLabel}>Gender (optional)</Text>
        <View style={styles.choices}>
          {GENDERS.map((g) => {
            const selected = walkIn.gender === g;
            return (
              <Chip
                key={g}
                label={GENDER_LABELS[g]}
                selected={selected}
                onPress={() => desk.editWalkIn({ gender: selected ? null : g })}
              />
            );
          })}
        </View>
      </View>
      {/* QM-212, QM-215: consent is asked for only when the API can text a walk-in and the desk code
          that must come first (alerts.walkIn, read into smsAlerts by the desk controller). */}
      {smsAlerts ? (
        <SwitchRow
          style={styles.switchRow}
          value={walkIn.smsConsent}
          onValueChange={(smsConsent) => desk.editWalkIn({ smsConsent })}
          accessibilityLabel={walkInAlertsLabel(alertsNote, alertChannel)}
          trackColor={{ true: colors.ink, false: colors.controlBorder }}
        >
          <View style={styles.switchText}>
            <Text style={styles.switchLabel}>{walkInAlertsSwitchText(alertChannel)}</Text>
            {alertsNote ? (
              // Read with the switch (its label ends with the note), so screen readers skip it here.
              <Text
                style={styles.switchNote}
                importantForAccessibility="no-hide-descendants"
                accessibilityElementsHidden
                aria-hidden
              >
                {alertsNote}
              </Text>
            ) : null}
          </View>
        </SwitchRow>
      ) : null}
      {intakeError ? (
        <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {intakeError}
        </Text>
      ) : null}
      {duplicatePhone ? (
        <View style={styles.confirmBox}>
          <Text style={styles.confirmText} accessibilityRole="alert">
            Token {duplicatePhone.tokenNumber} already has this phone number today. Is this a different person, such as
            a family member sharing a phone?
          </Text>
          <View style={styles.actions}>
            <Button
              label="Issue another token"
              loading={submitting}
              onPress={() => void desk.submitWalkIn(true)}
            />
            <Button label="Cancel" variant="secondary" onPress={desk.dismissDuplicatePhone} />
          </View>
        </View>
      ) : (
        <Button
          label="Issue token"
          loadingLabel="Issuing token..."
          loading={submitting}
          onPress={() => void desk.submitWalkIn()}
        />
      )}
    </View>
  );

  return (
    <View style={styles.container} {...deskTouches}>
      {announcer}
      <LiveSyncBanner status={liveStatus} loadErrorShown={deskLoadErrorShown(state)} />
      {error ? (
        <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      {accessLostNote ? (
        <Text style={styles.error} accessibilityRole="alert">
          {accessLostNote}
        </Text>
      ) : null}

      {locations.length > 1 ? (
        <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel="Location">
          {locations.map((loc) => {
            const selected = selectedLocationId === loc.id;
            return (
              <Chip key={loc.id} label={loc.name} selected={selected} onPress={() => desk.pickLocation(loc.id)} />
            );
          })}
        </View>
      ) : null}
      {issuedElsewhereText ? (
        // Under the location picker the operator just used, so it is on screen on a phone too, where
        // the walk-in form is below the queue. Announced once when it appears (see
        // submitWalkIn in deskController), so not a live region as well.
        <View style={[styles.confirmBox, styles.issuedElsewhere]}>
          <Text style={styles.confirmText}>{issuedElsewhereText}</Text>
          <View style={styles.actions}>
            <Button
              label="Dismiss"
              accessibilityLabel={`Dismiss: ${issuedElsewhereText}`}
              variant="secondary"
              onPress={() => {
                desk.dismissIssuedElsewhere();
                nameField.current?.focus();
              }}
            />
          </View>
        </View>
      ) : null}

      {selectedLocation ? (
        <QueueDayControls
          location={selectedLocation}
          waitingCount={waitingCount}
          reviewStatus={reviewStatus}
          onAccessLost={desk.handleAccessLost}
          onChanged={desk.dayChanged}
        />
      ) : null}
      {board}
      {wide ? (
        <View style={styles.columns}>
          {intake}
          <View style={styles.queueColumn}>{queueSection}</View>
        </View>
      ) : (
        <>
          {queueSection}
          {intake}
        </>
      )}
    </View>
  );
}

/** One token's row, waiting or missed: one native view (QM-201) that reports its focus (QM-210, useUndoFocus). */
function DeskRow({ first, focus, children }: { first: boolean; focus: ReturnType<ReturnType<typeof useUndoFocus>["rowFocus"]>; children: ReactNode }) {
  return (
    <FocusWithin {...focus}>
      <View style={[styles.row, !first && styles.rowDivider]} collapsable={false}>
        {children}
      </View>
    </FocusWithin>
  );
}

const GENDER_LABELS: Record<Gender, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other" };

const styles = StyleSheet.create({
  undoBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: space.m,
    backgroundColor: colors.ink,
    borderRadius: radius.row,
    paddingHorizontal: space.l,
    paddingVertical: space.m,
  },
  undoText: { fontFamily: fonts.medium, fontSize: type.body, color: colors.onInk, flexShrink: 1 },
  undoBarInList: { marginVertical: space.m },
  issued: {
    alignItems: "center",
    gap: space.xs,
    padding: space.l,
    borderRadius: radius.row,
    borderWidth: 2,
    borderColor: colors.tealText,
    backgroundColor: colors.paper,
  },
  issuedLabel: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.tealText },
  issuedToken: { color: colors.ink },
  issuedText: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 22, color: colors.ink, textAlign: "center" },
  confirmBox: { gap: space.s, marginTop: space.s, padding: space.m, borderRadius: radius.row, backgroundColor: colors.paper },
  issuedElsewhere: { marginTop: 0, borderWidth: 2, borderColor: colors.tealText },
  confirmText: { fontFamily: fonts.medium, fontSize: type.small, lineHeight: 20, color: colors.ink },
  container: { width: "100%", gap: space.l },
  center: { alignItems: "center", gap: space.m, paddingVertical: space.xl },
  board: {
    backgroundColor: colors.ink,
    borderRadius: radius.panel,
    padding: space.xl,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: space.l,
  },
  boardMain: { gap: 2, minWidth: 160, flexShrink: 1 },
  boardSide: { gap: space.s },
  boardLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.onInk },
  boardName: boardNameStyle,
  columns: { flexDirection: "row", gap: space.xl, alignItems: "flex-start" },
  column: { gap: space.m, minWidth: 0 },
  // Side by side only: stacked on a phone, flex: 1 (basis 0) would squeeze and clip each column.
  columnWide: { flex: 1 },
  queueColumn: { flex: 1.4, minWidth: 0 },
  panel: { backgroundColor: colors.surface, borderRadius: radius.panel, padding: space.l },
  queueHeader: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: space.m },
  headerActions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.s },
  textButton: { minHeight: 44, justifyContent: "center", paddingHorizontal: space.s },
  textButtonPressed: { opacity: 0.85 },
  textButtonLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink, textDecorationLine: "underline" },
  sectionTitle: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink },
  emptyQueue: { gap: space.m },
  list: { backgroundColor: colors.surface, borderRadius: radius.row, paddingHorizontal: space.l },
  row: { paddingVertical: space.l, gap: space.m },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.line },
  rowTop: { flexDirection: "row", alignItems: "center", gap: space.m },
  rowToken: { minWidth: 44, textAlign: "center" },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowName: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.ink },
  rowMeta: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  rowMetaLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.s, rowGap: space.xs },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space.s },
  fieldLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink },
  choiceGroup: { gap: space.xs },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: space.s },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.m, minHeight: 44 },
  switchText: { flex: 1, gap: space.xs },
  switchLabel: { fontFamily: fonts.body, fontSize: type.small, color: colors.ink },
  switchNote: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  muted: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted, textAlign: "center" },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
});
