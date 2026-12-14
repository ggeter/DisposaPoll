-- Add one-answer-per-question enforcement to databases created before that constraint.
-- Safe to run more than once. Fails if duplicate answers already exist for the same question.
CREATE UNIQUE INDEX IF NOT EXISTS idx_answers_participant_question
  ON answers(participant_id, question_id);
