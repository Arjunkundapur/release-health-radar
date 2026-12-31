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
  crash: number | null;
  quality: number | null;
  score: number | null;
  status: ReleaseStatus;
  recommendation: string;
};

const statusRisk: Record<ReleaseStatus, number> = { healthy: 0, watch: 1, pause: 2 };

export function rankReleaseRisk(releases: readonly ReleaseAssessment[]) {
  return [...releases].sort((left, right) =>
    statusRisk[right.status] - statusRisk[left.status] || (left.score ?? 101) - (right.score ?? 101),
  );
}

export type AnomalyFilter = 'all' | 'pause' | 'watch';

export function filterReleaseAnomalies(
  releases: readonly ReleaseAssessment[],
  filter: AnomalyFilter,
) {
  return releases.filter((release) => release.status !== 'healthy' &&
    (filter === 'all' || release.status === filter));
}

export const rolloutRules = {
  pauseCrashLift: 1.5,
  pauseRollout: 10,
  pauseScore: 70,
  watchCrashLift: 1.2,
  watchScore: 84,
} as const;

type CrashSample = Pick<Release, 'sessions' | 'crashes' | 'baselineCrashRate'>;

export function crashBarScale(releases: readonly ReleaseAssessment[]) {
  const defaultScale = 0.014;
  return releases.reduce((scale, release) => {
    const observed = release.crash ?? 0;
    const baseline = release.crash !== null && hasValidBaseline(release.baselineCrashRate) ? release.baselineCrashRate : 0;
    return Math.max(scale, observed, baseline);
  }, defaultScale);
}

export function crashBarWidth(rate: number, scale: number) {
  return `${Math.max(0, Math.min(100, (rate / scale) * 100))}%` as const;
}

export function crashBaselineGap(release: CrashSample) {
  if (!hasSessionSample(release.sessions) || !hasCrashCount(release.crashes) ||
    !hasValidBaseline(release.baselineCrashRate)) return null;

  const expectedCrashes = release.sessions * release.baselineCrashRate;
  return {
    observedCrashes: release.crashes,
    expectedCrashes,
    percentagePoints: ((release.crashes - expectedCrashes) / release.sessions) * 100,
  };
}

// Wilson score interval: stays within 0-1 and holds up for small samples and zero crashes.
export function crashRateRange({ sessions, crashes, baselineCrashRate }: CrashSample) {
  if (!hasSessionSample(sessions) || !hasCrashCount(crashes) || crashes > sessions) return null;

  const z = 1.96;
  const rate = crashes / sessions;
  const scale = 1 + z ** 2 / sessions;
  const center = (rate + z ** 2 / (2 * sessions)) / scale;
  const margin = (z / scale) * Math.sqrt((rate * (1 - rate)) / sessions + z ** 2 / (4 * sessions ** 2));
  const low = crashes === 0 ? 0 : center - margin;
  const high = crashes === sessions ? 1 : center + margin;
  return { low, high, includesBaseline: baselineCrashRate >= low && baselineCrashRate <= high };
}

export function crashRateOverview(releases: readonly CrashSample[]) {
  let sessions = 0;
  let pairedReleases = 0;
  let observedCrashes = 0;
  let expectedCrashes = 0;

  for (const release of releases) {
    if (!hasSessionSample(release.sessions) || !hasCrashCount(release.crashes) ||
      !hasValidBaseline(release.baselineCrashRate)) continue;
    sessions += release.sessions;
    pairedReleases += 1;
    observedCrashes += release.crashes;
    expectedCrashes += release.sessions * release.baselineCrashRate;
  }

  return sessions === 0 ? null : {
    observed: observedCrashes / sessions,
    baseline: expectedCrashes / sessions,
    pairedSessions: sessions,
    pairedReleases,
    observedCrashes,
    expectedCrashes,
  };
}

export function assessRelease(release: Release): ReleaseAssessment {
  if (!hasSessionSample(release.sessions)) {
    return {
      ...release,
      crash: null,
      quality: null,
      score: null,
      status: 'watch',
      recommendation: 'Hold rollout until session telemetry is available.',
    };
  }

  if (!hasCrashCount(release.crashes)) {
    return {
      ...release,
      crash: null,
      quality: null,
      score: null,
      status: 'watch',
      recommendation: 'Hold rollout until a valid observed crash count is available.',
    };
  }

  const crash = release.crashes / release.sessions;
  const eventCounts = [release.schemaErrors, release.duplicateEvents, release.lateEvents];
  const quality = eventCounts.every(hasCrashCount)
    ? Math.round(100 - Math.min(28, (eventCounts.reduce((total, count) => total + count, 0) / release.sessions) * 1200))
    : null;
  if (!hasValidBaseline(release.baselineCrashRate) || release.baselineCrashRate === 0) {
    return {
      ...release,
      crash,
      quality,
      score: null,
      status: 'watch',
      recommendation: 'Hold rollout until a positive crash baseline is available for scoring.',
    };
  }

  const crashLift = crash / release.baselineCrashRate;
  if (quality === null || !Number.isFinite(release.p95StartupMs) || release.p95StartupMs <= 0) {
    const decision = rolloutDecision(release, crashLift, null);
    return { ...release, crash, quality, score: null, ...decision };
  }
  const crashPenalty = Math.min(48, (crashLift - 1) * 32);
  const startupPenalty = Math.max(0, (release.p95StartupMs - 1600) / 55);
  const score = Math.min(100, Math.max(0, Math.round(96 - crashPenalty - startupPenalty - (100 - quality) * 0.4)));
  const decision = rolloutDecision(release, crashLift, score);

  return { ...release, crash, quality, score, ...decision };
}

export function summarizeTrackedSessions(releases: readonly Pick<Release, 'sessions'>[]) {
  let total = 0;
  let measured = 0;
  for (const { sessions } of releases) {
    if (!hasSessionSample(sessions)) continue;
    total += sessions;
    measured += 1;
  }
  return { total: measured > 0 ? total : null, measured, missing: releases.length - measured };
}

export function hasSessionSample(sessions: number) {
  return Number.isSafeInteger(sessions) && sessions > 0;
}

function hasCrashCount(crashes: number) {
  return Number.isSafeInteger(crashes) && crashes >= 0;
}

function hasValidBaseline(rate: number) {
  return Number.isFinite(rate) && rate >= 0 && rate <= 1;
}

export function hasValidRollout(rollout: number) {
  return Number.isFinite(rollout) && rollout >= 0 && rollout <= 100;
}

function rolloutDecision(release: Release, crashLift: number, score: number | null): {
  status: ReleaseStatus;
  recommendation: string;
} {
  const { pauseCrashLift, pauseRollout, pauseScore, watchCrashLift, watchScore } = rolloutRules;
  const scoreEvidence = `health score is ${score}/100`;
  const pauseReasons = [];

  const validRollout = hasValidRollout(release.rollout);
  if (exceedsCrashThreshold(crashLift, pauseCrashLift) && validRollout && release.rollout > pauseRollout) {
    pauseReasons.push(`${crashEvidence(release, crashLift, pauseCrashLift)} at ${release.rollout}% rollout`);
  }
  if (score !== null && score < pauseScore) {
    pauseReasons.push(`${scoreEvidence} (below ${pauseScore})`);
  }
  if (pauseReasons.length > 0) {
    return { status: 'pause', recommendation: `Pause rollout: ${pauseReasons.join(' and ')}.` };
  }

  if (!validRollout) {
    return { status: 'watch', recommendation: 'Hold rollout until a valid rollout percentage is available.' };
  }

  if (score === null) {
    const crashNote = exceedsCrashThreshold(crashLift, watchCrashLift)
      ? ` ${crashEvidence(release, crashLift, watchCrashLift)}.`
      : '';
    return {
      status: 'watch',
      recommendation: `Hold rollout until startup latency and event quality can be scored.${crashNote}`,
    };
  }

  const watchReasons = [];
  if (exceedsCrashThreshold(crashLift, watchCrashLift)) {
    watchReasons.push(crashEvidence(release, crashLift, watchCrashLift));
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

function exceedsCrashThreshold(lift: number, threshold: number) {
  // Computing the observed rate and then the lift can each round the result.
  const tolerance = 2 * Number.EPSILON * threshold;
  return lift - threshold > tolerance;
}

function crashEvidence(release: Release, lift: number, threshold: number) {
  const rounded = lift.toFixed(2);
  const evidence = Number(rounded) <= threshold ? `just above ${threshold}x` : `${rounded}x`;
  return `${release.platform} crash rate is ${evidence} baseline`;
}

export function scoreCoverage(releases: readonly Pick<ReleaseAssessment, 'score' | 'sessions'>[]) {
  const scored = releases.filter(row => row.score !== null && Number.isFinite(row.score));
  const tracked = summarizeTrackedSessions(releases).total;
  const covered = summarizeTrackedSessions(scored).total ?? 0;
  return { scored: scored.length, sessionShare: tracked === null ? null : covered / tracked };
}

export function largestCrashExcess<T extends CrashSample>(releases: readonly T[]) {
  let largest: { release: T; excess: number } | null = null;
  for (const release of releases) {
    const gap = crashBaselineGap(release);
    if (!gap) continue;
    const excess = gap.observedCrashes - gap.expectedCrashes;
    if (excess > Number.EPSILON * gap.observedCrashes && excess > (largest?.excess ?? 0)) {
      largest = { release, excess };
    }
  }
  return largest;
}

export function formatCrashGap(points: number) {
  const magnitude = Math.abs(points);
  if (magnitude < Number.EPSILON * 100) return '0.00 pp';
  const sign = points > 0 ? '+' : '-';
  const rounded = magnitude.toFixed(2);
  return rounded === '0.00' ? `<0.01 pp ${points > 0 ? "above" : "below"}` : `${sign}${rounded} pp`;
}
