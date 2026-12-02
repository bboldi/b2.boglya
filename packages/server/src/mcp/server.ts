import { internalFailure } from '../log.ts';
import { getRequestListener, RequestError } from '@hono/node-server';
import { createMcpHandler, McpServer, readRequestBody } from '@modelcontextprotocol/server';
import { LEVELS, resolveBearer } from '../auth/connections.ts';
import { mcpBuildVersion, readBuildIdentity } from '../build.ts';
import type { Actor, Grant } from '../domain/policy.ts';
import type { HttpDeps } from '../http/security.ts';
import { observeMcpRequest, type McpObserver } from '../observation.ts';
import { observeTransport } from './observe-transport.ts';
import { builtInRegistry, prepareTools, type ToolRegistry } from './tools.ts';
import { rateLimit } from './rateLimit.ts';
import { resources } from './resources.ts';
import { loadGuide } from './guide.ts';

const guide = loadGuide();
const served = resources();
type Agent = Extract<Actor, { via: 'agent' }>;

export function mcpHandler(deps: HttpDeps, { registry = builtInRegistry, observer = deps.observer }: { registry?: ToolRegistry; observer?: McpObserver } = {}) {
  const tools = prepareTools(registry, deps, rateLimit());
  const { db, auth, cfg } = deps;
  const version = mcpBuildVersion(deps.buildIdentity ?? readBuildIdentity());
  const origin = cfg.publicUrl.origin;
  const challenge = (grant?: Grant) => `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource", ${grant ? 'error="insufficient_scope", ' : ''}scope="${(grant ? LEVELS[grant] : [...LEVELS.build, 'offline_access']).join(' ')}"`;
  const handler = createMcpHandler(({ authInfo }) => {
    const actor = authInfo!.extra!.actor as Agent;
    const server = new McpServer({ name: 'boglya', version });
    const observation = authInfo!.extra!.observation as ReturnType<typeof observeMcpRequest> | undefined;
    if (observation) observeTransport(server.server, observation);
    tools.register(server, actor);
    server.registerPrompt('boglya_guide', { description: 'Build and use a Boglya App with the current tools and feature limits.' }, () => ({ messages: [{ role: 'user', content: { type: 'text', text: guide } }] }));
    server.registerResource('Boglya guide', 'boglya://guide', { description: 'How to question the person, write the Brief and build an App; how to use Records and Actions; access rules and current limits.', mimeType: 'text/markdown' }, () => ({ contents: [{ uri: 'boglya://guide', mimeType: 'text/markdown', text: guide }] }));
    for (const r of served) server.registerResource(r.name, r.uri, { description: r.description, mimeType: r.mimeType }, () => ({ contents: [{ uri: r.uri, mimeType: r.mimeType, text: r.text }] }));
    return server;
  });
  const listener = getRequestListener(async (request) => {
    const observation = observer && request.method === 'POST' ? observeMcpRequest(observer) : undefined;
    let body: unknown;
    const reject = (response: Response, code: number | string = response.status, outcome: 'http_error' | 'protocol_error' = 'http_error') => {
      observation?.reject(body, response.status, code, outcome);
      return response;
    };
    try {
      // TODO(research): Correlate denials that precede body parsing using the client trace.
      if (request.headers.get('host')?.toLowerCase() !== cfg.publicUrl.host || request.headers.has('origin') && request.headers.get('origin') !== origin) {
        return reject(Response.json({ error: { code: 'FORBIDDEN', message: 'Invalid Host or Origin' } }, { status: 403 }), 'FORBIDDEN');
      }
      const resolve = () => resolveBearer(db, auth, request.headers.get('authorization') ?? undefined, `${origin}/mcp`);
      let actor = await resolve();
      if (!actor || actor.via !== 'agent') return reject(new Response(null, { status: 401, headers: { 'www-authenticate': challenge() } }));
      observation?.setActor(actor);
      // Check the whole request before dispatch, even when a protocol revision rejects batches itself.
      if (request.method === 'POST') {
        const read = await readRequestBody(request);
        if (read.tooLarge) return reject(new Response(null, { status: 413 }));
        try { body = JSON.parse(read.text); }
        catch { return reject(Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 }), -32700, 'protocol_error'); }
      }
      // Receiving the body can wait indefinitely; recheck live authorization before dispatch.
      if (request.method === 'POST') actor = await resolve();
      if (!actor || actor.via !== 'agent') return reject(new Response(null, { status: 401, headers: { 'www-authenticate': challenge() } }));
      observation?.setActor(actor);
      for (const message of Array.isArray(body) ? body : [body]) {
        const name = message?.method === 'tools/call' ? message.params?.name : undefined;
        // The SDK handles names outside the active registry as protocol errors.
        const required = typeof name === 'string' ? tools.grants.get(name) : undefined;
        if (required && LEVELS[actor.grant].length < LEVELS[required].length) return reject(new Response(null, { status: 403, headers: { 'www-authenticate': challenge(required) } }), 'INSUFFICIENT_GRANT');
      }
      const response = await handler.fetch(request, { parsedBody: body, authInfo: { token: '', clientId: actor.connectionId, scopes: LEVELS[actor.grant], extra: { actor, observation } } });
      if (response.status >= 500) internalFailure('MCP request failed');
      if (observation && response.status >= 400) {
        // The SDK sends JSON-RPC errors as HTTP 400 when it rejects a body before dispatch.
        const payload = response.status === 400 ? await response.clone().json().catch(() => null) : null;
        if (typeof payload?.error?.code === 'number') return reject(response, payload.error.code, 'protocol_error');
        return reject(response);
      }
      return response;
    } catch (error) {
      if (observation) {
        const status = error instanceof RequestError ? 400 : 500;
        observation.reject(body, status, status, 'http_error');
      }
      throw error;
    }
  }, { errorHandler: (error) => {
    if (error instanceof RequestError) return new Response(null, { status: 400 });
    internalFailure('MCP request failed');
    return new Response(null, { status: 500 });
  } });
  return Object.assign(listener, { close: () => handler.close() });
}
