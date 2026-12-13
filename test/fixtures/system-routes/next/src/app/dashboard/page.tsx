'use client';

import { useRouter } from 'next/navigation';

export default function Dashboard({ ok }: { ok: boolean }) {
  const router = useRouter();
  const { replace } = useRouter();
  const go = () => router.push(ok ? '/about' : '/legacy');
  const leave = () => replace('/users');
  const prefetch = () => router.prefetch('/nope-prefetch');
  return <button onClick={go}>Go</button>;
}
