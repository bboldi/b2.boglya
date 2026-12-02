import { pino, type DestinationStream } from 'pino';

export const createLog = (dest?: DestinationStream) =>
  pino({ redact: [
    'password', 'token', 'authorization', 'cookie', 'data', 'values',
    '*.password', '*.token', '*.authorization', '*.cookie', '*.data', '*.values',
    'req.headers.authorization', 'req.headers.cookie', '*.headers.authorization', '*.headers.cookie',
  ] }, dest);

export const log = createLog();
log.level = process.env.LOG_LEVEL ?? 'info';

// Increment independently of the configured log level; never accept exception data.
export let errorCount = 0;
export function internalFailure(message: string) {
  errorCount++;
  log.error(message);
}
