import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeWorkflowRuns } from './workflow-health.ts';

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
