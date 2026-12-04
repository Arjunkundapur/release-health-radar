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
