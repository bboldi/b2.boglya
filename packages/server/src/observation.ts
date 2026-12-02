import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { afterCommit } from './db/tx.ts';
import type { Actor } from './domain/policy.ts';
import { internalFailure } from './log.ts';

export type McpMutation =
  | { kind: 'app_spec_version' | 'app_setting_event'; appId: string; seq: number }
  | { kind: 'record_event'; appId: string; recordId: string; seq: number };
export type McpCall = Readonly<{
  requestId: string | number | null; callId: string; method: string | null; tool: string | null;
  startedAt: string; durationMs: number; outcome: 'ok' | 'tool_error' | 'protocol_error' | 'http_error';
  errorCode: string | number | null; httpStatus?: number; personId: string | null; connectionId: string | null;
  mutations: readonly McpMutation[];
}>;
export type McpObserver = (call: McpCall) => void | Promise<void>;

type Call = {
  requestId: McpCall['requestId']; enteredTool?: boolean; toolError?: string; finished?: boolean; mutations: McpMutation[];
  finish: (outcome: McpCall['outcome'], errorCode?: McpCall['errorCode'], httpStatus?: number) => void;
};

let calls: AsyncLocalStorage<Call> | undefined;
export function activeMcpCall() {
  const call = calls?.getStore();
  return call?.finished ? undefined : call;
}

export function observeMutation(kind: McpMutation['kind'], appId: string, seq: number, recordId?: string) {
  const call = activeMcpCall();
  if (!call) return;
  afterCommit(() => call.mutations.push(kind === 'record_event' ? { kind, appId, seq, recordId: recordId! } : { kind, appId, seq }));
}

export function observeMcpRequest(observer: McpObserver) {
  const storage = calls ??= new AsyncLocalStorage<Call>();
  const startedAt = new Date().toISOString(), start = performance.now();
  let actor: Extract<Actor, { via: 'agent' }> | undefined;
  let dispatched = false;
  function begin(message: unknown) {
    const { id, method: rawMethod, params } = (message ?? {}) as { id?: unknown; method?: unknown; params?: { name?: unknown } };
    const requestId = typeof id === 'number' || typeof id === 'string' ? id : null;
    const method = typeof rawMethod === 'string' ? rawMethod : null;
    const tool = method === 'tools/call' && typeof params?.name === 'string' ? params.name : null;
    const callId = randomUUID(), mutations: McpMutation[] = [];
    const call: Call = { requestId, mutations, finish(outcome, errorCode = null, httpStatus) {
      call.finished = true;
      const event: McpCall = { requestId, callId, method, tool, startedAt, durationMs: performance.now() - start,
        outcome, errorCode, ...(httpStatus === undefined ? {} : { httpStatus }),
        personId: actor?.personId ?? null, connectionId: actor?.connectionId ?? null, mutations: [...mutations] };
      const failed = () => internalFailure('MCP observer failed');
      try { void storage.exit(() => observer(event))?.catch(failed); } catch { failed(); }
    } };
    return call;
  }
  return {
    setActor(value: typeof actor) { actor = value; },
    begin,
    reject(body: unknown, status: number, code: string | number, outcome: 'http_error' | 'protocol_error') {
      if (dispatched) return;
      for (const message of Array.isArray(body) && body.length ? body : [body]) begin(message).finish(outcome, code, status);
    },
    run(call: Call, receive: () => void) { dispatched = true; storage.run(call, receive); },
  };
}
