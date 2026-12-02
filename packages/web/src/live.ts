import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
export function useLive(appId?: string) {
  const [status, setStatus] = useState<'connecting' | 'live' | 'reconnecting' | 'offline'>('connecting');
  const queries = useQueryClient();
  useEffect(() => {
    if (!appId) return;
    setStatus(navigator.onLine ? 'connecting' : 'offline');
    const offline = () => setStatus('offline');
    window.addEventListener('offline', offline);
    const source = new EventSource(`/api/apps/${appId}/events`);
    const recordKeys = [['records', appId], ['record'], ['trash', appId], ['history', appId]];
    const accessKeys = [...recordKeys, ['app', appId], ['me'], ['apps']];
    let active = true, generation = 0, running = false, urgentPending = false, recordPending = false, recordReady = false;
    let timer: ReturnType<typeof setTimeout> | undefined, cancellation = Promise.resolve();
    const clearRecords = () => {
      clearTimeout(timer); timer = undefined; recordPending = false; recordReady = false;
    };
    const refresh = async () => {
      if (!active || running) return;
      running = true;
      try {
        while (active && (urgentPending || recordReady)) {
          const urgent = urgentPending, current = generation;
          urgentPending = false; clearRecords();
          const keys = urgent ? accessKeys : recordKeys;
          // Urgent cancellation starts in the event handler, even during another refresh.
          await (urgent ? cancellation : Promise.all(keys.map(queryKey => queries.cancelQueries({ queryKey }))));
          if (!active || current !== generation) continue;
          // Wait for every read, including when one fails, before starting the trailing cycle.
          const results = await Promise.allSettled(keys.map(queryKey => queries.invalidateQueries({ queryKey }, { throwOnError: true })));
          if (!active || current !== generation) continue;
          if (results.some(result => result.status === 'rejected')) setStatus(navigator.onLine ? 'reconnecting' : 'offline');
          else if (!recordPending && source.readyState === EventSource.OPEN && navigator.onLine) setStatus('live');
        }
      } finally {
        running = false;
      }
    };
    const immediate = () => {
      if (!active) return;
      generation++; clearRecords(); urgentPending = true;
      // Never reuse reads authorized before a possible access change.
      cancellation = Promise.all(accessKeys.map(queryKey => queries.cancelQueries({ queryKey }))).then(() => {});
      void refresh();
    };
    const record = (event: Event) => {
      if (!active) return;
      let ordinary = false;
      try { ordinary = JSON.parse((event as MessageEvent<string>).data)?.accessChanged === false; } catch { /* Old or malformed events require fresh authorization. */ }
      if (!ordinary) return immediate();
      if (recordPending) return;
      recordPending = true;
      // A fixed window from the first event, also for the one pending trailing cycle.
      timer = setTimeout(() => { timer = undefined; recordReady = true; void refresh(); }, 50);
    };
    source.addEventListener('record', record);
    for (const event of ['settings', 'spec', 'reload', 'open']) source.addEventListener(event, immediate);
    source.addEventListener('error', () => { if (active) { setStatus(navigator.onLine ? 'reconnecting' : 'offline'); immediate(); } });
    return () => { active = false; generation++; urgentPending = false; clearRecords(); source.close(); window.removeEventListener('offline', offline); };
  }, [appId, queries]);
  return status;
}
