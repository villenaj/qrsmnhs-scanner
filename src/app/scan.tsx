import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useKeepAwake } from 'expo-keep-awake';
import { Redirect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api, ApiError, NetworkError, type ScanResult, type TodayEntry } from '../lib/api';
import { confirmDestructive, notify } from '../lib/dialog';
import { useSession } from '../lib/session';
import { colors } from '../lib/theme';

// How long a result stays on screen, and how long the same card is ignored after a scan.
const RESULT_MS = 3500;
const SAME_CODE_COOLDOWN_MS = 4000;

type Shown = { result: ScanResult; kind: 'ok' | 'warn' | 'error' };

export default function Scan() {
  useKeepAwake();
  const router = useRouter();
  const { session, prefs, updatePrefs, signOut } = useSession();
  const [permission, requestPermission] = useCameraPermissions();
  const { width, height } = useWindowDimensions();
  const landscape = width > height;

  const [torch, setTorch] = useState(false);
  const [sending, setSending] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const [today, setToday] = useState<TodayEntry[]>([]);
  const [now, setNow] = useState(new Date());

  const busyRef = useRef(false);
  const lastRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clock in the header.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const handleSignedOut = useCallback(async () => {
    await signOut();
    notify('Scanner signed out', 'This device was signed out on the server. An administrator needs to sign it in again.');
    router.replace('/setup');
  }, [signOut, router]);

  // Today's scans: fetched on open, every 30 seconds, and after each recorded scan
  // (bumping todayVersion triggers a fetch).
  const [todayVersion, setTodayVersion] = useState(0);
  const refreshToday = useCallback(() => setTodayVersion((v) => v + 1), []);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    api
      .today(session.serverUrl, session.token)
      .then((data) => {
        if (!cancelled) setToday(data.entries);
      })
      .catch((e) => {
        if (!cancelled && e instanceof ApiError && e.status === 401) handleSignedOut();
        // Otherwise keep the old list; the next scan will show the connection error.
      });
    return () => {
      cancelled = true;
    };
  }, [session, todayVersion, handleSignedOut]);

  useEffect(() => {
    const id = setInterval(refreshToday, 30000);
    return () => clearInterval(id);
  }, [refreshToday]);

  useEffect(() => () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);

  const show = useCallback((next: Shown) => {
    setShown(next);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setShown(null), RESULT_MS);

    const feedback =
      next.kind === 'ok'
        ? Haptics.NotificationFeedbackType.Success
        : next.kind === 'warn'
          ? Haptics.NotificationFeedbackType.Warning
          : Haptics.NotificationFeedbackType.Error;
    Haptics.notificationAsync(feedback).catch(() => {});
  }, []);

  const onScanned = useCallback(
    async ({ data }: BarcodeScanningResult) => {
      if (!session || busyRef.current || !data) return;

      const nowMs = Date.now();
      if (data === lastRef.current.code && nowMs - lastRef.current.at < SAME_CODE_COOLDOWN_MS) return;

      busyRef.current = true;
      lastRef.current = { code: data, at: nowMs };
      setSending(true);

      try {
        const result = await api.scan(session.serverUrl, session.token, data);
        const kind = result.status === 'recorded' ? 'ok' : result.status === 'duplicate' || result.status === 'complete' ? 'warn' : 'error';
        show({ result, kind });
        if (result.status === 'recorded') refreshToday();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          handleSignedOut();
          return;
        }
        const message = e instanceof NetworkError || e instanceof ApiError ? e.message : 'Something went wrong. Try again.';
        show({ result: { status: 'invalid', message: `Not recorded. ${message}` }, kind: 'error' });
        // Let the same card be retried straight away after a connection problem.
        lastRef.current = { code: '', at: 0 };
      } finally {
        lastRef.current.at = Date.now();
        busyRef.current = false;
        setSending(false);
      }
    },
    [session, show, refreshToday, handleSignedOut],
  );

  function confirmSignOut() {
    confirmDestructive(
      'Sign out this scanner?',
      'An administrator will need to sign it in again before it can record attendance.',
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
          {shown && <ResultCard shown={shown} />}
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
    </SafeAreaView>
  );
}

function ResultCard({ shown }: { shown: Shown }) {
  const { result, kind } = shown;
  const background = kind === 'ok' ? colors.success : kind === 'warn' ? colors.warning : colors.danger;
  const heading =
    result.status === 'recorded'
      ? result.slot_label ?? 'Recorded'
      : result.status === 'duplicate'
        ? 'Already scanned'
        : result.status === 'complete'
          ? 'Already complete'
          : 'Not recorded';

  return (
    <View style={[styles.result, { backgroundColor: background }]} accessibilityLiveRegion="assertive">
      {result.employee?.photo_url ? (
        <Image source={{ uri: result.employee.photo_url }} style={styles.photo} />
      ) : result.employee ? (
        <View style={[styles.photo, styles.initials]}>
          <Text style={styles.initialsText}>{initials(result.employee.name)}</Text>
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        <Text style={styles.resultHeading}>{heading}</Text>
        {result.employee && <Text style={styles.resultName}>{result.employee.name}</Text>}
        <Text style={styles.resultMessage}>
          {result.status === 'recorded' && result.time ? `${formatTime(result.time)} · ` : ''}
          {result.message}
        </Text>
      </View>
    </View>
  );
}

function HeaderButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.headerButton, pressed && { opacity: 0.6 }]} accessibilityRole="button">
      <Text style={styles.headerButtonText}>{label}</Text>
    </Pressable>
  );
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit' });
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
  photo: { width: 72, height: 72, borderRadius: 36, backgroundColor: 'rgba(255,255,255,0.25)' },
  initials: { alignItems: 'center', justifyContent: 'center' },
  initialsText: { color: colors.white, fontSize: 26, fontWeight: '700' },
  resultHeading: { color: colors.white, fontSize: 24, fontWeight: '800' },
  resultName: { color: colors.white, fontSize: 20, fontWeight: '600', marginTop: 2 },
  resultMessage: { color: colors.white, fontSize: 15, marginTop: 4 },
  recent: { backgroundColor: colors.white, paddingHorizontal: 16, paddingTop: 12 },
  recentTitle: { fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: 6 },
  empty: { color: colors.muted, paddingVertical: 8 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border, gap: 8 },
  rowName: { flex: 1, fontSize: 15, color: colors.text },
  rowSlot: { fontSize: 13, color: colors.muted, width: 60 },
  rowTime: { fontSize: 14, color: colors.text, width: 70, textAlign: 'right', fontVariant: ['tabular-nums'] },
  permTitle: { color: colors.white, fontSize: 22, fontWeight: '700', marginBottom: 8 },
  permText: { color: '#dbe4f5', fontSize: 16, textAlign: 'center', marginBottom: 16 },
  permButton: { backgroundColor: colors.white, borderRadius: 8, paddingHorizontal: 24, paddingVertical: 12 },
  permButtonText: { color: colors.primary, fontSize: 16, fontWeight: '700' },
});
