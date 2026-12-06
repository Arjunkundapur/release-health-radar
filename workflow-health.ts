type WorkflowRunOutcome = {
  status: string;
  conclusion: string | null;
};

const failureConclusions = new Set(['failure', 'startup_failure', 'timed_out']);

export function summarizeWorkflowRuns(runs: readonly WorkflowRunOutcome[]) {
  let passed = 0;
  let failed = 0;

  for (const { status, conclusion } of runs) {
    if (status !== 'completed' || conclusion === null) continue;
    if (conclusion === 'success') {
      passed += 1;
    } else if (failureConclusions.has(conclusion)) {
      failed += 1;
    }
  }

  const total = passed + failed;
  return { passed, failed, successRate: total === 0 ? null : passed / total };
}

type WorkflowTimestamps = {
  status: string;
  run_started_at?: string | null;
  updated_at: string;
};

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

  for (const run of runs) {
    if (run.status !== 'completed' || !run.run_started_at ||
      (run.conclusion !== 'success' && (run.conclusion === null || !failureConclusions.has(run.conclusion)))) continue;
    const seconds = durationSeconds(run.run_started_at, run.updated_at);
    if (seconds !== null) durations.push(seconds);
  }

  const count = durations.length;
  if (count === 0) return null;

  durations.sort((left, right) => left - right);
  const lowerMiddle = durations[Math.floor((count - 1) / 2)];
  const upperMiddle = durations[Math.floor(count / 2)];
  return {
    count,
    medianSeconds: Math.round((lowerMiddle + upperMiddle) / 2),
    p90Seconds: durations[Math.ceil(count * 0.9) - 1],
  };
}

function durationSeconds(startTime: string, endTime: string) {
  const start = Date.parse(startTime);
  const end = Date.parse(endTime);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start
    ? Math.round((end - start) / 1000)
    : null;
}
