// Responses Service
// Handles poll response submission and validation

import { HttpError } from '../http.ts';
import { Env, SubmitResponseRequest, Participant, Answer } from '../types';
import { generateUUID } from '../utils';
import { validateAnswers } from '../validation.ts';
import { extendMagicLinks, getPollById } from './polls';

/**
 * Check if a session has already submitted a response to this poll
 */
export async function hasParticipated(
  env: Env,
  pollId: string,
  sessionId: string
): Promise<boolean> {
  const result = await env.DB.prepare(
    'SELECT id FROM participants WHERE poll_id = ? AND session_id = ?'
  )
    .bind(pollId, sessionId)
    .first();

  return result !== null;
}

/**
 * Submit poll responses in one transaction.
 * A concurrent duplicate hits the participants unique key and rolls back.
 */
export async function submitResponse(
  env: Env,
  request: SubmitResponseRequest
): Promise<{ success: boolean; participantId: string }> {
  const poll = await getPollById(env, request.pollId);
  if (!poll) {
    throw new HttpError('Poll not found', 404);
  }

  const answers = validateAnswers(poll.questions, request.answers);
  if (await hasParticipated(env, request.pollId, request.sessionId)) {
    throw new HttpError('This session has already submitted a response to this poll', 409);
  }

  const participantId = generateUUID();
  const statements = [
    env.DB.prepare(
      `INSERT INTO participants (id, poll_id, session_id, joined_at, submitted_at, has_submitted)
       VALUES (?, ?, ?, datetime('now'), datetime('now'), 1)`
    ).bind(participantId, request.pollId, request.sessionId),
    ...answers.map(answer =>
      env.DB.prepare(
        `INSERT INTO answers (id, participant_id, question_id, poll_id, answer_value, created_at)
         VALUES (?, ?, ?, ?, ?, datetime('now'))`
      ).bind(
        generateUUID(),
        participantId,
        answer.questionId,
        request.pollId,
        JSON.stringify(answer.answerValue)
      )
    ),
    env.DB.prepare(
      `UPDATE polls
       SET is_locked = 1,
           total_participants = total_participants + 1,
           last_accessed = datetime('now')
       WHERE id = ?`
    ).bind(request.pollId),
  ];

  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (isUniqueConstraint(error)) {
      throw new HttpError('This session has already submitted a response to this poll', 409);
    }
    throw error;
  }

  try {
    await extendMagicLinks(env, request.pollId);
  } catch (error) {
    console.error('Failed to refresh magic links:', error);
  }

  return { success: true, participantId };
}

function isUniqueConstraint(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('UNIQUE constraint failed');
}

/**
 * Get participant by ID
 */
export async function getParticipant(
  env: Env,
  participantId: string
): Promise<Participant | null> {
  const result = await env.DB.prepare(
    'SELECT * FROM participants WHERE id = ?'
  )
    .bind(participantId)
    .first();

  if (!result) return null;

  return {
    id: String(result.id),
    pollId: String(result.poll_id),
    sessionId: String(result.session_id),
    joinedAt: String(result.joined_at),
    submittedAt: result.submitted_at ? String(result.submitted_at) : undefined,
    hasSubmitted: Number(result.has_submitted) === 1,
  };
}

/**
 * Get all answers for a participant
 */
export async function getParticipantAnswers(
  env: Env,
  participantId: string
): Promise<Answer[]> {
  const result = await env.DB.prepare(
    'SELECT * FROM answers WHERE participant_id = ?'
  )
    .bind(participantId)
    .all();

  return (result.results || []).flatMap((row) => {
    const answerValue = parseAnswerValue(row.answer_value);
    if (!answerValue) return [];
    return [{
      id: String(row.id),
      participantId: String(row.participant_id),
      questionId: String(row.question_id),
      pollId: String(row.poll_id),
      answerValue,
      createdAt: String(row.created_at),
    }];
  });
}

function parseAnswerValue(raw: unknown): Answer['answerValue'] | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as Answer['answerValue'];
    if (!parsed || typeof parsed !== 'object' || !('value' in parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}
