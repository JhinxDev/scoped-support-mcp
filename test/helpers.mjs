import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHelpdesk } from '../fixtures/helpdesk.mjs';
import { createApp } from '../src/app.mjs';
import { loadConfig } from '../src/config.mjs';

export const root = fileURLToPath(new URL('..', import.meta.url));
export const cliPath = join(root, 'src', 'cli.mjs');

export function tempDir(t) {
  const directory = mkdtempSync(join(tmpdir(), 'scoped-support-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** An app on a fresh data folder with its own synthetic helpdesk. */
export async function makeApp(t, env = {}, options = {}) {
  const app = await createApp(loadConfig({ SUPPORT_DATA_DIR: tempDir(t), ...env }), options);
  t.after(app.close);
  return app;
}

/** A helpdesk owned by the test, for several apps or processes that share one. */
export async function makeHelpdesk(t) {
  const helpdesk = await startHelpdesk();
  t.after(helpdesk.close);
  const env = { SUPPORT_API_URL: helpdesk.url, SUPPORT_API_TOKEN: helpdesk.token, SUPPORT_TENANT: 'org_harbor' };
  return { helpdesk, env };
}

export const payload = result => result.structuredContent ?? JSON.parse(result.content[0].text);

export async function call(app, name, args, options) {
  return payload(await app.gateway.call(name, args, options));
}

export const posts = helpdesk => helpdesk.requests.filter(request => request.method === 'POST').length;
export const replies = (helpdesk, id) => helpdesk.ticket(id).comments.filter(comment => comment.id).length;

/** A throwaway credential for one test run, so none is ever written in the repository. */
export const testSecret = label => `${label}-${randomBytes(12).toString('hex')}`;

export const DRAFT = 'Hi Maya, I have asked billing to refund the second charge.';

export async function propose(app, ticket_id = 'HP-1042', body = DRAFT) {
  const data = await call(app, 'propose_reply', { ticket_id, body });
  if (!data.proposal) throw new Error(`propose_reply failed: ${data.error}`);
  return data.proposal.id;
}
