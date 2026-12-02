import { useEffect, useState, type SetStateAction } from 'react';
const states = new Map<string, { seq: number; value: unknown }>();
/** Tab memory only. Spec revisions invalidate field references and date/filter context. */
export function useViewState<T>(key: string, seq: number, initial: T) {
  const [state, setState] = useState<T>(() => states.get(key)?.seq === seq ? states.get(key)!.value as T : initial);
  useEffect(() => { if (states.get(key)?.seq !== seq) { states.delete(key); setState(initial); } }, [key, seq]);
  function set(next: SetStateAction<T>) {
    setState(current => {
      const value = next instanceof Function ? next(current) : next;
      states.set(key, { seq, value });
      return value;
    });
  }
  return [state, set] as const;
}
export function clearViewState(prefix = '') { for (const key of states.keys()) if (key.startsWith(prefix)) states.delete(key); }
