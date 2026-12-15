import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useKeepAwake } from 'expo-keep-awake';
import { Redirect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api, ApiError, classifyScanError, type Employee, type ScanResult, type TodayEntry } from '../lib/api';
import { confirmDestructive, notify } from '../lib/dialog';
import { cardLabel, looksLikeEmployeeCard, NOT_A_CARD_MESSAGE } from '../lib/qr';
import { toIsoWithOffset, type Sender } from '../lib/queue';
import { scanQueue, useScanQueue } from '../lib/scanQueue';
import { useSession } from '../lib/session';
import { colors } from '../lib/theme';
import { newClientId } from '../lib/uuid';

// How long a result stays on screen, and how long the same card is ignored after a scan.
const RESULT_MS = 3500;
const SAME_CODE_COOLDOWN_MS = 4000;
// The server allows undo for 2 minutes after a scan.
const UNDO_WINDOW_MS = 2 * 60 * 1000;
// While queued scans are waiting, retry this often.
const SYNC_INTERVAL_MS = 20000;
// If sending failed this recently, queue new scans straight away instead of
// making the next person wait for another timeout.
const OFFLINE_GRACE_MS = 15000;
// Warn when the device clock is this far from the server's (offline scans use the device clock).
const CLOCK_SKEW_WARN_MS = 2 * 60 * 1000;

type Tone = 'ok' | 'warn' | 'error' | 'saved' | 'neutral';

type Shown = {
  id?: number;
  tone: Tone;
  heading: string;
  message: string;
  employee?: Employee;
  time?: string;
  undo?: { scanId: number; slotLabel: string; until: number };
  /** After the first few seconds an undoable result shrinks to a strip until undo expires. */
  compact?: boolean;
};

const REJECT_HEADINGS: Record<string, string> = {
  invalid: 'Not recorded',
  inactive: 'Employee inactive',
  replaced: 'Old card',
  unknown: 'Unknown card',
  too_old: 'Not recorded',
};

export default function Scan() {
  useKeepAwake();
  const router = useRouter();
  const { session, prefs, updatePrefs, signIn, signOut } = useSession();
  const queue = useScanQueue();
  const [permission, requestPermission] = useCameraPermissions();
  const { width, height } = useWindowDimensions();
  const landscape = width > height;

  const [torch, setTorch] = useState(false);
  const [sending, setSending] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const [today, setToday] = useState<TodayEntry[]>([]);
  const [now, setNow] = useState(new Date());
  const [clockSkewMs, setClockSkewMs] = useState(0);
  const [queueOpen, setQueueOpen] = useState(false);

  const busyRef = useRef(false);
  const lastRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signingOutRef = useRef(false);
  const shownSeq = useRef(0);

  // Clock in the header (also drives the undo countdown).
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  // 401 anywhere: the device was removed on the website.
  const handleSignedOut = useCallback(async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    await signOut();
    router.replace({ pathname: '/setup', params: { reason: 'removed' } });
  }, [signOut, router]);

  // Today's scans: fetched on open, every 30 seconds, and after each recorded scan
  // (bumping todayVersion triggers a fetch).
  const [todayVersion, setTodayVersion] = useState(0);
  const refreshToday = useCallback(() => setTodayVersion((v) => v + 1), []);

  // --- Offline queue -------------------------------------------------------

  const sendQueued: Sender = useCallback(
    async (item) => {
      if (!session) return { kind: 'retry', message: 'Not set up.' };
      try {
        await api.scan(session.serverUrl, session.token, {
          code: item.code,
          client_id: item.client_id,
          scanned_at: item.scanned_at,
        });
        return { kind: 'sent' };
      } catch (e) {
        return classifyScanError(e);
      }
    },
    [session],
  );

  const syncNow = useCallback(async () => {
    const report = await scanQueue.sync(sendQueued);
    if (report.stoppedBy === 'unauthorized') handleSignedOut();
    if (report.sent > 0) refreshToday();
    return report;
  }, [sendQueued, handleSignedOut, refreshToday]);

  /** Called after any request that reached the server: a good moment to send what's waiting. */
  const kick = useCallback(() => {
    if (scanQueue.getState().items.length > 0) syncNow().catch(() => {});
  }, [syncNow]);

  useEffect(() => {
    scanQueue.load().then(kick).catch(() => {});
  }, [kick]);

  useEffect(() => {
    if (queue.items.length === 0) return;
    const id = setInterval(() => syncNow().catch(() => {}), SYNC_INTERVAL_MS);
    return () => clearInterval(id);
  }, [queue.items.length, syncNow]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        kick();
        refreshToday();
      }
    });
    return () => sub.remove();
  }, [kick, refreshToday]);

  // --- Server data ---------------------------------------------------------

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    api
      .today(session.serverUrl, session.token)
      .then((data) => {
        if (cancelled) return;
        setToday(data.entries);
        kick();
      })
      .catch((e) => {
        if (!cancelled && e instanceof ApiError && e.status === 401) handleSignedOut();
        // Otherwise keep the old list.
      });
    return () => {
      cancelled = true;
    };
  }, [session, todayVersion, handleSignedOut, kick]);

  useEffect(() => {
    const id = setInterval(refreshToday, 30000);
    return () => clearInterval(id);
  }, [refreshToday]);

  // Device check on open: picks up a rename on the website and compares clocks.
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    const sentAt = Date.now();
    api
      .me(session.serverUrl, session.token)
      .then((me) => {
        if (cancelled) return;
        const serverMs = Date.parse(me.server_time);
        if (!Number.isNaN(serverMs)) setClockSkewMs(serverMs - (sentAt + Date.now()) / 2);
        if (me.device.name !== session.deviceName) signIn({ ...session, deviceName: me.device.name }).catch(() => {});
      })
      .catch((e) => {
        if (!cancelled && e instanceof ApiError && e.status === 401) handleSignedOut();
      });
    return () => {
      cancelled = true;
    };
  }, [session, signIn, handleSignedOut]);

  // --- Result card ---------------------------------------------------------

  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    },
    [],
  );

  const show = useCallback((next: Shown) => {
    const id = ++shownSeq.current;
    setShown({ ...next, id });
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      // An undoable result shrinks to a strip and keeps its Undo button until the window closes.
      setShown((current) => {
        if (!current || current.id !== id) return current;
        return current.undo && Date.now() < current.undo.until ? { ...current, compact: true } : null;
      });
      if (next.undo) {
        hideTimer.current = setTimeout(
          () => setShown((current) => (current?.id === id ? null : current)),
          Math.max(0, next.undo.until - Date.now()),
        );
      }
    }, RESULT_MS);

    const feedback =
      next.tone === 'ok'
        ? Haptics.NotificationFeedbackType.Success
        : next.tone === 'error'
          ? Haptics.NotificationFeedbackType.Error
          : Haptics.NotificationFeedbackType.Warning;
    Haptics.notificationAsync(feedback).catch(() => {});
  }, []);

  const showSaved = useCallback(() => {
    show({
      tone: 'saved',
      heading: 'Saved',
      message: 'Saved — will send when the connection is back.',
    });
  }, [show]);

  const showResult = useCallback(
    (result: ScanResult) => {
      const undoable = result.status === 'recorded' && result.can_undo && result.scan_id != null && !result.offline;
      show({
        tone: result.status === 'recorded' ? 'ok' : 'warn',
        heading:
          result.status === 'recorded'
            ? (result.slot_label ?? 'Recorded')
            : result.status === 'duplicate'
              ? 'Already scanned'
              : 'Already complete',
        message: result.message,
        employee: result.employee,
        time: result.status === 'recorded' ? result.time : undefined,
        undo: undoable
          ? { scanId: result.scan_id!, slotLabel: result.slot_label ?? 'Scan', until: Date.now() + UNDO_WINDOW_MS }
          : undefined,
      });
    },
    [show],
  );

  // --- Scanning ------------------------------------------------------------

  const onScanned = useCallback(
    async ({ data }: BarcodeScanningResult) => {
      if (!session || busyRef.current || !data) return;

      const nowMs = Date.now();
      if (data === lastRef.current.code && nowMs - lastRef.current.at < SAME_CODE_COOLDOWN_MS) return;

      busyRef.current = true;
      lastRef.current = { code: data, at: nowMs };
      setSending(true);

      const code = data.trim();
      const client_id = newClientId(); // reused for every retry of this scan
      const scanned_at = toIsoWithOffset(new Date());

      try {
        if (!looksLikeEmployeeCard(code)) {
          show({ tone: 'error', heading: 'Not recorded', message: NOT_A_CARD_MESSAGE });
          return;
        }

        // Keep scans in order: while older scans are waiting, try to send them
        // first, and if that still fails, queue this one behind them.
        if (scanQueue.getState().items.length > 0) {
          if (!scanQueue.recentlyFailed(OFFLINE_GRACE_MS)) await syncNow();
          if (scanQueue.getState().items.length > 0) {
            await scanQueue.enqueue({ client_id, code, scanned_at, attempts: 0 });
            showSaved();
            return;
          }
        }

        try {
          const result = await api.scan(session.serverUrl, session.token, { code, client_id });
          showResult(result);
          if (result.status === 'recorded') refreshToday();
          kick();
        } catch (e) {
          const outcome = classifyScanError(e);
          if (outcome.kind === 'unauthorized') {
            handleSignedOut();
          } else if (outcome.kind === 'rejected') {
            show({ tone: 'error', heading: REJECT_HEADINGS[outcome.status] ?? 'Not recorded', message: outcome.message });
          } else {
            await scanQueue.enqueue({ client_id, code, scanned_at, attempts: 1, last_error: outcome.message });
            showSaved();
          }
        }
      } catch {
        show({ tone: 'error', heading: 'Not recorded', message: 'Something went wrong. Try again.' });
        lastRef.current = { code: '', at: 0 };
      } finally {
        if (lastRef.current.code) lastRef.current.at = Date.now();
        busyRef.current = false;
        setSending(false);
      }
    },
    [session, show, showSaved, showResult, syncNow, kick, refreshToday, handleSignedOut],
  );

  function confirmUndo(target: Shown) {
    const undo = target.undo;
    if (!session || !undo) return;
    const who = target.employee?.name ?? 'this employee';
    confirmDestructive('Undo this scan?', `Remove ${undo.slotLabel} for ${who}?`, 'Undo', async () => {
      try {
        const result = await api.undo(session.serverUrl, session.token, undo.scanId);
        show({
          tone: 'neutral',
          heading: `${undo.slotLabel} removed`,
          message: result.message,
          employee: target.employee,
        });
        refreshToday();
        kick();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          handleSignedOut();
          return;
        }
        notify('Could not undo', e instanceof Error ? e.message : 'Try again.');
        // The server said no for good: stop offering it.
        if (e instanceof ApiError && (e.status === 422 || e.status === 404)) {
          setShown((current) =>
            current && current.undo?.scanId === undo.scanId ? (current.compact ? null : { ...current, undo: undefined }) : current,
          );
        }
      }
    });
  }

  function confirmSignOut() {
    const pending = scanQueue.getState().items.length;
    confirmDestructive(
      'Sign out this scanner?',
      'An administrator will need a new setup code before it can record attendance again.' +
        (pending > 0 ? ` ${pending} unsent scan${pending === 1 ? '' : 's'} will stay on this device and be sent after setup.` : ''),
      'Sign out',
      async () => {
        if (session) await api.logout(session.serverUrl, session.token).catch(() => {});
        await signOut();
        router.replace('/setup');
      },
    );
  }

  if (!session) return <Redirect href="/setup" />;

  if (!permission) {
    return (
      <View style={[styles.center, { backgroundColor: colors.primary }]}>
        <ActivityIndicator color={colors.white} size="large" />
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <SafeAreaView style={[styles.center, { backgroundColor: colors.primary, padding: 24 }]}>
        <Text style={styles.permTitle}>Camera access needed</Text>
        <Text style={styles.permText}>The scanner uses the camera to read employee QR cards.</Text>
        {permission.canAskAgain ? (
          <Pressable style={styles.permButton} onPress={requestPermission} accessibilityRole="button">
            <Text style={styles.permButtonText}>Allow camera</Text>
          </Pressable>
        ) : (
          <Text style={styles.permText}>Turn on camera access for this app in the device settings, then reopen it.</Text>
        )}
      </SafeAreaView>
    );
  }

  const pending = queue.items.length;
  const problems = queue.problems.length;
  const skewMinutes = Math.round(Math.abs(clockSkewMs) / 60000);

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right', 'bottom']}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.clock}>{now.toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</Text>
          <Text style={styles.date}>{now.toLocaleDateString('en-PH', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</Text>
        </View>
        <HeaderButton label={prefs.facing === 'front' ? 'Back cam' : 'Front cam'} onPress={() => updatePrefs({ facing: prefs.facing === 'front' ? 'back' : 'front' })} />
        {prefs.facing === 'back' && <HeaderButton label={torch ? 'Light off' : 'Light on'} onPress={() => setTorch((t) => !t)} />}
        <HeaderButton label="Sign out" onPress={confirmSignOut} />
      </View>

      {(pending > 0 || problems > 0) && (
        <Pressable
          onPress={() => setQueueOpen(true)}
          style={({ pressed }) => [styles.queueBar, pressed && { opacity: 0.8 }]}
          accessibilityRole="button"
          accessibilityLabel="Show unsent scans and problems"
        >
          {pending > 0 && (
            <Text style={styles.queueBarText}>
              {queue.syncing ? 'Sending… ' : ''}
              {pending} scan{pending === 1 ? '' : 's'} waiting to send
            </Text>
          )}
          {problems > 0 && (
            <Text style={[styles.queueBarText, { color: colors.danger }]}>
              {problems} problem{problems === 1 ? '' : 's'}
            </Text>
          )}
          <Text style={styles.queueBarLink}>Details</Text>
        </Pressable>
      )}

      {skewMinutes >= CLOCK_SKEW_WARN_MS / 60000 && (
        <View style={styles.skewBar}>
          <Text style={styles.skewText}>
            This device’s clock is {skewMinutes} min {clockSkewMs > 0 ? 'behind' : 'ahead of'} the server. Fix the time in the device
            settings — scans saved offline use this clock.
          </Text>
        </View>
      )}

      <View style={[styles.body, landscape && { flexDirection: 'row' }]}>
        <View style={styles.cameraWrap}>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing={prefs.facing}
            enableTorch={prefs.facing === 'back' && torch}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={sending ? undefined : onScanned}
          />
          <View pointerEvents="none" style={styles.frameWrap}>
            <View style={styles.frame} />
            <Text style={styles.frameHint}>{sending ? 'Recording…' : 'Hold your QR card in the box'}</Text>
          </View>
          {shown && <ResultCard shown={shown} now={now.getTime()} onUndo={() => confirmUndo(shown)} />}
        </View>

        <View style={[styles.recent, landscape ? { width: 320 } : { height: 220 }]}>
          <Text style={styles.recentTitle}>Today’s scans ({today.length})</Text>
          <FlatList
            data={today}
            keyExtractor={(item) => `${item.employee.id}-${item.slot}`}
            ListEmptyComponent={<Text style={styles.empty}>No scans yet today.</Text>}
            renderItem={({ item }) => (
              <View style={styles.row}>
                <Text style={styles.rowName} numberOfLines={1}>{item.employee.name}</Text>
                <Text style={styles.rowSlot}>{item.slot_label}</Text>
                <Text style={styles.rowTime}>{formatTime(item.time)}</Text>
              </View>
            )}
          />
        </View>
      </View>

      <QueueSheet
        visible={queueOpen}
        onClose={() => setQueueOpen(false)}
        onSendNow={() => syncNow().catch(() => {})}
        onClearProblems={() =>
          confirmDestructive('Clear problems?', 'This only clears the list on this device.', 'Clear', () => {
            scanQueue.clearProblems().catch(() => {});
          })
        }
      />
    </SafeAreaView>
  );
}

function ResultCard({ shown, now, onUndo }: { shown: Shown; now: number; onUndo: () => void }) {
  const background =
    shown.tone === 'ok'
      ? colors.success
      : shown.tone === 'warn' || shown.tone === 'saved'
        ? colors.warning
        : shown.tone === 'neutral'
          ? colors.neutral
          : colors.danger;
  const undoLeft = shown.undo ? shown.undo.until - now : 0;
  const undoButton =
    shown.undo && undoLeft > 0 ? (
      <Pressable
        onPress={onUndo}
        style={({ pressed }) => [styles.undoButton, pressed && { opacity: 0.7 }]}
        accessibilityRole="button"
        accessibilityLabel={`Undo ${shown.undo.slotLabel}`}
      >
        <Text style={styles.undoText}>Undo</Text>
        <Text style={styles.undoTime}>{formatCountdown(undoLeft)}</Text>
      </Pressable>
    ) : null;

  if (shown.compact) {
    return (
      <View style={[styles.result, styles.resultCompact, { backgroundColor: background }]}>
        <Text style={styles.compactText} numberOfLines={1}>
          {shown.heading}
          {shown.employee ? ` · ${shown.employee.name}` : ''}
          {shown.time ? ` · ${formatTime(shown.time)}` : ''}
        </Text>
        {undoButton}
      </View>
    );
  }

  return (
    <View style={[styles.result, { backgroundColor: background }]} accessibilityLiveRegion="assertive">
      {shown.employee?.photo_url ? (
        <Image source={{ uri: shown.employee.photo_url }} style={styles.photo} />
      ) : shown.employee ? (
        <View style={[styles.photo, styles.initials]}>
          <Text style={styles.initialsText}>{initials(shown.employee.name)}</Text>
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        <Text style={styles.resultHeading}>{shown.heading}</Text>
        {shown.employee && <Text style={styles.resultName}>{shown.employee.name}</Text>}
        <Text style={styles.resultMessage}>
          {shown.time ? `${formatTime(shown.time)} · ` : ''}
          {shown.message}
        </Text>
        {shown.employee && shown.tone !== 'neutral' && <Text style={styles.faceCheck}>Check that the face matches the photo.</Text>}
      </View>
      {undoButton}
    </View>
  );
}

function QueueSheet({
  visible,
  onClose,
  onSendNow,
  onClearProblems,
}: {
  visible: boolean;
  onClose: () => void;
  onSendNow: () => void;
  onClearProblems: () => void;
}) {
  const queue = useScanQueue();
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.sheetBackdrop}>
        <SafeAreaView style={styles.sheet} edges={['bottom']}>
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>Unsent scans</Text>
            <HeaderButton label="Close" onPress={onClose} dark />
          </View>
          <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
            <Text style={styles.sheetNote}>
              Scans saved while the server couldn’t be reached. They are sent automatically, oldest first, when the connection is
              back.
            </Text>
            {queue.items.length === 0 ? (
              <Text style={styles.empty}>Nothing waiting.</Text>
            ) : (
              <>
                {queue.items.map((item) => (
                  <View key={item.client_id} style={styles.row}>
                    <Text style={styles.rowName}>{cardLabel(item.code)}</Text>
                    <Text style={styles.rowTime}>{formatTime(item.scanned_at)}</Text>
                  </View>
                ))}
                {queue.lastFailure && <Text style={styles.sheetError}>Last try: {queue.lastFailure.message}</Text>}
                <Pressable
                  onPress={onSendNow}
                  disabled={queue.syncing}
                  style={({ pressed }) => [styles.sheetButton, (pressed || queue.syncing) && { opacity: 0.7 }]}
                  accessibilityRole="button"
                >
                  <Text style={styles.sheetButtonText}>{queue.syncing ? 'Sending…' : 'Send now'}</Text>
                </Pressable>
              </>
            )}

            <Text style={[styles.sheetTitle, { marginTop: 24 }]}>Problems</Text>
            <Text style={styles.sheetNote}>Saved scans the server refused. These were not recorded.</Text>
            {queue.problems.length === 0 ? (
              <Text style={styles.empty}>No problems.</Text>
            ) : (
              <>
                {queue.problems.map((problem) => (
                  <View key={problem.client_id} style={styles.problem}>
                    <Text style={styles.rowName}>
                      {cardLabel(problem.code)} · scanned {formatDateTime(problem.scanned_at)}
                    </Text>
                    <Text style={styles.problemMessage}>{problem.message}</Text>
                  </View>
                ))}
                <Pressable
                  onPress={onClearProblems}
                  style={({ pressed }) => [styles.sheetButton, styles.sheetButtonSecondary, pressed && { opacity: 0.7 }]}
                  accessibilityRole="button"
                >
                  <Text style={[styles.sheetButtonText, { color: colors.primary }]}>Clear problems</Text>
                </Pressable>
              </>
            )}
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

function HeaderButton({ label, onPress, dark }: { label: string; onPress: () => void; dark?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.headerButton, dark && { borderColor: colors.border }, pressed && { opacity: 0.6 }]}
      accessibilityRole="button"
    >
      <Text style={[styles.headerButtonText, dark && { color: colors.primary }]}>{label}</Text>
    </Pressable>
  );
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit' });
}

function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatCountdown(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.primary },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10, gap: 8 },
  clock: { color: colors.white, fontSize: 28, fontWeight: '700', fontVariant: ['tabular-nums'] },
  date: { color: '#dbe4f5', fontSize: 14 },
  headerButton: { borderWidth: 1, borderColor: '#8fa7d6', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
  headerButtonText: { color: colors.white, fontSize: 14, fontWeight: '600' },
  queueBar: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
    backgroundColor: '#fff4e0',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  queueBarText: { color: colors.warning, fontSize: 15, fontWeight: '700' },
  queueBarLink: { color: colors.primary, fontSize: 14, fontWeight: '600', marginLeft: 'auto', textDecorationLine: 'underline' },
  skewBar: { backgroundColor: '#fdecea', paddingHorizontal: 16, paddingVertical: 8 },
  skewText: { color: colors.danger, fontSize: 13, fontWeight: '600' },
  body: { flex: 1 },
  cameraWrap: { flex: 1, backgroundColor: '#000', overflow: 'hidden' },
  frameWrap: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  frame: { width: 240, height: 240, borderWidth: 3, borderColor: 'rgba(255,255,255,0.9)', borderRadius: 16 },
  frameHint: {
    color: colors.white,
    marginTop: 14,
    fontSize: 16,
    fontWeight: '600',
    backgroundColor: 'rgba(0,0,0,0.45)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    overflow: 'hidden',
  },
  result: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 16,
    borderRadius: 14,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  resultCompact: { paddingVertical: 8, paddingHorizontal: 14, gap: 10 },
  compactText: { flex: 1, color: colors.white, fontSize: 15, fontWeight: '700' },
  photo: { width: 112, height: 112, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.25)' },
  initials: { alignItems: 'center', justifyContent: 'center' },
  initialsText: { color: colors.white, fontSize: 36, fontWeight: '700' },
  resultHeading: { color: colors.white, fontSize: 24, fontWeight: '800' },
  resultName: { color: colors.white, fontSize: 20, fontWeight: '600', marginTop: 2 },
  resultMessage: { color: colors.white, fontSize: 15, marginTop: 4 },
  faceCheck: { color: colors.white, fontSize: 13, marginTop: 6, opacity: 0.9, fontStyle: 'italic' },
  undoButton: {
    backgroundColor: colors.white,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    alignItems: 'center',
  },
  undoText: { color: colors.text, fontSize: 16, fontWeight: '800' },
  undoTime: { color: colors.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
  recent: { backgroundColor: colors.white, paddingHorizontal: 16, paddingTop: 12 },
  recentTitle: { fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: 6 },
  empty: { color: colors.muted, paddingVertical: 8 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border, gap: 8 },
  rowName: { flex: 1, fontSize: 15, color: colors.text },
  rowSlot: { fontSize: 13, color: colors.muted, width: 60 },
  rowTime: { fontSize: 14, color: colors.text, width: 70, textAlign: 'right', fontVariant: ['tabular-nums'] },
  sheetBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.white,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 20,
    paddingTop: 16,
    maxHeight: '85%',
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  sheetTitle: { flex: 1, fontSize: 18, fontWeight: '700', color: colors.text },
  sheetNote: { fontSize: 13, color: colors.muted, marginBottom: 8 },
  sheetError: { fontSize: 13, color: colors.warning, marginTop: 8 },
  sheetButton: { backgroundColor: colors.primary, borderRadius: 8, paddingVertical: 12, alignItems: 'center', marginTop: 12 },
  sheetButtonSecondary: { backgroundColor: colors.white, borderWidth: 1, borderColor: colors.border },
  sheetButtonText: { color: colors.white, fontSize: 15, fontWeight: '700' },
  problem: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  problemMessage: { fontSize: 14, color: colors.danger, marginTop: 2 },
  permTitle: { color: colors.white, fontSize: 22, fontWeight: '700', marginBottom: 8 },
  permText: { color: '#dbe4f5', fontSize: 16, textAlign: 'center', marginBottom: 16 },
  permButton: { backgroundColor: colors.white, borderRadius: 8, paddingHorizontal: 24, paddingVertical: 12 },
  permButtonText: { color: colors.primary, fontSize: 16, fontWeight: '700' },
});
