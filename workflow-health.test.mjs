import assert from 'node:assert/strict';
import test from 'node:test';
import { workflowFailureHotspots, queueTimingCoverage, describeRerunAttempt, formatRelativeTime, formatWorkflowDuration, formatWorkflowSampleDates, oldestQueuedFirstAttempt, scopeWorkflowRuns, scopeWorkflowTrigger, selectRecentWorkflowRuns, summarizeWorkflowQueueWait, summarizeWorkflowReruns, summarizeWorkflowRuns, summarizeWorkflowRuntimes, workflowFailureBreakdown, workflowOptions, scopeWorkflowFile, firstAttemptOutcomes, feedbackTime, failedRuntime, workflowBacklog, workflowTiming } from './workflow-health.ts';

test('shows elapsed runtime without rounding up at unit boundaries', () => {
  assert.equal(formatWorkflowDuration(0), '0s');
  assert.equal(formatWorkflowDuration(59), '59s');
  assert.equal(formatWorkflowDuration(119), '1m 59s');
  assert.equal(formatWorkflowDuration(3599), '59m 59s');
  assert.equal(formatWorkflowDuration(3600), '1h 0m');
  assert.equal(formatWorkflowDuration(3720), '1h 2m');
});

test('filters the fetched CI sample by exact branch name without changing the all-branches sample', () => {
  const sample = [{ head_branch: 'main', id: 1 }, { head_branch: 'feature/main', id: 2 }, { head_branch: 'main', id: 3 }];
  assert.equal(scopeWorkflowRuns(sample, null), sample);
  assert.deepEqual(scopeWorkflowRuns(sample, 'main'), [sample[0], sample[2]]);
  assert.deepEqual(scopeWorkflowRuns(sample, 'retired'), []);
  assert.deepEqual(scopeWorkflowRuns([], null), []);
});

test('reports only elapsed whole units at minute, hour, and day boundaries', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  const age = (seconds) => formatRelativeTime(new Date(now - seconds * 1000).toISOString(), now);
  assert.equal(age(59), 'just now');
  assert.equal(age(60), '1m ago');
  assert.equal(age(3599), '59m ago');
  assert.equal(age(3600), '1h ago');
  assert.equal(age(86399), '23h ago');
  assert.equal(age(86400), '1d ago');
});

test('handles invalid and future timestamps explicitly', () => {
  assert.equal(formatRelativeTime('invalid', 0), 'time unavailable');
  assert.equal(formatRelativeTime('2026-12-07T12:00:00Z', 0), 'time unavailable');
});

test('counts retried runs once and excludes unknown or invalid attempts from the denominator', () => {
  const main = [1, 3, undefined, 0, -1, 1.5, Infinity].map(run_attempt => ({ head_branch: 'main', run_attempt }));
  const scope = [...main, { head_branch: 'feature', run_attempt: 2 }];
  assert.deepEqual(summarizeWorkflowReruns(scopeWorkflowRuns(scope, 'main')), { known: 2, rerun: 1, share: 0.5 });
  assert.deepEqual(summarizeWorkflowReruns(main.slice(0, 1)), { known: 1, rerun: 0, share: 0 });
  assert.deepEqual(summarizeWorkflowReruns(main.slice(2)), { known: 0, rerun: 0, share: null });
});

const timingSample = {
  status: 'completed',
  created_at: '2026-12-05T08:00:00Z',
  run_started_at: '2026-12-05T08:12:00Z',
  updated_at: '2026-12-05T08:14:00Z',
};
const fetchedAt = '2026-12-05T08:17:00Z';

test('estimates median queue wait only from valid first attempts in the selected branch', () => {
  const first = { ...timingSample, run_attempt: 1, head_branch: 'main' };
  const second = { ...first, status: 'in_progress', created_at: '2026-12-05T08:08:00Z' };
  const excluded = [
    { ...first, run_attempt: 2 },
    { ...first, run_attempt: undefined },
    { ...first, run_started_at: null },
    { ...first, created_at: 'invalid' },
    { ...first, created_at: fetchedAt },
    { ...first, status: 'queued' },
  ];
  const runs = [first, second, ...excluded, { ...first, head_branch: 'feature' }];
  assert.deepEqual(summarizeWorkflowQueueWait(scopeWorkflowRuns(runs, 'main')), { count: 2, medianSeconds: 480, p90Seconds: 720 });
  assert.equal(summarizeWorkflowQueueWait(excluded), null);
});

const runtimeSample = (seconds, conclusion = 'success') => ({
  ...timingSample,
  conclusion,
  updated_at: new Date(Date.parse(timingSample.run_started_at) + seconds * 1000).toISOString(),
});

test('summarizes completed pass/fail timings with an even-sample median and nearest-rank p90', () => {
  const sample = [runtimeSample(600, 'timed_out'), runtimeSample(30), runtimeSample(90, 'failure'), runtimeSample(120)];
  assert.deepEqual(summarizeWorkflowRuntimes(sample), { count: 4, eligible: 4, medianSeconds: 105, p90Seconds: 600 });
});

test('leaves queue time, cancellations, in-progress runs, and invalid timings out of the sample', () => {
  const valid = runtimeSample(120);
  const excluded = [
    runtimeSample(10, 'cancelled'),
    { ...runtimeSample(40), status: 'in_progress' },
    { ...runtimeSample(40), run_started_at: null },
    { ...runtimeSample(40), updated_at: 'invalid' },
  ];
  assert.equal(summarizeWorkflowRuntimes(excluded), null);
  assert.deepEqual(summarizeWorkflowRuntimes([valid, ...excluded]), { count: 1, eligible: 3, medianSeconds: 120, p90Seconds: 120 });
});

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

test('finds failures beyond the five most recent runs without including cancellations or unfinished runs', () => {
  const failures = ['failure', 'timed_out', 'startup_failure'].map(completed);
  const successes = Array.from({ length: 6 }, () => completed('success'));
  const runs = [completed('skipped'), ...successes, completed('cancelled'),
    { status: 'in_progress', conclusion: null }, ...failures];
  assert.deepEqual(selectRecentWorkflowRuns(runs, false), successes.slice(0, 5));
  assert.deepEqual(selectRecentWorkflowRuns(runs, true), failures);
  assert.deepEqual(selectRecentWorkflowRuns(successes, true), []);
});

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
  assert.deepEqual(summarizeWorkflowRuns(runs), { passed: 2, failed: 1, unfinished: 1, cancelled: 1, excluded: 2, successRate: 2 / 3 });
});

test('counts timeouts and startup failures even when nobody passes', () => {
  const runs = [completed('timed_out'), completed('startup_failure')];
  assert.deepEqual(summarizeWorkflowRuns(runs), { passed: 0, failed: 2, unfinished: 0, cancelled: 0, excluded: 0, successRate: 0 });
});

test('reports an unavailable rate for an empty sample or a sample without pass/fail outcomes', () => {
  const runs = [
    completed('action_required'),
    completed('stale'),
    completed(null),
    { status: 'queued', conclusion: null },
  ];
  const unavailable = { passed: 0, failed: 0, unfinished: 0, cancelled: 0, excluded: 0, successRate: null };
  assert.deepEqual(summarizeWorkflowRuns([]), unavailable);
  assert.deepEqual(summarizeWorkflowRuns(runs), { ...unavailable, unfinished: 1, excluded: 3 });
});

test('reports a perfect rate when every decisive run passes', () => {
  const runs = [completed('success'), completed('cancelled')];
  assert.deepEqual(summarizeWorkflowRuns(runs), { passed: 1, failed: 0, unfinished: 0, cancelled: 1, excluded: 0, successRate: 1 });
});

test('filters runs by exact trigger after branch scoping and retains legacy runs in the all-triggers view', () => {
  const pull = { head_branch: 'main', event: 'pull_request' };
  const push = { head_branch: 'main', event: 'push' };
  const legacy = { head_branch: 'main' };
  const branch = scopeWorkflowRuns([pull, push, legacy, { ...push, head_branch: 'dev' }], 'main');
  assert.deepEqual(scopeWorkflowTrigger(branch, 'push'), [push]);
  assert.deepEqual(scopeWorkflowTrigger(branch, 'schedule'), []);
  assert.equal(scopeWorkflowTrigger(branch, null), branch);
});

test('labels known reruns and omits first or unknown attempts', () => {
  assert.equal(describeRerunAttempt(2), 'Attempt 2');
  assert.equal(describeRerunAttempt(7), 'Attempt 7');
  for (const attempt of [1, undefined, 0, 1.5, Infinity]) {
    assert.equal(describeRerunAttempt(attempt), null);
  }
});

test('finds the oldest currently queued first attempt using the snapshot time', () => {
  const at = '2026-12-21T10:00:00Z';
  const queued = { status: 'queued', run_attempt: 1, created_at: '2026-12-21T09:58:00Z' };
  const ignored = [
    { ...queued, run_attempt: 2, created_at: '2026-12-20T10:00:00Z' },
    { ...queued, status: 'in_progress' },
    { ...queued, created_at: 'invalid' },
    { ...queued, created_at: '2026-12-21T10:01:00Z' },
  ];
  assert.equal(oldestQueuedFirstAttempt([...ignored, { ...queued, created_at: at }, queued], at), 120);
  assert.equal(oldestQueuedFirstAttempt([{ ...queued, created_at: at }], at), 0);
  assert.equal(oldestQueuedFirstAttempt(ignored, at), null);
});

test('describes CI sample dates in UTC independent of order and invalid timestamps', () => {
  const latest = { created_at: '2026-12-24T00:30:00-02:00' };
  const earlier = { created_at: '2026-12-24T00:30:00+03:00' };
  const invalid = { created_at: 'invalid' };
  assert.equal(formatWorkflowSampleDates([latest, invalid, earlier]), '2026-12-23 to 2026-12-24');
  assert.equal(formatWorkflowSampleDates([latest, invalid]), '2026-12-24');
  assert.equal(formatWorkflowSampleDates([invalid]), null);
});

test('splits scoped failures by conclusion across the entire sample', () => {
  const runs = ['success', 'cancelled', null, 'skipped', 'neutral', 'failure', 'failure',
    'startup_failure', 'timed_out'].map(conclusion => ({ status: 'completed', conclusion, event: 'push' }));
  runs.push({ status: 'completed', conclusion: 'failure', event: 'schedule' },
    { status: 'in_progress', conclusion: 'failure', event: 'push' });
  const scoped = scopeWorkflowTrigger(runs, 'push');
  const counts = workflowFailureBreakdown(scoped);
  assert.deepEqual(counts, { failures: 2, startup: 1, timeouts: 1 });
  assert.equal(Object.values(counts).reduce((a, b) => a + b), summarizeWorkflowRuns(scoped).failed);
  assert.deepEqual(workflowFailureBreakdown([]), { failures: 0, startup: 0, timeouts: 0 });
});

test('retains a selected trigger after refresh even when the new sample has no matches', () => {
  assert.deepEqual(workflowOptions(['push', 'push', undefined], 'schedule'), ['push','schedule']);
  assert.deepEqual(workflowOptions([], 'schedule'), ['schedule']);
  assert.deepEqual(workflowOptions(['push'], null), ['push']);
});

test('workflow selection scopes metrics within a trigger without prefix matches', () => {
  const runs = [{path:'Build',event:'push'}, {path:'Build iOS',event:'push'}, {path:'Build',event:'schedule'}];
  assert.deepEqual(scopeWorkflowFile(scopeWorkflowTrigger(runs, 'push'), 'Build'), [runs[0]]);
  assert.equal(scopeWorkflowFile(runs, null), runs);
  assert.deepEqual(scopeWorkflowFile(runs, 'deleted'), []);
});

const green = {status:'completed', conclusion:'success', run_attempt:1,
  created_at:'2026-12-01T00:00:00Z', run_started_at:'2026-12-01T00:01:00Z', updated_at:'2026-12-01T00:03:00Z'};
const red = {...green, conclusion:'failure', updated_at:'2026-12-01T00:02:00Z'};

test('success for runs still on attempt one excludes reruns and missing attempt metadata', () => {
  const result = firstAttemptOutcomes([green, red, {...red, run_attempt:2}, {...green, run_attempt:undefined}]);
  assert.equal(result.successRate, 0.5);
  assert.equal(firstAttemptOutcomes([{...green, run_attempt:2}]).successRate, null);
});

test('feedback time includes queueing but excludes reruns, bad clocks and cancellations', () => {
  assert.deepEqual(feedbackTime([green, red, {...green, run_attempt:2}, {...green, created_at:'bad'},
    {...green, conclusion:'cancelled'}]), {count:2, median:150});
  assert.equal(feedbackTime([{...red, status:'in_progress'}]), null);
});

test('failed runtime sums only valid execution windows and distinguishes zero from missing', () => {
  assert.deepEqual(failedRuntime([green, red, {...red, conclusion:'timed_out'},
    {...red, run_started_at:null}]), {seconds:120, count:2});
  assert.equal(failedRuntime([green]), null);
  assert.deepEqual(failedRuntime([{...red, updated_at:red.run_started_at}]), {seconds:0,count:1});
});

test('backlog separates queued runs from active and other unfinished states', () => {
  const runs = ['completed','queued','waiting','requested','in_progress'].map(status => ({status,conclusion:null}));
  assert.deepEqual(workflowBacklog(runs), {queued:1,running:1,other:2});
});

test('reports missing first-attempt queue timing coverage without counting reruns', () => {
  assert.deepEqual(queueTimingCoverage([green, {...green, run_started_at: null},
    {...green, run_attempt: 2}, {...green, status: 'queued'},
    {...green, created_at: 'invalid'}]), { timed: 1, missing: 2 });
});

test('ranks the three workflows with most failures, then the highest failure rate', () => {
  const runs = (file, ...conclusions) => conclusions.map((conclusion) => ({ path: `.github/workflows/${file}`, status: 'completed', conclusion }));
  assert.deepEqual(workflowFailureHotspots([
    ...runs('Lint', 'success', 'success', 'failure'),
    ...runs('iOS', 'success', 'timed_out', 'startup_failure'),
    ...runs('Android', 'failure', 'failure', 'cancelled'),
    ...runs('Audit', 'failure'),
    ...runs('Docs', 'success'),
    { path: '.github/workflows/Docs', status: 'in_progress', conclusion: null },
  ]), [
    { file: 'Android', failed: 2, decided: 2 },
    { file: 'iOS', failed: 2, decided: 3 },
    { file: 'Audit', failed: 1, decided: 1 },
  ]);
});

test('groups runs by workflow file when each run sets its own name', () => {
  const runs = [
    { name: 'verify #1', path: '.github/workflows/verify.yml', status: 'completed', conclusion: 'failure' },
    { name: 'verify #2', path: '.github/workflows/verify.yml@refs/heads/main', status: 'completed', conclusion: 'success' },
  ];
  assert.deepEqual(workflowFailureHotspots(runs), [{ file: 'verify.yml', failed: 1, decided: 2 }]);
  assert.deepEqual(scopeWorkflowFile(runs, 'verify.yml'), runs);
});
