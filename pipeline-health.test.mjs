import assert from 'node:assert/strict';
import test from 'node:test';
import { pipelineChecks } from './pipeline-health.ts';

const atLimits = { sessions: 10000, schemaErrors: 40, duplicateEvents: 120, lateEvents: 260 };

test('keeps each existing limit at the 10,000-session reference volume', () => {
  const checks = pipelineChecks(atLimits);
  assert.deepEqual(checks.map(({ rate }) => rate), [4, 12, 26]);
  assert.deepEqual(checks.map(({ aboveLimit }) => aboveLimit), [false, false, false]);
});

test('reports equivalent rates when session volume and issue counts scale together', () => {
  const small = pipelineChecks({ sessions: 2000, schemaErrors: 10, duplicateEvents: 16, lateEvents: 60 });
  const large = pipelineChecks({ sessions: 20000, schemaErrors: 100, duplicateEvents: 160, lateEvents: 600 });
  assert.deepEqual(small.map(({ rate }) => rate), [5, 8, 30]);
  assert.deepEqual(large.map(({ rate }) => rate), small.map(({ rate }) => rate));
  assert.deepEqual(large.map(({ aboveLimit }) => aboveLimit), [true, false, true]);
});

test('alerts on a rate just over the limit before rounding for display', () => {
  const [schema] = pipelineChecks({ ...atLimits, sessions: 9999 });
  assert.equal(schema.rate.toFixed(2), '4.00');
  assert.equal(schema.aboveLimit, true);
});

test('shows unavailable rates and retains observed counts with zero sessions', () => {
  const checks = pipelineChecks({ ...atLimits, sessions: 0 });
  assert.deepEqual(checks.map(({ rate }) => rate), [null, null, null]);
  assert.deepEqual(checks.map(({ count }) => count), [40, 120, 260]);
  assert.deepEqual(checks.map(({ aboveLimit }) => aboveLimit), [false, false, false]);
});
