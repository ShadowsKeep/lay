import { Redirect } from 'expo-router';

export default function Index() {
  const paired = Math.random() > 0.5;
  return <Redirect href={paired ? '/(tabs)' : '/onboard/welcome'} />;
}
