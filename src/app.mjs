// Wires configuration, adapter, store and gateway together. Without SUPPORT_API_URL it
// starts the built-in synthetic helpdesk and talks to it over HTTP like any vendor API.
import { join } from 'node:path';
import { startHelpdesk } from '../fixtures/helpdesk.mjs';
import { createAdapter } from './adapter.mjs';
import { createGateway } from './gateway.mjs';
import { createProposals } from './proposals.mjs';
import { createStore } from './store.mjs';
import { createHttpClient } from './upstream.mjs';

export async function createApp(config, { now = Date.now, log, timeoutMs } = {}) {
  const store = createStore(config.dataDir);
  const helpdesk = config.apiUrl ? null : await startHelpdesk({ statePath: join(config.dataDir, 'synthetic-helpdesk.json') });
  const http = createHttpClient({
    baseUrl: helpdesk?.url ?? config.apiUrl,
    token: helpdesk?.token ?? config.apiToken,
    timeoutMs,
  });
  const adapter = createAdapter({ http });
  return {
    config,
    store,
    helpdesk,
    gateway: createGateway({ config, adapter, store, now, log }),
    proposals: createProposals({ config, adapter, store, now }),
    close: async () => { await helpdesk?.close(); },
  };
}
