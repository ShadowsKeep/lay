import { Link, useRouter } from 'expo-router';

export default function Settings({ userId, base }: { userId: string; base: string }) {
  const nav = useRouter();
  const { replace } = useRouter();
  const step: string = 'pin';
  return (
    <>
      <Link href="/docs/getting/started">Docs</Link>
      <Link href="https://example.com/help">Web help</Link>
      <Link href="mailto:help@example.com">Mail</Link>
      <Link href={{ pathname: '/(tabs)', params: {} }}>Home</Link>
      <Button onPress={() => nav.push('/memberships')} />
      <Button onPress={() => replace('/onboard/pin')} />
      <Button onPress={() => nav.replace(`/onboard/${step === 'pin' ? 'pin' : 'welcome'}`)} />
      <Button onPress={() => nav.push(`/missing/${step}`)} />
      <Link href={`/profile/${userId}`}>Me</Link>
      <Button onPress={() => nav.push(`/nothing/${userId}`)} />
      <Button onPress={() => nav.push(`${base}/anything`)} />
      <Button onPress={() => nav.back()} />
      <Button onPress={() => nav.push('/old-home')} />
    </>
  );
}
