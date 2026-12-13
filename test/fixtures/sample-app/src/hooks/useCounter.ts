import { useCallback, useState } from 'react';

/** Counter state with increment and reset helpers. */
export function useCounter(initial = 0) {
  const [count, setCount] = useState(initial);
  const increment = useCallback(() => setCount((c) => c + 1), []);
  const reset = () => setCount(initial);
  return { count, increment, reset };
}
