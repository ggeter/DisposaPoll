// Scheduled cleanup
// Deletes polls that haven't been accessed in 30+ days, including their magic links.

import { Env } from './types';
import { deleteMagicLinks } from './services/magicLinks';

const DELETE_CHUNK = 100;

export async function runCleanup(env: Env): Promise<number> {
  console.log('Running scheduled cleanup task at', new Date().toISOString());

  await env.DB.prepare(
    `UPDATE polls
     SET created_at = datetime(replace(substr(created_at, 1, 19), 'T', ' ')),
         last_accessed = datetime(replace(substr(last_accessed, 1, 19), 'T', ' '))
     WHERE instr(created_at, 'T') > 0 OR instr(last_accessed, 'T') > 0`
  ).run();

  const stale = await env.DB.prepare(
    `SELECT id, owner_code, viewer_code, taker_code
     FROM polls
     WHERE last_accessed < datetime('now', '-30 days')`
  ).all();

  const rows = stale.results ?? [];
  if (rows.length === 0) return 0;

  const ids = rows.map(row => String(row.id));
  const codes = rows.flatMap(row => [row.owner_code, row.viewer_code, row.taker_code])
    .filter((code): code is string => typeof code === 'string' && code.length > 0);

  for (let offset = 0; offset < ids.length; offset += DELETE_CHUNK) {
    const chunk = ids.slice(offset, offset + DELETE_CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM answers WHERE poll_id IN (${placeholders})`).bind(...chunk),
      env.DB.prepare(`DELETE FROM participants WHERE poll_id IN (${placeholders})`).bind(...chunk),
      env.DB.prepare(`DELETE FROM questions WHERE poll_id IN (${placeholders})`).bind(...chunk),
      env.DB.prepare(`DELETE FROM polls WHERE id IN (${placeholders})`).bind(...chunk),
    ]);
  }

  await deleteMagicLinks(env, codes);
  return ids.length;
}
