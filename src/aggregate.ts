// Pure aggregation for poll results. Malformed stored answers are skipped.

import type { QuestionType, ResultData } from './types.ts';

export interface StoredAnswer {
  value: unknown;
}

function percentage(count: number, total: number): number {
  if (total <= 0) return 0;
  return (count / total) * 100;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function aggregateSingleChoice(answers: StoredAnswer[], options: string[] = []): ResultData {
  const optionCounts: Record<string, number> = {};
  for (const option of options) {
    optionCounts[option] = 0;
  }

  let total = 0;
  for (const answer of answers) {
    if (typeof answer.value !== 'string') continue;
    total += 1;
    optionCounts[answer.value] = (optionCounts[answer.value] || 0) + 1;
  }

  const percentages: Record<string, number> = {};
  for (const option of Object.keys(optionCounts)) {
    percentages[option] = percentage(optionCounts[option], total);
  }

  return { singleChoice: { optionCounts, percentages } };
}

export function aggregateMultipleChoice(answers: StoredAnswer[], options: string[] = []): ResultData {
  const optionCounts: Record<string, number> = {};
  for (const option of options) {
    optionCounts[option] = 0;
  }

  let respondents = 0;
  for (const answer of answers) {
    if (!Array.isArray(answer.value) || answer.value.some(value => typeof value !== 'string')) continue;
    respondents += 1;
    for (const value of new Set(answer.value as string[])) {
      optionCounts[value] = (optionCounts[value] || 0) + 1;
    }
  }

  const percentages: Record<string, number> = {};
  for (const option of Object.keys(optionCounts)) {
    percentages[option] = percentage(optionCounts[option], respondents);
  }

  return { multipleChoice: { optionCounts, percentages } };
}

export function aggregateText(answers: StoredAnswer[]): ResultData {
  const responses = answers
    .map(answer => answer.value)
    .filter((value): value is string => typeof value === 'string');

  return { text: { responses } };
}

export function aggregateRating(answers: StoredAnswer[]): ResultData {
  const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let sum = 0;
  let count = 0;

  for (const answer of answers) {
    const rating = answer.value;
    if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5) continue;
    distribution[rating] += 1;
    sum += rating;
    count += 1;
  }

  return {
    rating: {
      average: count > 0 ? round1(sum / count) : 0,
      distribution,
    },
  };
}

export function aggregateByType(
  questionType: QuestionType,
  answers: StoredAnswer[],
  options?: string[]
): ResultData {
  switch (questionType) {
    case 'single':
      return aggregateSingleChoice(answers, options);
    case 'multiple':
      return aggregateMultipleChoice(answers, options);
    case 'text':
      return aggregateText(answers);
    case 'rating':
      return aggregateRating(answers);
    default:
      return {};
  }
}
