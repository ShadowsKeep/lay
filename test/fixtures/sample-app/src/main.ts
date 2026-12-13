import { fetchUser } from './services/api';

export async function bootstrap(): Promise<void> {
  const user = await fetchUser('u1');
  const { a } = await import('./services/cycleA');
  console.log(user.serialize(), a(3));
}

bootstrap();
