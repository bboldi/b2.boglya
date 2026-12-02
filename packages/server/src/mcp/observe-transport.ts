import { isJSONRPCErrorResponse, isJSONRPCRequest, isJSONRPCResultResponse, type Server } from '@modelcontextprotocol/server';
import { activeMcpCall, type observeMcpRequest } from '../observation.ts';

/** Scope each SDK dispatch, including legacy batches. The SDK remains in charge of validation and transport. */
export function observeTransport(server: Server, observation: ReturnType<typeof observeMcpRequest>) {
  const connect = server.connect.bind(server);
  server.connect = async (transport) => {
    const pending = new Set<ReturnType<typeof observation.begin>>();
    const send = transport.send.bind(transport);
    transport.send = (message, options) => {
      const call = activeMcpCall();
      if (call && (isJSONRPCErrorResponse(message) || isJSONRPCResultResponse(message)) && message.id === call.requestId && pending.delete(call)) {
        if ('error' in message) call.finish('protocol_error', message.error.code);
        else if (message.result.isError === true) call.finish('tool_error', call.toolError ?? (call.enteredTool ? 'INTERNAL_ERROR' : 'VALIDATION_ERROR'));
        else call.finish('ok');
      }
      return send(message, options);
    };
    await connect(transport);
    const receive = transport.onmessage;
    transport.onmessage = (message, extra) => {
      if (!isJSONRPCRequest(message)) { receive?.(message, extra); return; }
      const call = observation.begin(message);
      pending.add(call);
      observation.run(call, () => receive?.(message, extra));
    };
    const close = transport.onclose;
    transport.onclose = () => {
      for (const call of pending) call.finish('http_error', 'TRANSPORT_CLOSED');
      pending.clear();
      close?.();
    };
  };
}
