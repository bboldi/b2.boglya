import { createAuthClient } from 'better-auth/react';
import { passkeyClient } from '@better-auth/passkey/client';
import { oauthProviderClient } from '@better-auth/oauth-provider/client';
export const authClient = createAuthClient({ disableDefaultFetchPlugins: true, fetchOptions: { credentials: 'same-origin', cache: 'no-store' }, plugins: [passkeyClient(), oauthProviderClient()] });
