import { router as appRouter } from 'expo-router';

export function Nav() {
  return <Button onPress={() => appRouter.push('/onboard/welcome')} />;
}

export function open(path: string) {
  appRouter.push(path);
  appRouter.push('/nowhere');
}
