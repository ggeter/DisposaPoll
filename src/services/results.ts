// Results Service
// Aggregates and calculates poll results

import { aggregateByType, StoredAnswer } from '../aggregate.ts';
import { Env, PollResults, QuestionResult } from '../types';
import { getPollById } from './polls';

/**
 * Get aggregated results for a poll.
 * Access tracking is done by the route so a polling viewer does not write on every refresh.
 */
export async function getAggregatedResults(
  env: Env,
  pollId: string
): Promise<PollResults | null> {
  const poll = await getPollById(env, pollId);
  if (!poll) return null;

  const participantCountResult = await env.DB.prepare(
    'SELECT COUNT(*) as count FROM participants WHERE poll_id = ? AND has_submitted = 1'
  )
    .bind(pollId)
    .first<{ count: number }>();

  const totalResponses = Number(participantCountResult?.count ?? 0);

  const answersResult = await env.DB.prepare(
    'SELECT question_id, answer_value FROM answers WHERE poll_id = ?'
  )
    .bind(pollId)
    .all();

  const answersByQuestion = new Map<string, StoredAnswer[]>();
  for (const row of answersResult.results || []) {
    const parsed = parseStoredAnswer(row.answer_value);
    if (!parsed) continue;
    const questionId = String(row.question_id);
    const list = answersByQuestion.get(questionId) ?? [];
    list.push(parsed);
    answersByQuestion.set(questionId, list);
  }

  const questionResults: QuestionResult[] = poll.questions.map(question => ({
    questionId: question.id,
    questionText: question.questionText,
    questionType: question.questionType,
    results: aggregateByType(
      question.questionType,
      answersByQuestion.get(question.id) ?? [],
      question.options
    ),
  }));

  return {
    pollId,
    totalResponses,
    questionResults,
  };
}

function parseStoredAnswer(raw: unknown): StoredAnswer | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as { value?: unknown };
    if (!parsed || typeof parsed !== 'object') return null;
    return { value: parsed.value };
  } catch {
    return null;
  }
}
