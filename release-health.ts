export type PlatformName = 'iOS' | 'Android';
export type ReleaseStatus = 'healthy' | 'watch' | 'pause';

export type Release = {
  id: string;
  label: string;
  channel: string;
  platform: PlatformName;
  rollout: number;
  sessions: number;
  crashes: number;
  p95StartupMs: number;
  baselineCrashRate: number;
  schemaErrors: number;
  duplicateEvents: number;
  lateEvents: number;
};

export type ReleaseAssessment = Release & {
  crash: number;
  quality: number;
  score: number;
  status: ReleaseStatus;
  recommendation: string;
};

const statusRisk: Record<ReleaseStatus, number> = { healthy: 0, watch: 1, pause: 2 };

export function rankReleaseRisk(releases: readonly ReleaseAssessment[]) {
  return [...releases].sort((left, right) =>
    statusRisk[right.status] - statusRisk[left.status] || left.score - right.score,
  );
}

export const rolloutRules = {
  pauseCrashLift: 1.5,
  pauseRollout: 10,
  pauseScore: 70,
  watchCrashLift: 1.2,
  watchScore: 84,
} as const;

type CrashSample = Pick<Release, 'sessions' | 'crashes' | 'baselineCrashRate'>;

export function crashRateOverview(releases: readonly CrashSample[]) {
  let sessions = 0;
  let observedCrashes = 0;
  let expectedCrashes = 0;

  for (const release of releases) {
    if (release.sessions <= 0) continue;
    sessions += release.sessions;
    observedCrashes += release.crashes;
    expectedCrashes += release.sessions * release.baselineCrashRate;
  }

  return sessions === 0 ? null : {
    observed: observedCrashes / sessions,
    baseline: expectedCrashes / sessions,
  };
}

export function assessRelease(release: Release): ReleaseAssessment {
  const crash = release.crashes / release.sessions;
  const crashLift = crash / release.baselineCrashRate;
  const badEvents = release.schemaErrors + release.duplicateEvents + release.lateEvents;
  const quality = Math.round(100 - Math.min(28, (badEvents / release.sessions) * 1200));
  const crashPenalty = Math.min(48, (crashLift - 1) * 32);
  const startupPenalty = Math.max(0, (release.p95StartupMs - 1600) / 55);
  const score = Math.min(100, Math.max(0, Math.round(96 - crashPenalty - startupPenalty - (100 - quality) * 0.4)));
  const decision = rolloutDecision(release, crashLift, score);

  return { ...release, crash, quality, score, ...decision };
}

function rolloutDecision(release: Release, crashLift: number, score: number): {
  status: ReleaseStatus;
  recommendation: string;
} {
  const { pauseCrashLift, pauseRollout, pauseScore, watchCrashLift, watchScore } = rolloutRules;
  const crashEvidence = `${release.platform} crash rate is ${crashLift.toFixed(2)}x baseline`;
  const scoreEvidence = `health score is ${score}/100`;
  const pauseReasons = [];

  if (crashLift > pauseCrashLift && release.rollout > pauseRollout) {
    pauseReasons.push(`${crashEvidence} at ${release.rollout}% rollout`);
  }
  if (score < pauseScore) {
    pauseReasons.push(`${scoreEvidence} (below ${pauseScore})`);
  }
  if (pauseReasons.length > 0) {
    return { status: 'pause', recommendation: `Pause rollout: ${pauseReasons.join(' and ')}.` };
  }

  const watchReasons = [];
  if (crashLift > watchCrashLift) {
    watchReasons.push(crashEvidence);
  }
  if (score < watchScore) {
    watchReasons.push(`${scoreEvidence} (below ${watchScore})`);
  }
  if (watchReasons.length > 0) {
    return {
      status: 'watch',
      recommendation: `Hold at ${release.rollout}%: ${watchReasons.join(' and ')}. Monitor the next 2k sessions before expanding.`,
    };
  }

  return {
    status: 'healthy',
    recommendation: 'Continue rollout: health is stable and data quality is within tolerance.',
  };
}
