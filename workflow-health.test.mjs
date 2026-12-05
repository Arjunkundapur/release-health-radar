import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeWorkflowRuns, workflowTiming } from './workflow-health.ts';

const timingSample = {
  status: 'completed',
  created_at: '2026-12-05T08:00:00Z',
  run_started_at: '2026-12-05T08:12:00Z',
  updated_at: '2026-12-05T08:14:00Z',
};
const fetchedAt = '2026-12-05T08:17:00Z';

test('estimates completed runtime from the start of the attempt without queue time', () => {
  assert.deepEqual(workflowTiming(timingSample, fetchedAt), { kind: 'runtime', seconds: 120 });
});

test('uses the refresh time for the elapsed time of an in-progress run', () => {
  assert.deepEqual(workflowTiming({ ...timingSample, status: 'in_progress' }, fetchedAt), {
    kind: 'elapsed',
    seconds: 300,
  });
});

test('omits timing for queued runs and missing, invalid, or reversed timestamps', () => {
  assert.equal(workflowTiming({ ...timingSample, status: 'queued' }, fetchedAt), null);
  assert.equal(workflowTiming({ ...timingSample, run_started_at: null }, fetchedAt), null);
  assert.equal(workflowTiming({ ...timingSample, updated_at: 'invalid' }, fetchedAt), null);
  assert.equal(workflowTiming({ ...timingSample, updated_at: timingSample.created_at }, fetchedAt), null);
});

const completed = (conclusion) => ({ status: 'completed', conclusion });

test('uses only passes and failures to calculate the rate in a mixed sample', () => {
  const runs = [
    completed('success'),
    completed('success'),
    completed('failure'),
    completed('cancelled'),
    completed('skipped'),
    completed('neutral'),
    { status: 'in_progress', conclusion: null },
  ];
  assert.deepEqual(summarizeWorkflowRuns(runs), { passed: 2, failed: 1, successRate: 2 / 3 });
});

test('counts timeouts and startup failures even when nobody passes', () => {
  const runs = [completed('timed_out'), completed('startup_failure')];
  assert.deepEqual(summarizeWorkflowRuns(runs), { passed: 0, failed: 2, successRate: 0 });
});

test('reports an unavailable rate for an empty sample or a sample without pass/fail outcomes', () => {
  const runs = [
    completed('action_required'),
    completed('stale'),
    completed(null),
    { status: 'queued', conclusion: null },
  ];
  const unavailable = { passed: 0, failed: 0, successRate: null };
  assert.deepEqual(summarizeWorkflowRuns([]), unavailable);
  assert.deepEqual(summarizeWorkflowRuns(runs), unavailable);
});

test('reports a perfect rate when every decisive run passes', () => {
  const runs = [completed('success'), completed('cancelled')];
  assert.deepEqual(summarizeWorkflowRuns(runs), { passed: 1, failed: 0, successRate: 1 });
});
