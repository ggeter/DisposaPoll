// Request validation for poll creation and response submission.

import { HttpError } from './http.ts';
import type { AnswerValue, CreatePollRequest, QuestionType } from './types.ts';

export const LIMITS = {
  title: 200,
  description: 2000,
  questions: 30,
  questionText: 500,
  options: 20,
  optionText: 200,
  textAnswer: 5000,
} as const;

const QUESTION_TYPES: readonly QuestionType[] = ['single', 'multiple', 'text', 'rating'];

export interface AnswerableQuestion {
  id: string;
  questionType: QuestionType;
  options?: string[];
}

export function validateCreatePoll(body: unknown): CreatePollRequest {
  if (!body || typeof body !== 'object') {
    throw new HttpError('Invalid request body');
  }

  const record = body as Record<string, unknown>;
  if (typeof record.title !== 'string' || record.title.trim() === '') {
    throw new HttpError('Title and at least one question are required');
  }

  const title = record.title.trim();
  if (title.length > LIMITS.title) {
    throw new HttpError(`Title must be ${LIMITS.title} characters or fewer`);
  }

  let description: string | undefined;
  if (record.description !== undefined && record.description !== null && record.description !== '') {
    if (typeof record.description !== 'string') {
      throw new HttpError('Description must be text');
    }
    description = record.description.trim();
    if (description.length > LIMITS.description) {
      throw new HttpError(`Description must be ${LIMITS.description} characters or fewer`);
    }
    if (description === '') {
      description = undefined;
    }
  }

  if (!Array.isArray(record.questions) || record.questions.length === 0) {
    throw new HttpError('Title and at least one question are required');
  }
  if (record.questions.length > LIMITS.questions) {
    throw new HttpError(`A poll can have at most ${LIMITS.questions} questions`);
  }

  return {
    title,
    description,
    questions: record.questions.map((question, index) => validateQuestionDraft(question, index)),
  };
}

function validateQuestionDraft(question: unknown, index: number): CreatePollRequest['questions'][number] {
  const label = `Question ${index + 1}`;
  if (!question || typeof question !== 'object') {
    throw new HttpError(`${label} is invalid`);
  }

  const record = question as Record<string, unknown>;
  if (typeof record.questionText !== 'string' || record.questionText.trim() === '') {
    throw new HttpError(`${label} must have text and type`);
  }

  const questionText = record.questionText.trim();
  if (questionText.length > LIMITS.questionText) {
    throw new HttpError(`${label} text must be ${LIMITS.questionText} characters or fewer`);
  }
  if (typeof record.questionType !== 'string' || !QUESTION_TYPES.includes(record.questionType as QuestionType)) {
    throw new HttpError(`${label} has an invalid type`);
  }

  const questionType = record.questionType as QuestionType;
  if (questionType === 'single' || questionType === 'multiple') {
    return {
      questionText,
      questionType,
      options: normalizeOptions(record.options, label),
    };
  }

  return { questionText, questionType };
}

function normalizeOptions(options: unknown, label: string): string[] {
  if (!Array.isArray(options)) {
    throw new HttpError(`${label} must have options`);
  }

  const cleaned = options
    .filter((option): option is string => typeof option === 'string')
    .map(option => option.trim())
    .filter(option => option.length > 0);

  if (cleaned.length === 0) {
    throw new HttpError(`${label} must have options`);
  }
  if (cleaned.length > LIMITS.options) {
    throw new HttpError(`${label} can have at most ${LIMITS.options} options`);
  }
  for (const option of cleaned) {
    if (option.length > LIMITS.optionText) {
      throw new HttpError(`${label} options must be ${LIMITS.optionText} characters or fewer`);
    }
  }
  if (new Set(cleaned).size !== cleaned.length) {
    throw new HttpError(`${label} has duplicate options`);
  }

  return cleaned;
}

export function validateAnswers(
  questions: AnswerableQuestion[],
  answers: unknown
): { questionId: string; answerValue: AnswerValue }[] {
  if (!Array.isArray(answers)) {
    throw new HttpError('Answers must be a list');
  }

  const questionsById = new Map(questions.map(question => [question.id, question]));
  const seen = new Set<string>();
  const byQuestionId = new Map<string, AnswerValue>();

  for (const raw of answers) {
    if (!raw || typeof raw !== 'object') {
      throw new HttpError('Each answer must include a question and a value');
    }

    const record = raw as Record<string, unknown>;
    if (typeof record.questionId !== 'string' || !questionsById.has(record.questionId)) {
      throw new HttpError('Answer refers to a question that is not on this poll');
    }
    if (seen.has(record.questionId)) {
      throw new HttpError('Each question can only be answered once');
    }

    seen.add(record.questionId);
    const question = questionsById.get(record.questionId)!;
    byQuestionId.set(record.questionId, normalizeAnswerValue(question, record.answerValue));
  }

  for (const question of questions) {
    if (!byQuestionId.has(question.id)) {
      throw new HttpError('Every question requires an answer');
    }
  }

  return questions.map(question => ({
    questionId: question.id,
    answerValue: byQuestionId.get(question.id)!,
  }));
}

function normalizeAnswerValue(question: AnswerableQuestion, raw: unknown): AnswerValue {
  if (!raw || typeof raw !== 'object') {
    throw new HttpError('Each answer must include a value');
  }

  const record = raw as Record<string, unknown>;
  if (record.type !== question.questionType) {
    throw new HttpError('Answer type does not match the question');
  }

  const options = question.options ?? [];
  switch (question.questionType) {
    case 'single': {
      if (typeof record.value !== 'string' || !options.includes(record.value)) {
        throw new HttpError('Choose one of the listed options');
      }
      return { type: 'single', value: record.value };
    }
    case 'multiple': {
      if (!Array.isArray(record.value) || record.value.some(value => typeof value !== 'string')) {
        throw new HttpError('Select at least one listed option');
      }
      const values = record.value as string[];
      if (values.length === 0 || new Set(values).size !== values.length || values.some(value => !options.includes(value))) {
        throw new HttpError('Select only listed options once');
      }
      return { type: 'multiple', value: values };
    }
    case 'text': {
      if (typeof record.value !== 'string' || record.value.trim() === '') {
        throw new HttpError('Text answers cannot be empty');
      }
      const value = record.value.trim();
      if (value.length > LIMITS.textAnswer) {
        throw new HttpError(`Text answers must be ${LIMITS.textAnswer} characters or fewer`);
      }
      return { type: 'text', value };
    }
    case 'rating': {
      if (typeof record.value !== 'number' || !Number.isInteger(record.value) || record.value < 1 || record.value > 5) {
        throw new HttpError('Rating must be a whole number from 1 to 5');
      }
      return { type: 'rating', value: record.value };
    }
  }
}
