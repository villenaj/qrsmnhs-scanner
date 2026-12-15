import { Redirect } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';
import { useSession } from '../lib/session';
import { colors } from '../lib/theme';

// Sends the device to the scanner if it is signed in, otherwise to setup.
export default function Index() {
  const { loading, session } = useSession();

  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary }}>
        <ActivityIndicator color={colors.white} size="large" />
      </View>
    );
  }

  return <Redirect href={session ? '/scan' : '/setup'} />;
}
