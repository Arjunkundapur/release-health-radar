import assert from 'node:assert/strict';
import test from 'node:test';
import { pipelineChecks, pipelineReleaseSummary, prioritizePipelineChecks, selectPipelineRelease, summarizePipelineChecks } from './pipeline-health.ts';

test('summarizes measured and unavailable pipeline checks separately', () => {
  const sample = { sessions: 1000, schemaErrors: 4, duplicateEvents: 13, lateEvents: NaN };
  assert.deepEqual(summarizePipelineChecks(pipelineChecks(sample)), { withinBudget: 1, overBudget: 1, unavailable: 1 });
  assert.deepEqual(summarizePipelineChecks(pipelineChecks({ ...sample, sessions: 0 })), { withinBudget: 0, overBudget: 0, unavailable: 3 });
});

test('withholds invalid counters without hiding another valid check', () => {
  const sample = { sessions: 1000, schemaErrors: -3, duplicateEvents: NaN, lateEvents: 0 };
  const [schema, duplicates, late] = pipelineChecks(sample);
  assert.deepEqual([schema.count, schema.rate, schema.remainingEvents, schema.aboveLimit], [null, null, null, false]);
  assert.equal(duplicates.count, null);
  assert.equal(late.count, 0);
  assert.equal(late.remainingEvents, 26);
  assert.equal(pipelineChecks({ ...sample, schemaErrors: 4.1 })[0].count, null);
});

test('reports whole-event headroom and overshoot at the current exposure', () => {
  const rows = pipelineChecks({ sessions: 1100, schemaErrors: 5, duplicateEvents: 13, lateEvents: 25 });
  assert.deepEqual(rows.map(row => row.remainingEvents), [-1, 0, 3]);
  assert.deepEqual(rows.map(row => row.aboveLimit), [true, false, false]);
  const missing = pipelineChecks({ sessions: Infinity, schemaErrors: 0, duplicateEvents: 0, lateEvents: 0 });
  assert.equal(missing[0].remainingEvents, null);
  assert.equal(missing[0].rate, null);
});

test('uses the highest-risk release by default and lets the user inspect another release', () => {
  const highestRisk = { id: 'latest-android' };
  const older = { id: 'older-ios' };
  assert.equal(selectPipelineRelease([highestRisk, older], null), highestRisk);
  assert.equal(selectPipelineRelease([highestRisk, older], older.id), older);
});

test('falls back within the visible platform when a saved selection is outside it', () => {
  const visible = { id: 'latest-ios' };
  assert.equal(selectPipelineRelease([visible], 'latest-android'), visible);
  assert.equal(selectPipelineRelease([], 'latest-android'), undefined);
});

const atLimits = { sessions: 10000, schemaErrors: 40, duplicateEvents: 120, lateEvents: 260 };

test('detects a one-event overshoot at the upper end of safe session counts', () => {
  const [, , late] = pipelineChecks({
    ...atLimits, sessions: 9007199254740961, lateEvents: 234187180623265,
  });
  assert.equal(late.remainingEvents, -1);
  assert.equal(late.aboveLimit, true);
});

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

test('retains counts but withholds rates and budgets for fractional or unsafe session counts', () => {
  for (const sessions of [1000.5, Number.MAX_SAFE_INTEGER + 1]) {
    const sample = pipelineChecks({ ...atLimits, sessions });
    assert.deepEqual(sample.map(({ count }) => count), [40, 120, 260]);
    assert.ok(sample.every(({ rate, remainingEvents }) => rate === null && remainingEvents === null));
    assert.equal(summarizePipelineChecks(sample).unavailable, 3);
  }
});

test('puts measured breaches first while preserving the order within both groups', () => {
  const rows = pipelineChecks({ sessions: 1000, schemaErrors: 2, duplicateEvents: 13, lateEvents: 27 });
  const [schema, duplicate, late] = rows;
  assert.deepEqual(prioritizePipelineChecks(rows), [duplicate, late, schema]);
  assert.deepEqual(rows, [schema, duplicate, late]);
  const unknown = pipelineChecks({ sessions: 0, schemaErrors: 2, duplicateEvents: 13, lateEvents: 27 });
  assert.deepEqual(prioritizePipelineChecks(unknown), unknown);
});

test('release picker distinguishes partial coverage from all checks within budget', () => {
  const sample = { sessions: 1000, schemaErrors: 4, duplicateEvents: 12, lateEvents: 26 };
  assert.equal(pipelineReleaseSummary(sample), 'All within budget');
  assert.equal(pipelineReleaseSummary({ ...sample, sessions: 999 }), '3 over budget');
  assert.equal(pipelineReleaseSummary({ ...sample, sessions: 0 }), '3 unavailable');
  assert.equal(pipelineReleaseSummary({ ...sample, schemaErrors: 5, lateEvents: NaN }),
    '1 over budget · 1 unavailable');
});
