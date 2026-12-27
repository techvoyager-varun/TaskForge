import { useEffect, useEffectEvent, useState } from 'react';

// Poll one resource at a time. A mutation pauses reads and triggers a fresh read on completion.
export function useDetails<T>(
  id: string | undefined,
  busy: boolean,
  read: (id: string, signal: AbortSignal) => Promise<T>,
) {
  const [result, setResult] = useState<{ id: string; data?: T; error?: string }>();
  const load = useEffectEvent(read);
  useEffect(() => {
    if (!id) {
      setResult(undefined);
      return;
    }
    if (busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const data = await load(id, controller.signal);
        if (!controller.signal.aborted) setResult({ id, data });
      } catch (error) {
        if (!controller.signal.aborted)
          setResult((last) => ({
            id,
            data: last?.id === id ? last.data : undefined,
            error: (error as Error).message,
          }));
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [id, busy]);
  // Do not let an action for the new selection run against the old selection's details.
  return result?.id === id ? result : undefined;
}
