// Polls Service
// Handles CRUD operations for polls and questions in D1

import { HttpError } from '../http.ts';
import { Env, Poll, Question } from '../types';
import { generateUUID } from '../utils';
import { LIMITS, validateCreatePoll } from '../validation.ts';
import {
  allocateMagicLinks,
  deleteMagicLinks,
  MagicLinkCodes,
  refreshMagicLinks,
  storeMagicLinks,
} from './magicLinks';

/**
 * Create a new poll with questions.
 * The D1 writes commit together. KV links are stored afterwards and removed
 * again, along with the poll, if storing them fails.
 */
export async function createPoll(
  env: Env,
  request: unknown
): Promise<{ poll: Poll; magicLinks: MagicLinkCodes }> {
  const validated = validateCreatePoll(request);
  const pollId = generateUUID();
  const magicLinks = await allocateMagicLinks(env);

  const statements = [
    env.DB.prepare(
      `INSERT INTO polls (id, title, description, created_at, last_accessed, is_locked, total_participants, owner_code, viewer_code, taker_code)
       VALUES (?, ?, ?, datetime('now'), datetime('now'), 0, 0, ?, ?, ?)`
    ).bind(
      pollId,
      validated.title,
      validated.description ?? null,
      magicLinks.owner,
      magicLinks.viewer,
      magicLinks.taker
    ),
    ...validated.questions.map((question, index) => {
      const optionsJson = question.options ? JSON.stringify(question.options) : null;
      return env.DB.prepare(
        `INSERT INTO questions (id, poll_id, question_text, question_type, options, order_index)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(generateUUID(), pollId, question.questionText, question.questionType, optionsJson, index);
    }),
  ];

  try {
    await env.DB.batch(statements);
    await storeMagicLinks(env, pollId, magicLinks);
  } catch (error) {
    await deletePollRecords(env, pollId);
    throw error;
  }

  const poll = await getPollById(env, pollId);
  if (!poll) {
    throw new HttpError('Failed to retrieve created poll', 500);
  }

  return { poll, magicLinks };
}

/**
 * Get poll by ID with all questions
 */
export async function getPollById(env: Env, pollId: string): Promise<Poll | null> {
  const pollResult = await env.DB.prepare(
    'SELECT * FROM polls WHERE id = ?'
  )
    .bind(pollId)
    .first();

  if (!pollResult) return null;

  const questionsResult = await env.DB.prepare(
    'SELECT * FROM questions WHERE poll_id = ? ORDER BY order_index'
  )
    .bind(pollId)
    .all();

  const questions: Question[] = (questionsResult.results || []).map((row) => ({
    id: String(row.id),
    pollId: String(row.poll_id),
    questionText: String(row.question_text),
    questionType: row.question_type as Question['questionType'],
    options: parseOptions(row.options),
    orderIndex: Number(row.order_index),
  }));

  return {
    id: String(pollResult.id),
    title: String(pollResult.title),
    description: pollResult.description ? String(pollResult.description) : undefined,
    createdAt: String(pollResult.created_at),
    lastAccessed: String(pollResult.last_accessed),
    isLocked: Number(pollResult.is_locked) === 1,
    totalParticipants: Number(pollResult.total_participants),
    questions,
  };
}

/**
 * Update poll title or description while it has no responses.
 */
export async function updatePoll(
  env: Env,
  pollId: string,
  updates: { title?: string; description?: string }
): Promise<Poll | null> {
  const poll = await getPollById(env, pollId);
  if (!poll) return null;

  if (poll.isLocked) {
    throw new HttpError('Cannot update poll: poll is locked (has responses)');
  }

  const fields: string[] = [];
  const values: unknown[] = [];

  if (updates.title !== undefined) {
    if (typeof updates.title !== 'string' || updates.title.trim() === '') {
      throw new HttpError('Title cannot be empty');
    }
    const title = updates.title.trim();
    if (title.length > LIMITS.title) {
      throw new HttpError(`Title must be ${LIMITS.title} characters or fewer`);
    }
    fields.push('title = ?');
    values.push(title);
  }

  if (updates.description !== undefined) {
    if (typeof updates.description !== 'string') {
      throw new HttpError('Description must be text');
    }
    const description = updates.description.trim();
    if (description.length > LIMITS.description) {
      throw new HttpError(`Description must be ${LIMITS.description} characters or fewer`);
    }
    fields.push('description = ?');
    values.push(description || null);
  }

  if (fields.length === 0) return poll;

  fields.push(`last_accessed = datetime('now')`);
  values.push(pollId);

  await env.DB.prepare(
    `UPDATE polls SET ${fields.join(', ')} WHERE id = ?`
  )
    .bind(...values)
    .run();

  await extendMagicLinks(env, pollId);
  return getPollById(env, pollId);
}

/**
 * Delete poll, dependent rows, and magic links.
 */
export async function deletePoll(env: Env, pollId: string): Promise<boolean> {
  const links = await getPollMagicLinks(env, pollId);
  if (!links) return false;

  await deletePollRecords(env, pollId);
  await deleteMagicLinks(env, [links.owner, links.viewer, links.taker]);
  return true;
}

async function deletePollRecords(env: Env, pollId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM answers WHERE poll_id = ?').bind(pollId),
    env.DB.prepare('DELETE FROM participants WHERE poll_id = ?').bind(pollId),
    env.DB.prepare('DELETE FROM questions WHERE poll_id = ?').bind(pollId),
    env.DB.prepare('DELETE FROM polls WHERE id = ?').bind(pollId),
  ]);
}

const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * Record that a poll was used, at most once an hour, and extend its magic links.
 * A fresh poll is only read, so a viewer refreshing every few seconds does not write.
 */
export async function touchPoll(env: Env, pollId: string): Promise<void> {
  const row = await env.DB.prepare(
    'SELECT created_at, last_accessed FROM polls WHERE id = ?'
  )
    .bind(pollId)
    .first();

  if (!row) return;

  const createdAt = String(row.created_at);
  const lastAccessed = String(row.last_accessed);
  if (createdAt.includes('T') || lastAccessed.includes('T')) {
    await env.DB.prepare(
      `UPDATE polls
       SET created_at = datetime(replace(substr(created_at, 1, 19), 'T', ' ')),
           last_accessed = datetime(replace(substr(last_accessed, 1, 19), 'T', ' '))
       WHERE id = ?`
    )
      .bind(pollId)
      .run();
  }

  const accessedAt = parseUtcTimestamp(lastAccessed);
  if (Number.isFinite(accessedAt) && Date.now() - accessedAt < ONE_HOUR_MS) {
    return;
  }

  await env.DB.prepare(
    `UPDATE polls SET last_accessed = datetime('now') WHERE id = ?`
  )
    .bind(pollId)
    .run();

  try {
    await extendMagicLinks(env, pollId);
  } catch (error) {
    console.error('Failed to refresh magic links:', error);
  }
}

function parseUtcTimestamp(value: string): number {
  const trimmed = value.trim();
  if (trimmed.includes('T')) {
    return Date.parse(trimmed.endsWith('Z') ? trimmed : `${trimmed}Z`);
  }
  return Date.parse(`${trimmed.replace(' ', 'T')}Z`);
}

/**
 * Rewrite KV magic links with a fresh 30-day TTL.
 */
export async function extendMagicLinks(env: Env, pollId: string): Promise<void> {
  const links = await getPollMagicLinks(env, pollId);
  if (!links) return;
  await refreshMagicLinks(env, pollId, links);
}

/**
 * Copy poll to create a new one with new magic links (no responses)
 */
export async function copyPoll(
  env: Env,
  sourcePollId: string
): Promise<{ poll: Poll; magicLinks: MagicLinkCodes } | null> {
  const sourcePoll = await getPollById(env, sourcePollId);
  if (!sourcePoll) return null;

  const suffix = ' (Copy)';
  const title = `${sourcePoll.title.slice(0, LIMITS.title - suffix.length)}${suffix}`;

  return createPoll(env, {
    title,
    description: sourcePoll.description,
    questions: sourcePoll.questions.map(question => ({
      questionText: question.questionText,
      questionType: question.questionType,
      options: question.options,
    })),
  });
}

/**
 * Get magic link codes for a poll from the database
 */
export async function getPollMagicLinks(env: Env, pollId: string): Promise<MagicLinkCodes | null> {
  const result = await env.DB.prepare(
    'SELECT owner_code, viewer_code, taker_code FROM polls WHERE id = ?'
  )
    .bind(pollId)
    .first();

  if (!result || !result.owner_code || !result.viewer_code || !result.taker_code) {
    return null;
  }

  return {
    owner: String(result.owner_code),
    viewer: String(result.viewer_code),
    taker: String(result.taker_code),
  };
}

function parseOptions(raw: unknown): string[] | undefined {
  if (typeof raw !== 'string' || raw === '') return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const options = parsed.filter((option): option is string => typeof option === 'string');
    return options.length > 0 ? options : undefined;
  } catch {
    return undefined;
  }
}
