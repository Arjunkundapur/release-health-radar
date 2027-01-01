type WorkflowRunOutcome = {
  status: string;
  conclusion: string | null;
};

const failureConclusions = new Set(['failure', 'startup_failure', 'timed_out']);

export function selectRecentWorkflowRuns<T extends WorkflowRunOutcome>(runs: readonly T[], failuresOnly: boolean) {
  return runs.filter(({ status, conclusion }) => failuresOnly
    ? status === 'completed' && conclusion !== null && failureConclusions.has(conclusion)
    : conclusion !== 'skipped').slice(0, 5);
}

export function formatWorkflowDuration(seconds: number) {
  const wholeSeconds = Math.floor(seconds);
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const remainder = wholeSeconds % 60;

  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${remainder}s`;
  return `${remainder}s`;
}

export function scopeWorkflowRuns<T extends { head_branch: string }>(
  runs: readonly T[],
  branch: string | null,
) {
  return branch === null ? runs : runs.filter((run) => run.head_branch === branch);
}

export function scopeWorkflowTrigger<T extends { event?: string }>(runs: readonly T[], trigger: string | null) {
  return trigger === null ? runs : runs.filter((run) => run.event === trigger);
}

function isKnownAttempt(attempt: number | undefined): attempt is number {
  return typeof attempt === 'number' && Number.isSafeInteger(attempt) && attempt >= 1;
}

export function describeRerunAttempt(attempt: number | undefined) {
  return isKnownAttempt(attempt) && attempt > 1 ? `Attempt ${attempt}` : null;
}

export function summarizeWorkflowReruns(runs: readonly { run_attempt?: number }[]) {
  let known = 0;
  let rerun = 0;
  for (const { run_attempt: attempt } of runs) {
    if (!isKnownAttempt(attempt)) continue;
    known += 1;
    if (attempt > 1) rerun += 1;
  }
  return { known, rerun, share: known > 0 ? rerun / known : null };
}

export function formatWorkflowSampleDates(runs: readonly { created_at: string }[]) {
  let earliest = Infinity;
  let latest = -Infinity;
  for (const { created_at } of runs) {
    const timestamp = Date.parse(created_at);
    if (!Number.isFinite(timestamp)) continue;
    earliest = Math.min(earliest, timestamp);
    latest = Math.max(latest, timestamp);
  }
  if (earliest === Infinity) return null;

  const start = new Date(earliest).toISOString().slice(0, 10);
  const end = new Date(latest).toISOString().slice(0, 10);
  return start === end ? start : `${start} to ${end}`;
}

export function formatRelativeTime(timestamp: string, now = Date.now()) {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time) || time > now) return 'time unavailable';

  const minutes = Math.floor((now - time) / 60_000);
  if (minutes === 0) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function summarizeWorkflowRuns(runs: readonly WorkflowRunOutcome[]) {
  let passed = 0;
  let failed = 0;
  let unfinished = 0;
  let cancelled = 0;
  let excluded = 0;

  for (const { status, conclusion } of runs) {
    if (status !== 'completed') {
      unfinished += 1;
    } else if (conclusion === 'success') {
      passed += 1;
    } else if (conclusion !== null && failureConclusions.has(conclusion)) {
      failed += 1;
    } else if (conclusion === 'cancelled') {
      cancelled += 1;
    } else {
      excluded += 1;
    }
  }

  const total = passed + failed;
  return { passed, failed, unfinished, cancelled, excluded, successRate: total === 0 ? null : passed / total };
}

type WorkflowTimestamps = {
  status: string;
  run_started_at?: string | null;
  updated_at: string;
};

export function summarizeWorkflowQueueWait(runs: readonly (WorkflowTimestamps & {
  created_at: string;
  run_attempt?: number;
})[]) {
  const durations: number[] = [];
  for (const run of runs) {
    if (run.run_attempt !== 1 || !run.run_started_at ||
      (run.status !== 'completed' && run.status !== 'in_progress')) continue;
    const seconds = durationSeconds(run.created_at, run.run_started_at);
    if (seconds !== null) durations.push(seconds);
  }
  if (durations.length === 0) return null;
  durations.sort((left, right) => left - right);
  return { count: durations.length, medianSeconds: medianDuration(durations),
    p90Seconds: durations[Math.ceil(durations.length * 0.9) - 1] };
}

export function oldestQueuedFirstAttempt(runs: readonly {
  status: string;
  created_at: string;
  run_attempt?: number;
}[], fetchedAt: string) {
  let oldest: number | null = null;
  for (const run of runs) {
    if (run.status !== 'queued' || run.run_attempt !== 1) continue;
    const seconds = durationSeconds(run.created_at, fetchedAt);
    if (seconds !== null && (oldest === null || seconds > oldest)) oldest = seconds;
  }
  return oldest;
}

export function workflowTiming(run: WorkflowTimestamps, fetchedAt: string) {
  if (!run.run_started_at || (run.status !== 'completed' && run.status !== 'in_progress')) return null;

  const complete = run.status === 'completed';
  const seconds = durationSeconds(run.run_started_at, complete ? run.updated_at : fetchedAt);
  if (seconds === null) return null;

  return {
    kind: complete ? 'runtime' : 'elapsed',
    seconds,
  } as const;
}

export function summarizeWorkflowRuntimes(runs: readonly (WorkflowRunOutcome & WorkflowTimestamps)[]) {
  const durations: number[] = [];
  let eligible = 0;

  for (const run of runs) {
    if (run.status !== 'completed' ||
      (run.conclusion !== 'success' && (run.conclusion === null || !failureConclusions.has(run.conclusion)))) continue;
    eligible += 1;
    if (!run.run_started_at) continue;
    const seconds = durationSeconds(run.run_started_at, run.updated_at);
    if (seconds !== null) durations.push(seconds);
  }

  const count = durations.length;
  if (count === 0) return null;

  durations.sort((left, right) => left - right);
  return {
    count,
    eligible,
    medianSeconds: medianDuration(durations),
    p90Seconds: durations[Math.ceil(count * 0.9) - 1],
  };
}

function medianDuration(sortedDurations: readonly number[]) {
  const count = sortedDurations.length;
  const lowerMiddle = sortedDurations[Math.floor((count - 1) / 2)];
  const upperMiddle = sortedDurations[Math.floor(count / 2)];
  return Math.round((lowerMiddle + upperMiddle) / 2);
}

function durationSeconds(startTime: string, endTime: string) {
  const start = Date.parse(startTime);
  const end = Date.parse(endTime);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start
    ? Math.round((end - start) / 1000)
    : null;
}

export function workflowFailureBreakdown(runs: readonly WorkflowRunOutcome[]) {
  let failures = 0;
  let startup = 0;
  let timeouts = 0;
  for (const run of runs) {
    if (run.status !== 'completed') continue;
    switch (run.conclusion) {
      case 'failure': failures += 1; break;
      case 'startup_failure': startup += 1; break;
      case 'timed_out': timeouts += 1; break;
    }
  }
  return { failures, startup, timeouts };
}

// Keep a selected value visible when a refresh drops it from the sample.
export function workflowOptions(values: readonly (string | undefined)[], selected: string | null) {
  const options = new Set(values.filter((value): value is string => !!value));
  if (selected !== null) options.add(selected);
  return [...options].sort();
}

// Run names can change on every run (run-name: in the workflow), so identify workflows by file.
export function workflowFile({ path }: { path: string }) {
  return path.split('@')[0].split('/').slice(-1)[0];
}

export function scopeWorkflowFile<T extends { path: string }>(runs: readonly T[], file: string | null) {
  return file === null ? runs : runs.filter(run => workflowFile(run) === file);
}

export function firstAttemptOutcomes(runs: readonly (WorkflowRunOutcome & { run_attempt?: number })[]) {
  return summarizeWorkflowRuns(runs.filter(run => run.run_attempt === 1));
}

type TimedOutcome = WorkflowRunOutcome & WorkflowTimestamps;

export function feedbackTime(runs: readonly (TimedOutcome & { created_at: string; run_attempt?: number })[]) {
  const seconds: number[] = [];
  for (const run of runs) {
    if (run.run_attempt !== 1 || run.status !== 'completed' || !run.conclusion ||
        (run.conclusion !== 'success' && !failureConclusions.has(run.conclusion))) continue;
    const duration = durationSeconds(run.created_at, run.updated_at);
    if (duration !== null) seconds.push(duration);
  }
  return seconds.length ? { count: seconds.length, median: medianDuration(seconds.sort((a,b) => a-b)) } : null;
}

export function failedRuntime(runs: readonly TimedOutcome[]) {
  let seconds = 0;
  let count = 0;
  for (const run of runs) {
    if (run.status !== 'completed' || !run.conclusion || !failureConclusions.has(run.conclusion) ||
        !run.run_started_at) continue;
    const runtime = durationSeconds(run.run_started_at, run.updated_at);
    if (runtime === null) continue;
    seconds += runtime;
    count++;
  }
  return count ? { seconds, count } : null;
}

export function workflowBacklog(runs: readonly { status: string }[]) {
  let queued = 0, running = 0, other = 0;
  for (const { status } of runs) {
    if (status === 'queued') queued++;
    else if (status === 'in_progress') running++;
    else if (status !== 'completed') other++;
  }
  return { queued, running, other };
}

export function queueTimingCoverage(runs: readonly (WorkflowTimestamps & { run_attempt?: number; created_at: string })[]) {
  let timed = 0, missing = 0;
  for (const run of runs) {
    if (run.run_attempt !== 1 || !['completed', 'in_progress'].includes(run.status)) continue;
    if (run.run_started_at && durationSeconds(run.created_at, run.run_started_at) !== null) timed++;
    else missing++;
  }
  return { timed, missing };
}

export function workflowFailureHotspots<T extends WorkflowRunOutcome & { path: string }>(runs: readonly T[]) {
  return workflowOptions(runs.map(workflowFile), null)
    .map((file) => {
      const { passed, failed } = summarizeWorkflowRuns(scopeWorkflowFile(runs, file));
      return { file, failed, decided: passed + failed };
    })
    .filter(({ failed }) => failed > 0)
    // With equal failures, fewer decided runs means a higher failure rate.
    .sort((left, right) => right.failed - left.failed || left.decided - right.decided)
    .slice(0, 3);
}
