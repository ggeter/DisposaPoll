import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { aggregateByType, aggregateMultipleChoice, aggregateRating, aggregateSingleChoice } from '../src/aggregate.ts';
import { HttpError } from '../src/http.ts';
import { validateAnswers, validateCreatePoll } from '../src/validation.ts';

const questions = [
  { id: 'q1', questionType: 'single' as const, options: ['Yes', 'No'] },
  { id: 'q2', questionType: 'multiple' as const, options: ['A', 'B', 'C'] },
  { id: 'q3', questionType: 'text' as const },
  { id: 'q4', questionType: 'rating' as const },
];

describe('validateCreatePoll', () => {
  it('trims fields and drops blank options', () => {
    const poll = validateCreatePoll({
      title: '  Lunch  ',
      description: '  Friday  ',
      questions: [{
        questionText: '  Where?  ',
        questionType: 'single',
        options: [' Cafe ', '', ' Park '],
      }],
    });

    assert.equal(poll.title, 'Lunch');
    assert.equal(poll.description, 'Friday');
    assert.deepEqual(poll.questions[0].options, ['Cafe', 'Park']);
  });

  it('rejects a blank title, a bad type, and choice questions without options', () => {
    assert.throws(() => validateCreatePoll({ title: '   ', questions: [{ questionText: 'Q', questionType: 'text' }] }), HttpError);
    assert.throws(() => validateCreatePoll({
      title: 'Poll',
      questions: [{ questionText: 'Q', questionType: 'essay' }],
    }), HttpError);
    assert.throws(() => validateCreatePoll({
      title: 'Poll',
      questions: [{ questionText: 'Q', questionType: 'single', options: [' ', ''] }],
    }), HttpError);
  });
});

describe('validateAnswers', () => {
  const valid = [
    { questionId: 'q1', answerValue: { type: 'single', value: 'Yes' } },
    { questionId: 'q2', answerValue: { type: 'multiple', value: ['A', 'C'] } },
    { questionId: 'q3', answerValue: { type: 'text', value: '  hello  ' } },
    { questionId: 'q4', answerValue: { type: 'rating', value: 4 } },
  ];

  it('requires every question and normalizes text', () => {
    const answers = validateAnswers(questions, valid);
    assert.equal(answers[2].answerValue.value, 'hello');
    assert.deepEqual(answers.map(answer => answer.questionId), ['q1', 'q2', 'q3', 'q4']);
  });

  it('rejects owner-style extra questions, duplicates, and values outside the poll', () => {
    assert.throws(() => validateAnswers(questions, valid.slice(0, 3)), /Every question requires an answer/);
    assert.throws(() => validateAnswers(questions, [
      ...valid,
      { questionId: 'q1', answerValue: { type: 'single', value: 'No' } },
    ]), /only be answered once/);
    assert.throws(() => validateAnswers(questions, valid.map(answer => (
      answer.questionId === 'q1'
        ? { questionId: 'q1', answerValue: { type: 'single', value: 'Maybe' } }
        : answer
    ))), /listed options/);
    assert.throws(() => validateAnswers(questions, valid.map(answer => (
      answer.questionId === 'q4'
        ? { questionId: 'q4', answerValue: { type: 'rating', value: 6 } }
        : answer
    ))), /1 to 5/);
    assert.throws(() => validateAnswers(questions, valid.map(answer => (
      answer.questionId === 'q2'
        ? { questionId: 'q2', answerValue: { type: 'multiple', value: [] } }
        : answer
    ))), /listed options/);
  });
});

describe('aggregation', () => {
  it('keeps unchosen options and ignores malformed values', () => {
    const single = aggregateSingleChoice([
      { value: 'Yes' },
      { value: 1 },
      { value: 'Yes' },
    ], ['Yes', 'No']);

    assert.deepEqual(single.singleChoice?.optionCounts, { Yes: 2, No: 0 });
    assert.equal(single.singleChoice?.percentages.Yes, 100);
    assert.equal(single.singleChoice?.percentages.No, 0);
  });

  it('scores multiple choice against respondents, not the leading option', () => {
    const multiple = aggregateMultipleChoice([
      { value: ['A', 'B'] },
      { value: ['A'] },
      { value: 'nope' },
    ], ['A', 'B', 'C']);

    assert.deepEqual(multiple.multipleChoice?.optionCounts, { A: 2, B: 1, C: 0 });
    assert.equal(multiple.multipleChoice?.percentages.A, 100);
    assert.equal(multiple.multipleChoice?.percentages.B, 50);
    assert.equal(multiple.multipleChoice?.percentages.C, 0);
  });

  it('drops ratings outside 1-5 from the average', () => {
    const rating = aggregateRating([
      { value: 5 },
      { value: 1 },
      { value: 9 },
      { value: '3' },
    ]);

    assert.equal(rating.rating?.average, 3);
    assert.deepEqual(rating.rating?.distribution, { 1: 1, 2: 0, 3: 0, 4: 0, 5: 1 });
  });

  it('returns empty results for an unknown question type', () => {
    assert.deepEqual(aggregateByType('bogus' as 'text', [{ value: 'x' }]), {});
  });
});
