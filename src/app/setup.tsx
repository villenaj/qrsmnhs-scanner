import { Redirect, useRouter } from 'expo-router';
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
import { api, normalizeServerUrl } from '../lib/api';
import { useSession } from '../lib/session';
import { colors } from '../lib/theme';

// One-time device setup: an administrator enters the server address and signs in.
export default function Setup() {
  const { loading, session, prefs } = useSession();

  if (loading || session) {
    // Signed-in devices are sent on to the scanner by SetupForm / index.
    return (
      <View style={[styles.safe, { alignItems: 'center', justifyContent: 'center' }]}>
        {session ? <Redirect href="/scan" /> : <ActivityIndicator color={colors.white} size="large" />}
      </View>
    );
  }

  // Prefill with the last server and email used on this device.
  return <SetupForm initialServerUrl={prefs.lastServerUrl} initialEmail={prefs.lastEmail} />;
}

function SetupForm({ initialServerUrl, initialEmail }: { initialServerUrl: string; initialEmail: string }) {
  const router = useRouter();
  const { signIn, updatePrefs } = useSession();

  const [serverUrl, setServerUrl] = useState(initialServerUrl);
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [deviceName, setDeviceName] = useState('Gate scanner');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const url = normalizeServerUrl(serverUrl);
    if (!url || !email.trim() || !password) {
      setError('Enter the server address, email and password.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const result = await api.login(url, email.trim(), password, deviceName.trim() || 'Scanner');
      await updatePrefs({ lastServerUrl: url, lastEmail: email.trim() });
      await signIn({ serverUrl: url, token: result.token, username: result.user.username, school: result.school });
      setPassword('');
      router.replace('/scan');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign in failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>SMNHS Attendance Scanner</Text>
          <Text style={styles.subtitle}>
            An administrator signs this device in once. After that it stays on the scanner screen.
          </Text>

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
            <Field label="Administrator email">
              <TextInput
                style={styles.input}
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                textContentType="username"
              />
            </Field>
            <Field label="Password">
              <TextInput
                style={styles.input}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                textContentType="password"
                onSubmitEditing={submit}
              />
            </Field>
            <Field label="Device name" hint="Shown to admins so they can tell scanners apart">
              <TextInput style={styles.input} value={deviceName} onChangeText={setDeviceName} />
            </Field>

            {error && <Text style={styles.error}>{error}</Text>}

            <Pressable
              style={({ pressed }) => [styles.button, (pressed || busy) && { opacity: 0.7 }]}
              onPress={submit}
              disabled={busy}
              accessibilityRole="button"
            >
              {busy ? <ActivityIndicator color={colors.white} /> : <Text style={styles.buttonText}>Sign in scanner</Text>}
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
  error: { color: colors.danger, marginBottom: 12, fontSize: 14 },
  button: { backgroundColor: colors.primary, borderRadius: 8, paddingVertical: 14, alignItems: 'center' },
  buttonText: { color: colors.white, fontSize: 16, fontWeight: '700' },
});
