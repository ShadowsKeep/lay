import { router } from 'expo-router';

export default function Welcome() {
  router.push('./pin');
  router.push('./nothing-here');
  return null;
}
