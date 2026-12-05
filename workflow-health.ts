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
  const start = Date.parse(run.run_started_at);
  const end = Date.parse(complete ? run.updated_at : fetchedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;

  return {
    kind: complete ? 'runtime' : 'elapsed',
    seconds: Math.round((end - start) / 1000),
  } as const;
}
