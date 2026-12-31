// All settings come from the environment. Anything unclear stops the server.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { organizations } from '../fixtures/data.mjs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIN_SECRET = 16;

export class ConfigError extends Error {}

function integer(env, name, fallback, min, max) {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < min || value > max) throw new ConfigError(`${name} must be a whole number from ${min} to ${max}`);
  return value;
}

function secret(env, name) {
  const value = env[name]?.trim();
  if (!value) return '';
  if (value.length < MIN_SECRET) throw new ConfigError(`${name} must be at least ${MIN_SECRET} characters`);
  return value;
}

export function loadConfig(env = process.env) {
  const apiUrl = env.SUPPORT_API_URL?.trim() ?? '';
  const apiToken = env.SUPPORT_API_TOKEN?.trim() ?? '';
  if (apiUrl && !apiToken) throw new ConfigError('SUPPORT_API_TOKEN is required when SUPPORT_API_URL is set');

  // With a real API there is no default: the wrong organization must never be a fallback.
  const tenant = env.SUPPORT_TENANT?.trim() || (apiUrl ? '' : 'org_harbor');
  if (!tenant) throw new ConfigError('SUPPORT_TENANT is required when SUPPORT_API_URL is set');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(tenant)) throw new ConfigError('SUPPORT_TENANT may contain letters, digits, "_" and "-" only');

  const writes = env.SUPPORT_WRITES?.trim() || 'off';
  if (writes !== 'off' && writes !== 'approval') throw new ConfigError('SUPPORT_WRITES must be "off" or "approval"');

  const mcpToken = secret(env, 'SUPPORT_MCP_TOKEN');
  const operatorKey = secret(env, 'SUPPORT_OPERATOR_KEY');
  if (mcpToken && mcpToken === operatorKey) {
    throw new ConfigError('SUPPORT_MCP_TOKEN and SUPPORT_OPERATOR_KEY must differ, or the assistant could approve its own replies');
  }

  return {
    tenant,
    tenantName: env.SUPPORT_TENANT_NAME?.trim() || (!apiUrl && organizations[tenant]) || tenant,
    writes,
    apiUrl,
    apiToken,
    dataDir: resolve(env.SUPPORT_DATA_DIR?.trim() || resolve(ROOT, '.support-data')),
    rateLimit: integer(env, 'SUPPORT_RATE_LIMIT', 30, 1, 600),
    port: integer(env, 'SUPPORT_PORT', 8787, 0, 65535),
    mcpToken,
    operatorKey,
  };
}
