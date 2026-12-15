import Constants from 'expo-constants';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api, ApiError, normalizeServerUrl } from '../lib/api';
import { scanQueue, useScanQueue } from '../lib/scanQueue';
import { useSession } from '../lib/session';
import { colors } from '../lib/theme';

const DEVICE_NAME_MAX = 100;

function defaultDeviceName(): string {
  const model = Constants.deviceName?.trim();
  return (model ? `Gate scanner (${model})` : 'Gate scanner').slice(0, DEVICE_NAME_MAX);
}

// One-time device setup: an administrator creates a setup code on the website
// and types it here together with the server address.
export default function Setup() {
  const { loading, session, prefs } = useSession();
  const { reason } = useLocalSearchParams<{ reason?: string }>();

  if (loading || session) {
    return (
      <View style={[styles.safe, { alignItems: 'center', justifyContent: 'center' }]}>
        {session ? <Redirect href="/scan" /> : <ActivityIndicator color={colors.white} size="large" />}
      </View>
    );
  }

  return (
    <SetupForm
      initialServerUrl={prefs.lastServerUrl}
      initialDeviceName={prefs.lastDeviceName || defaultDeviceName()}
      removed={reason === 'removed'}
    />
  );
}

function SetupForm({
  initialServerUrl,
  initialDeviceName,
  removed,
}: {
  initialServerUrl: string;
  initialDeviceName: string;
  removed: boolean;
}) {
  const router = useRouter();
  const { signIn, updatePrefs } = useSession();
  const queue = useScanQueue();

  const [serverUrl, setServerUrl] = useState(initialServerUrl);
  const [code, setCode] = useState('');
  const [deviceName, setDeviceName] = useState(initialDeviceName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const url = normalizeServerUrl(serverUrl);
    const name = deviceName.trim().slice(0, DEVICE_NAME_MAX);
    if (!url || !code.trim() || !name) {
      setError('Enter the server address, setup code and device name.');
      return;
    }
    if (!/^[a-z0-9]{8}$/i.test(code.replace(/[\s-]/g, ''))) {
      setError('The setup code has 8 letters or numbers, like ABCD-EFGH.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const result = await api.enroll(url, code.trim(), name);
      // Scans queued for a different website must not be sent to this one.
      if (initialServerUrl && initialServerUrl !== url) await scanQueue.clearAll();
      await updatePrefs({ lastServerUrl: url, lastDeviceName: name });
      await signIn({
        serverUrl: url,
        token: result.token,
        deviceId: result.device.id,
        deviceName: result.device.name,
        school: result.school,
      });
      setCode('');
      router.replace('/scan');
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        setError(e.data?.message ?? 'That setup code is wrong or has expired. Create a new one on the website.');
      } else {
        setError(e instanceof Error ? e.message : 'Setup failed.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>SMNHS Attendance Scanner</Text>
          <Text style={styles.subtitle}>Set this device up once with a setup code. After that it stays on the scanner screen.</Text>

          {removed && (
            <View style={styles.notice}>
              <Text style={styles.noticeText}>
                This scanner was removed on the website. Ask an administrator for a new setup code.
              </Text>
            </View>
          )}
          {queue.items.length > 0 && (
            <View style={styles.notice}>
              <Text style={styles.noticeText}>
                {queue.items.length} scan{queue.items.length === 1 ? ' is' : 's are'} saved on this device and will be sent
                once it is set up again on the same website.
              </Text>
            </View>
          )}

          <View style={styles.card}>
            <Field label="Server address" hint="The address of the SMNHS attendance website">
              <TextInput
                style={styles.input}
                value={serverUrl}
                onChangeText={setServerUrl}
                placeholder="https://attendance.example.edu.ph"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
              />
            </Field>
            <Field label="Setup code" hint="On the website: Scanner devices → Add device.">
              <TextInput
                style={[styles.input, styles.codeInput]}
                value={code}
                onChangeText={setCode}
                placeholder="ABCD-EFGH"
                autoCapitalize="characters"
                autoCorrect={false}
                autoComplete="off"
                maxLength={20}
                onSubmitEditing={submit}
              />
            </Field>
            <Field label="Device name" hint="Shown on the website so admins can tell scanners apart">
              <TextInput style={styles.input} value={deviceName} onChangeText={setDeviceName} maxLength={DEVICE_NAME_MAX} />
            </Field>

            {error && <Text style={styles.error}>{error}</Text>}

            <Pressable
              style={({ pressed }) => [styles.button, (pressed || busy) && { opacity: 0.7 }]}
              onPress={submit}
              disabled={busy}
              accessibilityRole="button"
            >
              {busy ? <ActivityIndicator color={colors.white} /> : <Text style={styles.buttonText}>Set up scanner</Text>}
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <View style={{ marginBottom: 16 }}>
      <Text style={styles.label}>{label}</Text>
      {children}
      {hint && <Text style={styles.hint}>{hint}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.primary },
  container: { flexGrow: 1, justifyContent: 'center', padding: 24, maxWidth: 520, width: '100%', alignSelf: 'center' },
  title: { color: colors.white, fontSize: 26, fontWeight: '700', textAlign: 'center' },
  subtitle: { color: '#dbe4f5', fontSize: 15, textAlign: 'center', marginTop: 8, marginBottom: 24 },
  notice: { backgroundColor: '#fff4e0', borderRadius: 10, padding: 12, marginBottom: 12 },
  noticeText: { color: colors.warning, fontSize: 14, fontWeight: '600' },
  card: { backgroundColor: colors.white, borderRadius: 12, padding: 20 },
  label: { fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6 },
  hint: { fontSize: 12, color: colors.muted, marginTop: 4 },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.text,
  },
  codeInput: { fontSize: 22, letterSpacing: 3, fontWeight: '700', fontVariant: ['tabular-nums'] },
  error: { color: colors.danger, marginBottom: 12, fontSize: 14 },
  button: { backgroundColor: colors.primary, borderRadius: 8, paddingVertical: 14, alignItems: 'center' },
  buttonText: { color: colors.white, fontSize: 16, fontWeight: '700' },
});
