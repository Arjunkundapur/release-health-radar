import assert from 'node:assert/strict';
import test from 'node:test';
import { assessRelease, scoreCoverage, largestCrashExcess, formatCrashGap, crashBarScale, crashBarWidth, crashBaselineGap, crashRateOverview, crashRateRange, filterReleaseAnomalies, rankReleaseRisk, summarizeTrackedSessions } from './release-health.ts';

test('shows measured exposure without allowing invalid counts to poison the total', () => {
  const samples = [100, NaN, 250, 5.5, -4, 0].map(sessions => ({ sessions }));
  assert.deepEqual(summarizeTrackedSessions(samples), { total: 350, measured: 2, missing: 4 });
  assert.deepEqual(summarizeTrackedSessions([{ sessions: 0 }]), { total: null, measured: 0, missing: 1 });
  assert.deepEqual(summarizeTrackedSessions([]), { total: null, measured: 0, missing: 0 });
});

test('compares observed crashes with exposure-adjusted expectations', () => {
  const sample = { sessions: 1000, crashes: 20, baselineCrashRate: 0.015 };
  assert.deepEqual(crashBaselineGap(sample), { observedCrashes: 20, expectedCrashes: 15, percentagePoints: 0.5 });
  assert.equal(crashBaselineGap({ ...sample, crashes: 10 }).percentagePoints, -0.5);
  assert.equal(crashBaselineGap({ ...sample, crashes: 15 }).percentagePoints, 0);
});

test('leaves the baseline gap unavailable when exposure or baseline is invalid', () => {
  assert.equal(crashBaselineGap({ sessions: 0, crashes: 0, baselineCrashRate: 0.01 }), null);
  assert.equal(crashBaselineGap({ sessions: 100, crashes: 0, baselineCrashRate: NaN }), null);
});

test('weights observed and baseline crash rates by session volume', () => {
  const lowVolume = { sessions: 100, crashes: 5, baselineCrashRate: 0.02 };
  const highVolume = { sessions: 900, crashes: 9, baselineCrashRate: 0.01 };
  assert.deepEqual(crashRateOverview([lowVolume, highVolume]), { observed: 0.014, baseline: 0.011, pairedSessions: 1000, pairedReleases: 2, observedCrashes: 14, expectedCrashes: 11 });
  assert.deepEqual(crashRateOverview([lowVolume]), { observed: 0.05, baseline: 0.02, pairedSessions: 100, pairedReleases: 1, observedCrashes: 5, expectedCrashes: 2 });
});

test('omits zero-session records and reports no rate if the entire sample is empty', () => {
  const zeroVolume = { sessions: 0, crashes: 4, baselineCrashRate: 0.02 };
  const sample = { sessions: 200, crashes: 0, baselineCrashRate: 0.01 };
  assert.equal(crashRateOverview([]), null);
  assert.equal(crashRateOverview([zeroVolume]), null);
  assert.deepEqual(crashRateOverview([zeroVolume, sample]), { observed: 0, baseline: 0.01, pairedSessions: 200, pairedReleases: 1, observedCrashes: 0, expectedCrashes: 2 });
});

const release = {
  id: 'android-release',
  label: 'v1.0.0',
  channel: 'production',
  platform: 'Android',
  rollout: 11,
  sessions: 10000,
  crashes: 100,
  p95StartupMs: 1600,
  baselineCrashRate: 0.01,
  schemaErrors: 0,
  duplicateEvents: 0,
  lateEvents: 0,
};

test('ranks pause alerts before watch alerts and keeps lower scores first within a severity', () => {
  const stable = assessRelease(release);
  const watch = assessRelease({ ...release, crashes: 151, rollout: 10 });
  const crashPause = assessRelease({ ...release, crashes: 151 });
  const scorePause = assessRelease({ ...release, p95StartupMs: 3300 });
  const original = [stable, watch, crashPause, scorePause];

  assert.deepEqual(rankReleaseRisk(original), [scorePause, crashPause, watch, stable]);
  assert.deepEqual(original, [stable, watch, crashPause, scorePause]);
  assert.deepEqual(rankReleaseRisk([]), []);
});

test('recommends continuing a stable release', () => {
  const assessment = assessRelease(release);
  assert.equal(assessment.score, 96);
  assert.equal(assessment.status, 'healthy');
  assert.match(assessment.recommendation, /^Continue rollout/);
});

test('holds when rollout exposure is invalid and still pauses for a low health score', () => {
  for (const rollout of [NaN, Infinity, -1, 101]) {
    const stable = assessRelease({ ...release, rollout });
    assert.equal(stable.score, 96);
    assert.equal(stable.status, 'watch');
    assert.match(stable.recommendation, /valid rollout percentage/);
  }
  const highLift = assessRelease({ ...release, rollout: 101, crashes: 151 });
  assert.equal(highLift.status, 'watch');
  assert.doesNotMatch(highLift.recommendation, /101%/);
  const lowScore = assessRelease({ ...release, rollout: NaN, p95StartupMs: 3300 });
  assert.equal(lowScore.status, 'pause');
  assert.match(lowScore.recommendation, /health score/);
  for (const rollout of [0, 100]) {
    assert.equal(assessRelease({ ...release, rollout }).status, 'healthy');
  }
});

test('explains a crash threshold crossing even when the displayed lift rounds to the limit', () => {
  const sample = { ...release, sessions: 100000 };
  const pause = assessRelease({ ...sample, crashes: 1501 });
  const watch = assessRelease({ ...sample, crashes: 1201 });
  assert.equal(pause.status, 'pause');
  assert.match(pause.recommendation, /just above 1\.5x baseline/);
  assert.equal(watch.status, 'watch');
  assert.match(watch.recommendation, /just above 1\.2x baseline/);
});

test('does not treat floating-point noise at an exact crash threshold as a crossing', () => {
  const atWatch = { ...release, crashes: 108, baselineCrashRate: 0.009 };
  assert.ok((atWatch.crashes / atWatch.sessions) / atWatch.baselineCrashRate > 1.2);
  assert.equal(assessRelease(atWatch).status, 'healthy');
  assert.equal(assessRelease({ ...atWatch, crashes: 109 }).status, 'watch');

  const atPause = { ...release, crashes: 165, baselineCrashRate: 0.011 };
  assert.ok((atPause.crashes / atPause.sessions) / atPause.baselineCrashRate > 1.5);
  assert.equal(assessRelease(atPause).status, 'watch');
  assert.equal(assessRelease({ ...atPause, crashes: 166 }).status, 'pause');
});

test('holds for invalid startup or event data and keeps a crash-driven pause', () => {
  const missingStartup = assessRelease({ ...release, p95StartupMs: NaN });
  assert.equal(missingStartup.score, null);
  assert.equal(missingStartup.quality, 100);
  assert.equal(missingStartup.status, 'watch');
  const invalidEvents = assessRelease({ ...release, schemaErrors: -1, crashes: 151 });
  assert.equal(invalidEvents.quality, null);
  assert.equal(invalidEvents.score, null);
  assert.equal(invalidEvents.status, 'pause');
  assert.match(invalidEvents.recommendation, /crash rate/);
});

test('filters anomaly actions without changing the priority order', () => {
  const stable = assessRelease(release);
  const watch = assessRelease({ ...release, crashes: 151, rollout: 10 });
  const pause = assessRelease({ ...release, crashes: 151 });
  const ranked = rankReleaseRisk([stable, watch, pause]);
  assert.deepEqual(filterReleaseAnomalies(ranked, 'all'), [pause, watch]);
  assert.deepEqual(filterReleaseAnomalies(ranked, 'pause'), [pause]);
  assert.deepEqual(filterReleaseAnomalies(ranked, 'watch'), [watch]);
  assert.deepEqual(filterReleaseAnomalies([stable], 'watch'), []);
});

test('holds and excludes invalid counters from observed crash comparisons', () => {
  for (const crashes of [-1, 1.2, NaN, Infinity]) {
    const invalid = { ...release, crashes };
    const assessment = assessRelease(invalid);
    assert.equal(assessment.status, 'watch');
    assert.equal(assessment.crash, null);
    assert.equal(assessment.score, null);
    assert.match(assessment.recommendation, /valid observed crash count/);
    assert.equal(crashBaselineGap(invalid), null);
    assert.deepEqual(crashRateOverview([release, invalid]), crashRateOverview([release]));
  }
  assert.equal(assessRelease({ ...release, crashes: 0 }).crash, 0);
});

test('shares a scale that expands for observed and baseline rates above the floor', () => {
  const stable = assessRelease(release);
  const elevated = assessRelease({ ...release, crashes: 400, baselineCrashRate: 0.08 });
  assert.equal(crashBarScale([]), 0.014);
  assert.equal(crashBarScale([stable]), 0.014);
  const scale = crashBarScale([stable, elevated]);
  assert.equal(scale, 0.08);
  assert.equal(crashBarWidth(elevated.crash, scale), '50%');
  assert.equal(crashBarWidth(elevated.baselineCrashRate, scale), '100%');
  assert.equal(crashBarWidth(0, scale), '0%');
});

test('holds without a comparable baseline and preserves measured telemetry', () => {
  for (const baselineCrashRate of [0, -0.1, 2, NaN, Infinity]) {
    const assessment = assessRelease({ ...release, baselineCrashRate });
    assert.equal(assessment.status, 'watch');
    assert.equal(assessment.crash, 0.01);
    assert.equal(assessment.quality, 100);
    assert.equal(assessment.score, null);
    assert.match(assessment.recommendation, /positive crash baseline/);
  }
});

test('compares only paired samples and accepts zero for an absolute baseline gap', () => {
  const valid = { sessions: 10, crashes: 1, baselineCrashRate: 0 };
  const invalid = { sessions: 200, crashes: 40, baselineCrashRate: NaN };
  assert.deepEqual(crashRateOverview([invalid, valid]), { observed: 0.1, baseline: 0, pairedSessions: 10, pairedReleases: 1, observedCrashes: 1, expectedCrashes: 0 });
  assert.equal(crashRateOverview([invalid]), null);
  assert.deepEqual(crashBaselineGap(valid), { observedCrashes: 1, expectedCrashes: 0, percentagePoints: 10 });
});

test('holds the rollout and leaves metrics unavailable without a valid session sample', () => {
  for (const sessions of [0, -1, Infinity, NaN, 10.5, Number.MAX_SAFE_INTEGER + 1]) {
    const assessment = assessRelease({ ...release, sessions });
    assert.equal(crashBaselineGap({ ...release, sessions }), null);
    assert.equal(crashRateOverview([{ ...release, sessions }]), null);
    assert.equal(assessment.status, 'watch');
    assert.equal(assessment.crash, null);
    assert.equal(assessment.quality, null);
    assert.equal(assessment.score, null);
    assert.match(assessment.recommendation, /Hold rollout until session telemetry is available/);
  }
});

test('keeps missing-telemetry holds below watches with measured health scores', () => {
  const missing = assessRelease({ ...release, sessions: 0 });
  const measured = assessRelease({ ...release, crashes: 121 });
  assert.equal(measured.status, 'watch');
  assert.deepEqual(rankReleaseRisk([missing, measured]), [measured, missing]);
});

test('caps the health score at 100 when crashes are below baseline', () => {
  assert.equal(assessRelease({ ...release, crashes: 20 }).score, 100);
});

test('explains a pause caused by low health even when crashes match baseline', () => {
  const assessment = assessRelease({ ...release, p95StartupMs: 3300 });
  assert.equal(assessment.status, 'pause');
  assert.match(assessment.recommendation, /health score is 65\/100 \(below 70\)/);
  assert.doesNotMatch(assessment.recommendation, /crash rate/);
});

test('explains a pause caused by crash lift when the health score is above 70', () => {
  const assessment = assessRelease({ ...release, crashes: 151 });
  assert.equal(assessment.status, 'pause');
  assert.match(assessment.recommendation, /1\.51x baseline at 11% rollout/);
  assert.doesNotMatch(assessment.recommendation, /health score/);
});

test('includes both reasons when both pause rules fire', () => {
  const assessment = assessRelease({ ...release, crashes: 151, p95StartupMs: 3300 });
  assert.equal(assessment.status, 'pause');
  assert.match(assessment.recommendation, /1\.51x baseline at 11% rollout and health score/);
});

test('holds at exactly 10% rollout even when crashes exceed the pause threshold', () => {
  const assessment = assessRelease({ ...release, crashes: 151, rollout: 10 });
  assert.equal(assessment.status, 'watch');
  assert.match(assessment.recommendation, /Hold at 10%: Android crash rate is 1\.51x baseline/);
});

test('holds at exactly 1.5x baseline when the pause score rule does not fire', () => {
  assert.equal(assessRelease({ ...release, crashes: 150 }).status, 'watch');
});

test('explains a hold caused by a declining health score', () => {
  const assessment = assessRelease({ ...release, p95StartupMs: 2400 });
  assert.equal(assessment.status, 'watch');
  assert.match(assessment.recommendation, /health score is 81\/100 \(below 84\)/);
});

test('keeps measured crash-watch evidence when startup telemetry is missing', () => {
  const degraded = assessRelease({ ...release, p95StartupMs: NaN, crashes: 135 });
  assert.equal(degraded.score, null);
  assert.equal(degraded.status, 'watch');
  assert.match(degraded.recommendation, /startup latency and event quality/);
  assert.match(degraded.recommendation, /1\.35x baseline/);
  const stable = assessRelease({ ...release, p95StartupMs: NaN, crashes: 100 });
  assert.doesNotMatch(stable.recommendation, /crash rate/);
});

test('crash rate range shows when a small sample cannot rule out the baseline', () => {
  const small = crashRateRange({ sessions: 100, crashes: 1, baselineCrashRate: 0.004 });
  assert.ok(Math.abs(small.low - 0.00177) < 1e-5 && Math.abs(small.high - 0.05449) < 1e-5);
  assert.equal(small.includesBaseline, true);
  assert.equal(crashRateRange({ sessions: 10_000, crashes: 100, baselineCrashRate: 0.004 }).includesBaseline, false);
});

test('crash rate range covers zero and total crashes and rejects impossible samples', () => {
  const none = crashRateRange({ sessions: 50, crashes: 0, baselineCrashRate: 0 });
  assert.equal(none.low, 0);
  assert.ok(none.high > 0.07 && none.includesBaseline);
  assert.equal(crashRateRange({ sessions: 5, crashes: 5, baselineCrashRate: 1 }).high, 1);
  assert.equal(crashRateRange({ sessions: 5, crashes: 6, baselineCrashRate: 0.1 }), null);
  assert.equal(crashRateRange({ sessions: 0, crashes: 0, baselineCrashRate: 0.1 }), null);
});

test('score coverage weights sessions and counts zero scores as measured', () => {
  assert.deepEqual(scoreCoverage([{score:0,sessions:10},{score:null,sessions:90},{score:null,sessions:NaN}]),
    {scored:1,sessionShare:0.1});
  assert.equal(scoreCoverage([]).sessionShare, null);
  assert.equal(scoreCoverage([{score:null,sessions:3}]).sessionShare, 0);
});

test('largest excess ranks absolute impact rather than rate and skips missing baselines', () => {
  const small = {sessions:10, crashes:2, baselineCrashRate:0.1};
  const large = {sessions:1000, crashes:13, baselineCrashRate:0.01};
  assert.deepEqual(largestCrashExcess([small,large,{...large,baselineCrashRate:NaN}]), {release:large,excess:3});
  assert.equal(largestCrashExcess([{...large,crashes:9},{...large,crashes:10}]), null);
});

test('small crash gaps preserve direction without negative zero', () => {
  assert.equal(formatCrashGap(-0.001), '<0.01 pp below');
  assert.equal(formatCrashGap(0.004), '<0.01 pp above');
  assert.equal(formatCrashGap(0), '0.00 pp');
  assert.equal(formatCrashGap(-0.25), '-0.25 pp');
});

test('alert exposure follows action filters and preserves missing sessions', () => {
  const rows = [{status:'pause',sessions:20},{status:'watch',sessions:4},{status:'pause',sessions:NaN},
    {status:'healthy',sessions:500}];
  assert.deepEqual(summarizeTrackedSessions(filterReleaseAnomalies(rows,'pause')), {total:20,measured:1,missing:1});
  assert.equal(summarizeTrackedSessions(filterReleaseAnomalies(rows,'all')).total,24);
});
