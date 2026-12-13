import { Link } from './Link';
import { useRouter } from 'expo-router';

export function Fake(router: { push(to: string): void }) {
  router.push('/not-navigation');
  const other = { push: (to: string) => to };
  other.push('/not-navigation-either');
  return <Link href="/not-expo" />;
}
