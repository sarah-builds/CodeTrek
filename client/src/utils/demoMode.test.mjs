import test from 'node:test';
import assert from 'node:assert/strict';
import { getSuggestedQuestionsForRepo } from '../data/demoQuestions.js';

test('returns expressjs/express suggested questions case-insensitively', () => {
  const questions = getSuggestedQuestionsForRepo('ExpressJS', 'Express');
  assert.ok(Array.isArray(questions));
  assert.ok(questions.length >= 3);
  assert.ok(questions.some((q) => /routing/i.test(q)));
  assert.ok(questions.some((q) => /middleware/i.test(q)));
  assert.ok(questions.some((q) => /server/i.test(q)));
});

test('returns fallback questions for unknown or missing repo', () => {
  const unknown = getSuggestedQuestionsForRepo('unknown', 'repo');
  const missing = getSuggestedQuestionsForRepo('', '');
  assert.ok(Array.isArray(unknown) && unknown.length >= 3);
  assert.deepEqual(unknown, missing);
});
