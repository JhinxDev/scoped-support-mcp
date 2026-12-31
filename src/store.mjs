// Audit log (one JSON object per line) and proposed replies (one file each), shared by
// every process that uses the same data directory.
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PROPOSAL_ID = /^prop_[a-f0-9]{16}$/;

export function createStore(directory) {
  const proposals = join(directory, 'proposals');
  const auditPath = join(directory, 'audit.jsonl');
  mkdirSync(proposals, { recursive: true, mode: 0o700 });

  // A crash can leave half a line. Start on a fresh one so the next entry survives.
  try {
    const file = openSync(auditPath, 'r');
    try {
      const { size } = fstatSync(file);
      const last = Buffer.alloc(1);
      if (size > 0 && readSync(file, last, 0, 1, size - 1) === 1 && last[0] !== 10) appendFileSync(auditPath, '\n');
    } finally { closeSync(file); }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const pathOf = (id, extension) => {
    if (!PROPOSAL_ID.test(id)) throw new Error('Invalid proposal id');
    return join(proposals, `${id}.${extension}`);
  };
  const readJson = path => {
    try { return JSON.parse(readFileSync(path, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
  };

  return {
    directory,
    auditPath,

    /** Throws when the entry cannot be written; callers must then release nothing. */
    appendAudit(entry) {
      appendFileSync(auditPath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    },

    /** Oldest first. Unreadable lines are skipped and counted. */
    readAudit() {
      let text = '';
      try { text = readFileSync(auditPath, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const entries = [];
      let skipped = 0;
      for (const line of text.split('\n')) {
        if (!line) continue;
        try { entries.push(JSON.parse(line)); } catch { skipped++; }
      }
      return { entries, skipped };
    },

    saveProposal(proposal) {
      const path = pathOf(proposal.id, 'json');
      const temporary = `${path}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify(proposal), { mode: 0o600 });
      for (let attempt = 0; ; attempt++) {
        try { renameSync(temporary, path); return; }
        catch (error) {
          // Windows refuses the swap for a moment while another process reads the file.
          if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
      }
    },

    getProposal(id) {
      return PROPOSAL_ID.test(id) ? readJson(pathOf(id, 'json')) : null;
    },

    listProposals() {
      return readdirSync(proposals)
        .filter(name => name.endsWith('.json') && PROPOSAL_ID.test(name.slice(0, -5)))
        .map(name => readJson(join(proposals, name)))
        .filter(Boolean)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    /** Exactly one caller, in any process, gets true for a given proposal. */
    claim(id) {
      try { closeSync(openSync(pathOf(id, 'claim'), 'wx', 0o600)); return true; }
      catch (error) { if (error.code === 'EEXIST') return false; throw error; }
    },

    release(id) { rmSync(pathOf(id, 'claim'), { force: true }); },

    removeProposal(id) { rmSync(pathOf(id, 'json'), { force: true }); },
  };
}
