import { router, type Href } from 'expo-router';

const SETTINGS = '/settings';

export default function Home({ id }: { id: string }) {
  const openProfile = () => router.push('/profile/123');
  const openMine = () => router.push(`/profile/${id}`);
  const openParams = () => router.navigate({ pathname: '/profile/[id]', params: { id } });
  const openSettings = () => router.dismissTo(SETTINGS as Href);
  const openTypo = () => router.push('/profle/1?from=home');
  return null;
}
