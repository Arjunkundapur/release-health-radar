import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { DimensionValue } from 'react-native';
import { createSignalRequest, GitHubSignalResponseError, resolveSignalResponses } from './signal-request';
import { peerLabel, peerRates, pipelineExposure, visibleChecks, rateLabel, pipelineChecks, pipelineReleaseSummary, selectPipelineRelease, summarizePipelineChecks } from './pipeline-health';
import { assessRelease, scoreCoverage, largestCrashExcess, formatCrashGap, crashBarScale, crashBarWidth, crashBaselineGap, crashRateOverview, crashRateRange, filterReleaseAnomalies, hasSessionSample, hasValidRollout, rankReleaseRisk, rolloutRules, summarizeTrackedSessions } from './release-health';
import type { AnomalyFilter, PlatformName, Release, ReleaseAssessment, ReleaseStatus } from './release-health';
import { workflowFailureHotspots, queueTimingCoverage, describeRerunAttempt, formatRelativeTime, formatWorkflowDuration as formatDuration, formatWorkflowSampleDates, oldestQueuedFirstAttempt, scopeWorkflowRuns, scopeWorkflowTrigger, selectRecentWorkflowRuns, summarizeWorkflowQueueWait, summarizeWorkflowReruns, summarizeWorkflowRuns, summarizeWorkflowRuntimes, workflowFailureBreakdown, workflowOptions, scopeWorkflowFile, workflowFile, firstAttemptOutcomes, feedbackTime, failedRuntime, workflowBacklog, workflowTiming } from './workflow-health';

type PlatformFilter = 'All' | PlatformName;
type TabKey = 'health' | 'anomalies' | 'pipeline' | 'oss';

type GitHubRepository = {
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  pushed_at: string;
  html_url: string;
};

type GitHubWorkflowRun = {
  id: number;
  name: string;
  path: string;
  status: string;
  conclusion: string | null;
  head_branch: string;
  event?: string;
  created_at: string;
  run_attempt?: number;
  run_started_at?: string | null;
  updated_at: string;
  html_url: string;
};

type GitHubCommit = {
  sha: string;
  html_url: string;
  author: { login: string } | null;
  commit: {
    message: string;
    author: { name: string; date: string };
  };
};

type ExpoOssData = {
  repository: GitHubRepository;
  workflowRuns: GitHubWorkflowRun[];
  commits: GitHubCommit[];
  fetchedAt: string;
};

type ExpoOssState = {
  data: ExpoOssData | null;
  loading: boolean;
  error: string | null;
};

const EXPO_REPOSITORY_URL = 'https://github.com/expo/expo';
const GITHUB_API_ROOT = 'https://api.github.com/repos/expo/expo';

const releases: Release[] = [
  {
    id: 'r-143-ios',
    label: 'v1.4.3',
    channel: 'production',
    platform: 'iOS',
    rollout: 34,
    sessions: 18420,
    crashes: 61,
    p95StartupMs: 1380,
    baselineCrashRate: 0.0041,
    schemaErrors: 13,
    duplicateEvents: 41,
    lateEvents: 128,
  },
  {
    id: 'r-143-android',
    label: 'v1.4.3',
    channel: 'production',
    platform: 'Android',
    rollout: 18,
    sessions: 9730,
    crashes: 112,
    p95StartupMs: 2140,
    baselineCrashRate: 0.0053,
    schemaErrors: 74,
    duplicateEvents: 206,
    lateEvents: 382,
  },
  {
    id: 'r-142-ios',
    label: 'v1.4.2',
    channel: 'production',
    platform: 'iOS',
    rollout: 100,
    sessions: 64320,
    crashes: 239,
    p95StartupMs: 1510,
    baselineCrashRate: 0.0045,
    schemaErrors: 28,
    duplicateEvents: 167,
    lateEvents: 294,
  },
  {
    id: 'r-142-android',
    label: 'v1.4.2',
    channel: 'production',
    platform: 'Android',
    rollout: 100,
    sessions: 52890,
    crashes: 319,
    p95StartupMs: 1880,
    baselineCrashRate: 0.0057,
    schemaErrors: 41,
    duplicateEvents: 197,
    lateEvents: 331,
  },
];

const platformFilters: PlatformFilter[] = ['All', 'iOS', 'Android'];

const tabs: Array<{ key: TabKey; label: string }> = [
  { key: 'health', label: 'Health' },
  { key: 'anomalies', label: 'Anomalies' },
  { key: 'pipeline', label: 'Pipeline' },
  { key: 'oss', label: 'Expo OSS' },
];

function useExpoOssData(refreshKey: number, enabled: boolean): ExpoOssState {
  const [state, setState] = useState<ExpoOssState>({ data: null, loading: true, error: null });

  useEffect(() => {
    if (!enabled) return;

    let active = true;
    const request = createSignalRequest();

    async function load() {
      setState((current) => ({ ...current, loading: true, error: null }));

      try {
        const [repositoryResponse, workflowsResponse, commitsResponse] = await resolveSignalResponses([
          fetch(GITHUB_API_ROOT, request.options),
          fetch(`${GITHUB_API_ROOT}/actions/runs?per_page=100&exclude_pull_requests=true`, {
            ...request.options,
          }),
          fetch(`${GITHUB_API_ROOT}/commits?per_page=8`, {
            ...request.options,
          }),
        ]);

        const [repository, workflows, commits] = await Promise.all([
          repositoryResponse.json() as Promise<GitHubRepository>,
          workflowsResponse.json() as Promise<{ workflow_runs: GitHubWorkflowRun[] }>,
          commitsResponse.json() as Promise<GitHubCommit[]>,
        ]);

        if (active) {
          setState({
            data: {
              repository,
              workflowRuns: workflows.workflow_runs,
              commits,
              fetchedAt: new Date().toISOString(),
            },
            loading: false,
            error: null,
          });
        }
      } catch (error) {
        if (active) {
          setState((current) => ({
            ...current,
            loading: false,
            error: error instanceof GitHubSignalResponseError ? error.message : request.didTimeOut()
              ? 'GitHub did not respond in time. Try refreshing again.'
              : error instanceof Error ? error.message : 'Unable to load expo/expo data.',
          }));
        }
      } finally {
        request.cancel();
      }
    }

    load();
    return () => {
      active = false;
      request.cancel();
    };
  }, [enabled, refreshKey]);

  return state;
}

function formatPercent(value: number) {
  return `${(value * 100).toFixed(2)}%`;
}

function formatNumber(value: number) {
  return new Intl.NumberFormat('en-US').format(value);
}

function formatCompactNumber(value: number) {
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

function openExternalUrl(url: string) {
  Linking.openURL(url).catch(() => undefined);
}

function sessionExposure(sessions: number) {
  return hasSessionSample(sessions) ? `${formatNumber(sessions)} sessions` : 'Sessions unavailable';
}

function rolloutExposure(rollout: number) {
  return hasValidRollout(rollout) ? `${rollout}% rollout` : 'Rollout unavailable';
}

function statusColor(status: ReleaseStatus) {
  if (status === 'pause') return '#d04437';
  if (status === 'watch') return '#b7791f';
  return '#207a4c';
}

function summarizeReleases(platform: PlatformFilter) {
  const matchingReleases = releases
    .filter((release) => platform === 'All' || release.platform === platform)
    .map(assessRelease);

  const rankedReleases = rankReleaseRisk(matchingReleases);

  return {
    releaseScores: matchingReleases,
    rankedReleases,
    anomalies: filterReleaseAnomalies(rankedReleases, 'all'),
    selectedRelease: rankedReleases[0],
    sessions: summarizeTrackedSessions(matchingReleases),
    crashRates: crashRateOverview(matchingReleases),
  };
}

const rolloutActions: Record<ReleaseStatus, string> = {
  healthy: 'Continue',
  watch: 'Hold',
  pause: 'Pause',
};

export default function App() {
  const [selectedTab, setSelectedTab] = useState<TabKey>('health');
  const [platform, setPlatform] = useState<PlatformFilter>('All');
  const [pipelineReleaseId, setPipelineReleaseId] = useState<string | null>(null);
  const [ossRefreshKey, setOssRefreshKey] = useState(0);
  const expoOssState = useExpoOssData(ossRefreshKey, selectedTab === 'oss');
  const showingLiveData = selectedTab === 'oss';
  const { releaseScores, rankedReleases, selectedRelease, sessions, crashRates, anomalies } = useMemo(
    () => summarizeReleases(platform),
    [platform],
  );
  const pipelineRelease = selectPipelineRelease(rankedReleases, pipelineReleaseId);

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.page}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>Expo release observability</Text>
            <Text style={styles.title}>Release Health Radar</Text>
          </View>
          <View style={[styles.livePill, !showingLiveData && styles.simulatedPill]}>
            <View style={[styles.liveDot, !showingLiveData && styles.simulatedDot]} />
            <Text style={[styles.liveText, !showingLiveData && styles.simulatedText]}>
              {showingLiveData ? 'Live GitHub data' : 'Simulated telemetry'}
            </Text>
          </View>
        </View>

        <Text style={styles.subtitle}>
          Combines a mobile rollout model with live engineering signals from the open-source Expo repository.
        </Text>

        <View style={styles.tabBar}>
          {tabs.map((tab) => {
            const active = selectedTab === tab.key;
            return (
              <Pressable
                key={tab.key}
                onPress={() => setSelectedTab(tab.key)}
                style={[styles.tabButton, active && styles.tabButtonActive]}
              >
                <Text style={[styles.tabText, active && styles.tabTextActive]}>{tab.label}</Text>
              </Pressable>
            );
          })}
        </View>

        {!showingLiveData && (
          <>
            <View style={styles.tabBar}>
              {platformFilters.map((option) => {
                const selected = platform === option;
                return (
                  <Pressable
                    key={option}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => setPlatform(option)}
                    style={[styles.tabButton, selected && styles.tabButtonActive]}
                  >
                    <Text style={[styles.tabText, selected && styles.tabTextActive]}>
                      {option === 'All' ? 'All platforms' : option}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {selectedRelease ? (
              <View style={styles.heroGrid}>
                <MetricBlock
                  label="Tracked sessions"
                  value={sessions.total === null ? 'n/a' : formatNumber(sessions.total)}
                  detail={`${sessions.measured} releases measured · ${sessions.missing} unavailable`}
                />
                <MetricBlock label="Highest-risk release" value={selectedRelease.label} detail={selectedRelease.platform} />
                <MetricBlock
                  label="Action"
                  value={rolloutActions[selectedRelease.status]}
                  detail={`${selectedRelease.platform} rollout`}
                  danger={selectedRelease.status === 'pause'}
                />
              </View>
            ) : (
              <Text style={styles.sectionHint}>No release telemetry for this platform.</Text>
            )}
          </>
        )}

        {selectedTab === 'health' && selectedRelease && (
          <HealthView releaseScores={releaseScores} crashRates={crashRates} />
        )}
        {selectedTab === 'anomalies' && selectedRelease && <AnomalyView anomalies={anomalies} />}
        {selectedTab === 'pipeline' && pipelineRelease && (
          <PipelineView
            selectedRelease={pipelineRelease}
            choices={rankedReleases}
            onSelect={setPipelineReleaseId}
          />
        )}
        {selectedTab === 'oss' && (
          <ExpoOssView state={expoOssState} onRefresh={() => setOssRefreshKey((key) => key + 1)} />
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function MetricBlock({
  label,
  value,
  detail,
  danger,
}: {
  label: string;
  value: string;
  detail: string;
  danger?: boolean;
}) {
  return (
    <View style={styles.metricBlock}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={[styles.metricValue, danger && styles.metricValueDanger]}>{value}</Text>
      <Text style={styles.metricDetail}>{detail}</Text>
    </View>
  );
}

function HealthView({
  releaseScores,
  crashRates,
}: {
  releaseScores: ReleaseAssessment[];
  crashRates: ReturnType<typeof crashRateOverview>;
}) {
  const barScale = crashBarScale(releaseScores);
  const coverage = scoreCoverage(releaseScores);
  const largest = largestCrashExcess(releaseScores);
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Release health</Text>
        <Text style={styles.sectionHint}>Score blends crashes, startup latency, and event quality.</Text>
      </View>
      <Text style={styles.sectionHint}>
        Scored releases · {coverage.scored} of {releaseScores.length} · {coverage.sessionShare === null
          ? 'Session coverage unavailable' : `${formatPercent(coverage.sessionShare)} of tracked sessions`}
      </Text>
      {largest && (
        <Text style={styles.sectionHint}>
          Largest crash excess · {largest.release.label} on {largest.release.platform} · {largest.excess < 0.1
            ? 'under 0.1' : largest.excess.toFixed(1)} crashes above baseline
        </Text>
      )}
      {crashRates && (
        <View style={styles.releaseStats}>
          <Stat label="Observed in paired sample" value={formatPercent(crashRates.observed)} />
          <Stat label="Baseline in paired sample" value={formatPercent(crashRates.baseline)} />
          <Stat label="Paired sessions" value={formatNumber(crashRates.pairedSessions)} />
          <Stat label="Paired releases" value={`${crashRates.pairedReleases} of ${releaseScores.length}`} />
          <Stat label="Observed crashes" value={formatNumber(crashRates.observedCrashes)} />
          <Stat label="Expected crashes" value={crashRates.expectedCrashes.toFixed(1)} />
        </View>
      )}
      {crashRates === null && releaseScores.length > 0 && (
        <Text style={styles.sectionHint}>No sessions have both a valid crash count and baseline.</Text>
      )}

      {releaseScores.map((release) => (
        <View key={release.id} style={styles.releaseCard}>
          <View style={styles.releaseTopRow}>
            <View>
              <Text style={styles.releaseName}>
                {release.label} - {release.platform}
              </Text>
              <Text style={styles.releaseMeta}>
                {release.channel} | {rolloutExposure(release.rollout)} | {sessionExposure(release.sessions)}
              </Text>
            </View>
            <View style={[styles.statusPill, { backgroundColor: `${statusColor(release.status)}18` }]}>
              <Text style={[styles.statusText, { color: statusColor(release.status) }]}>
                {release.status.toUpperCase()}
              </Text>
            </View>
          </View>

          {release.crash === null ? (
            <Text style={styles.sectionHint}>{release.recommendation}</Text>
          ) : (
            <>
              <View style={styles.scoreRow}>
                <View style={styles.scoreBadge}>
                  <Text style={styles.scoreValue}>{release.score ?? 'n/a'}</Text>
                  <Text style={styles.scoreLabel}>health</Text>
                </View>
                <View style={styles.scoreDetails}>
                  <Bar label="Crash rate" value={release.crash} max={barScale} color={statusColor(release.status)} />
                  {release.baselineCrashRate > 0 && release.baselineCrashRate <= 1 && (
                    <Bar label="Baseline" value={release.baselineCrashRate} max={barScale} color="#52708f" muted />
                  )}
                </View>
              </View>

              <View style={styles.releaseStats}>
                <Stat label="Crash rate" value={formatPercent(release.crash)} />
                <Stat label="p95 startup" value={Number.isFinite(release.p95StartupMs) && release.p95StartupMs > 0 ? `${release.p95StartupMs}ms` : 'n/a'} />
                <Stat label="Data quality" value={release.quality === null ? 'n/a' : `${release.quality}/100`} />
              </View>
              {release.score === null && <Text style={styles.sectionHint}>{release.recommendation}</Text>}
              <CrashBaselineStats release={release} />
            </>
          )}
        </View>
      ))}
    </View>
  );
}

function CrashBaselineStats({ release }: { release: ReleaseAssessment }) {
  const gap = crashBaselineGap(release);
  if (gap === null) return null;
  const range = crashRateRange(release);

  const expected = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(gap.expectedCrashes);
  return (
    <>
      <View style={styles.releaseStats}>
        <Stat label="Observed crashes" value={formatNumber(gap.observedCrashes)} />
        <Stat label="Expected at baseline" value={expected} />
        <Stat label="Crash-rate gap" value={formatCrashGap(gap.percentagePoints)} />
      </View>
      {range && (
        <Text style={styles.sectionHint}>
          95% crash-rate range · {formatPercent(range.low)} to {formatPercent(range.high)} · {range.includesBaseline
            ? 'includes the baseline, so the gap may be noise' : 'excludes the baseline'}
        </Text>
      )}
    </>
  );
}

function AnomalyView({
  anomalies,
}: {
  anomalies: ReleaseAssessment[];
}) {
  const [filter, setFilter] = useState<AnomalyFilter>('all');
  const options = [
    { key: 'all', label: 'All', items: anomalies },
    { key: 'pause', label: 'Pause', items: filterReleaseAnomalies(anomalies, 'pause') },
    { key: 'watch', label: 'Hold', items: filterReleaseAnomalies(anomalies, 'watch') },
  ] as const;
  const visible = options.find((option) => option.key === filter)?.items ?? anomalies;
  const exposure = summarizeTrackedSessions(visible);

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Anomaly feed</Text>
        <Text style={styles.sectionHint}>Each alert includes the rule and evidence behind the recommendation.</Text>
      </View>

      {anomalies.length > 0 && (
        <View style={styles.tabBar}>
          {options.map(({ key, label, items }) => (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityState={{ selected: filter === key }}
              onPress={() => setFilter(key)}
              style={[styles.tabButton, filter === key && styles.tabButtonActive]}
            >
              <Text style={[styles.tabText, filter === key && styles.tabTextActive]}>
                {label} ({items.length})
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {visible.length > 0 && (
        <Text style={styles.sectionHint}>
          {exposure.total === null ? 'Session exposure unavailable' : `${formatNumber(exposure.total)} sessions in selected alerts`}
          {exposure.missing > 0 && ` · ${exposure.missing} alerts without session counts`}
        </Text>
      )}
      {visible.length === 0 && (
        <Text style={styles.sectionHint}>
          {anomalies.length === 0 ? 'No rollout anomalies for the selected platform.' : 'No anomalies match this action.'}
        </Text>
      )}

      {visible.map((release) => (
        <View key={release.id} style={styles.anomalyRow}>
          <View style={[styles.severityRail, { backgroundColor: statusColor(release.status) }]} />
          <View style={styles.anomalyContent}>
            <Text style={styles.anomalyTitle}>
              {release.label} on {release.platform} · {release.status === 'pause' ? 'Pause rollout' : 'Monitor release'}
            </Text>
            <Text style={styles.sectionHint}>
              {release.channel} · {rolloutExposure(release.rollout)} · {sessionExposure(release.sessions)}
            </Text>
            <Text style={styles.anomalyBody}>{release.recommendation}</Text>
          </View>
        </View>
      ))}

      <View style={styles.ruleBox}>
        <Text style={styles.ruleTitle}>Rollback rule</Text>
        <Text style={styles.ruleText}>
          Pause when crash rate is above {rolloutRules.pauseCrashLift}x baseline after {rolloutRules.pauseRollout}% rollout,
          or when the blended health score falls below {rolloutRules.pauseScore}.
        </Text>
      </View>
    </View>
  );
}

function PipelineView({
  selectedRelease,
  choices,
  onSelect,
}: {
  selectedRelease: ReleaseAssessment;
  choices: ReleaseAssessment[];
  onSelect: (id: string) => void;
}) {
  const [attentionOnly, setAttentionOnly] = useState(false);
  const validationRows = pipelineChecks(selectedRelease);
  const visible = visibleChecks(validationRows, attentionOnly);
  const exposure = pipelineExposure(choices);
  const peers = peerRates(choices.filter(item => item.id !== selectedRelease.id));
  const coverage = summarizePipelineChecks(validationRows);

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Event pipeline</Text>
        <Text style={styles.sectionHint}>
          {selectedRelease.label} on {selectedRelease.platform} · {sessionExposure(selectedRelease.sessions)}
        </Text>
      </View>

      {choices.length > 1 && (
        <View style={styles.tabBar}>
          {choices.map((release) => {
            const selected = release.id === selectedRelease.id;
            const summary = pipelineReleaseSummary(release);
            return (
              <Pressable
                key={release.id}
                accessibilityRole="button"
                accessibilityLabel={`${release.label} on ${release.platform}, ${summary}`}
                accessibilityState={{ selected }}
                onPress={() => onSelect(release.id)}
                style={[styles.tabButton, selected && styles.tabButtonActive]}
              >
                <Text style={[styles.tabText, selected && styles.tabTextActive]}>
                  {release.label} · {release.platform}{"\n"}{summary}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      <View style={styles.pipeline}>
        {['App event', 'Validator', 'Dedupe', 'Aggregator', 'Decision'].map((step, index) => (
          <View key={step} style={styles.pipelineStep}>
            <View style={styles.stepNumber}>
              <Text style={styles.stepNumberText}>{index + 1}</Text>
            </View>
            <Text style={styles.stepText}>{step}</Text>
          </View>
        ))}
      </View>

      <View style={styles.releaseStats}>
        <Stat label="Within budget" value={String(coverage.withinBudget)} />
        <Stat label="Over budget" value={String(coverage.overBudget)} />
        <Stat label="Unavailable" value={String(coverage.unavailable)} />
      </View>
      <Text style={styles.sectionHint}>
        {exposure.measured ? `${formatNumber(exposure.breached)} of ${formatNumber(exposure.measured)} classified sessions on releases over budget` : 'No classified sessions'}
        {exposure.unknown > 0 && ` · ${exposure.unknown} releases unclassified`}
      </Text>
      <Pressable accessibilityRole="togglebutton" accessibilityState={{ checked: attentionOnly }}
        onPress={() => setAttentionOnly(!attentionOnly)}
        style={[styles.tabButton, attentionOnly && styles.tabButtonActive]}>
        <Text style={[styles.tabText, attentionOnly && styles.tabTextActive]}>At limit, over budget or unavailable</Text>
      </Pressable>
      {visible.length === 0 && <Text style={styles.sectionHint}>All checks have room for another event.</Text>}
      {visible.map((row) => (
        <View key={row.label} style={styles.validationRow}>
          <View>
            <Text style={styles.validationLabel}>{row.label}</Text>
            <Text style={styles.validationHint}>
              {row.count === null ? 'Event count unavailable' : `${formatNumber(row.count)} events`}
              {' · '}Limit {row.limit} per 1,000 sessions
            </Text>
            {choices.length > 1 && <Text style={styles.validationHint}>
              {peerLabel(peers[validationRows.indexOf(row)], choices.length - 1)}
            </Text>}
          </View>
          <View>
            <Text style={[styles.validationValue, row.aboveLimit && styles.validationValueHot]}>
              {rateLabel(row)}
            </Text>
            {row.remainingEvents !== null && (
              <Text style={styles.validationHint}>
                {row.remainingEvents > 0
                  ? `${formatNumber(row.remainingEvents)} events remaining`
                  : row.remainingEvents < 0
                    ? `${formatNumber(-row.remainingEvents)} events over budget`
                    : 'Event budget reached'}
              </Text>
            )}
          </View>
        </View>
      ))}

      <View style={styles.recommendationBox}>
        <Text style={styles.recommendationLabel}>Recommendation</Text>
        <Text style={styles.recommendationText}>{selectedRelease.recommendation}</Text>
      </View>
    </View>
  );
}

function ExpoOssView({ state, onRefresh }: { state: ExpoOssState; onRefresh: () => void }) {
  const [branch, setBranch] = useState<string | null>(null);
  const [trigger, setTrigger] = useState<string | null>(null);
  const [workflow, setWorkflow] = useState<string | null>(null);
  const [failuresOnly, setFailuresOnly] = useState(false);
  if (state.loading && !state.data) {
    return (
      <View style={styles.loadingState}>
        <ActivityIndicator color="#207a4c" size="large" />
        <Text style={styles.loadingTitle}>Loading expo/expo signals</Text>
        <Text style={styles.loadingText}>Reading repository, commit, and GitHub Actions data.</Text>
      </View>
    );
  }

  if (!state.data) {
    return (
      <View style={styles.errorState}>
        <Text style={styles.errorTitle}>Live data is unavailable</Text>
        <Text style={styles.errorText}>{state.error}</Text>
        <Pressable onPress={onRefresh} style={styles.retryButton}>
          <Text style={styles.retryButtonText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  const { repository, workflowRuns, commits, fetchedAt } = state.data;
  const branches = [...new Set(workflowRuns.map((run) => run.head_branch).filter(Boolean))].sort();
  const branchOptions = [...new Set([...(branch === null ? [] : [branch]), ...branches])].sort();
  const branchRuns = scopeWorkflowRuns(workflowRuns, branch);
  const triggers = workflowOptions(branchRuns.map(run => run.event), trigger);
  const triggered = scopeWorkflowTrigger(branchRuns, trigger);
  const files = workflowOptions(triggered.map(workflowFile), workflow);
  const scopedRuns = scopeWorkflowFile(triggered, workflow);
  const first = firstAttemptOutcomes(scopedRuns);
  const feedback = feedbackTime(scopedRuns);
  const failedTime = failedRuntime(scopedRuns);
  const backlog = workflowBacklog(scopedRuns);
  const sampleDates = formatWorkflowSampleDates(scopedRuns);
  const { passed, failed, unfinished, cancelled, excluded, successRate } = summarizeWorkflowRuns(scopedRuns);
  const breakdown = workflowFailureBreakdown(scopedRuns);
  const hotspots = workflow === null && files.length > 1 ? workflowFailureHotspots(scopedRuns) : [];
  const runtimes = summarizeWorkflowRuntimes(scopedRuns);
  const queueCoverage = queueTimingCoverage(scopedRuns);
  const queueWait = summarizeWorkflowQueueWait(scopedRuns);
  const oldestQueued = oldestQueuedFirstAttempt(scopedRuns, fetchedAt);
  const reruns = summarizeWorkflowReruns(scopedRuns);
  const visibleRuns = selectRecentWorkflowRuns(scopedRuns, failuresOnly);

  return (
    <View style={styles.section}>
      <Pressable onPress={() => openExternalUrl(EXPO_REPOSITORY_URL)} style={styles.sourceBand}>
        <View style={styles.sourceBandCopy}>
          <Text style={styles.sourceLabel}>LIVE SOURCE</Text>
          <Text style={styles.sourceTitle}>expo/expo</Text>
          <Text style={styles.sourceDescription}>
            Public GitHub API data. No token, private telemetry, or cached fixture.
          </Text>
        </View>
        <Text style={styles.sourceLink}>Open repository</Text>
      </Pressable>

      {branchOptions.length > 0 && (
        <ScrollView horizontal contentContainerStyle={[styles.heroGrid, { flexWrap: 'nowrap' }]}>
          {[null, ...branchOptions].map((option) => (
            <Pressable
              key={option === null ? 'scope:all' : `branch:${option}`}
              accessibilityRole="button"
              accessibilityState={{ selected: branch === option }}
              onPress={() => { setBranch(option); setTrigger(null); setWorkflow(null); }}
              style={[styles.tabButton, branch === option && styles.tabButtonActive]}
            >
              <Text style={[styles.tabText, branch === option && styles.tabTextActive]}>
                {option ?? 'All CI branches'}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {(triggers.length > 1 || trigger !== null) && (
        <ScrollView horizontal contentContainerStyle={[styles.heroGrid, { flexWrap: 'nowrap' }]}>
          {[null, ...triggers].map((option) => (
            <Pressable
              key={option === null ? 'all-triggers' : option}
              accessibilityRole="button"
              accessibilityState={{ selected: trigger === option }}
              onPress={() => { setTrigger(option); setWorkflow(null); }}
              style={[styles.tabButton, trigger === option && styles.tabButtonActive]}
            >
              <Text style={[styles.tabText, trigger === option && styles.tabTextActive]}>
                {option?.replace(/_/g, ' ') ?? 'All CI triggers'}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {(files.length > 1 || workflow !== null) && (
        <ScrollView horizontal contentContainerStyle={[styles.heroGrid, { flexWrap: 'nowrap' }]}>
          {[null, ...files].map((option) => (
            <Pressable
              key={option === null ? 'all-workflows' : `file:${option}`}
              accessibilityRole="button"
              accessibilityState={{ selected: workflow === option }}
              onPress={() => setWorkflow(option)}
              style={[styles.tabButton, workflow === option && styles.tabButtonActive]}
            >
              <Text style={[styles.tabText, workflow === option && styles.tabTextActive]}>
                {option ?? 'All workflows'}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      <Text style={styles.sectionHint}>
        {scopedRuns.length} sampled CI runs{sampleDates ? ` · ${sampleDates} UTC` : ''}
      </Text>
      <View style={styles.heroGrid}>
        <MetricBlock
          label="Stars"
          value={formatCompactNumber(repository.stargazers_count)}
          detail={`${formatCompactNumber(repository.forks_count)} forks`}
        />
        <MetricBlock
          label="CI success"
          value={successRate === null ? 'n/a' : `${Math.round(successRate * 100)}%`}
          detail={`${passed} passed · ${failed} failed\n${unfinished} unfinished (${backlog.queued} queued, ${backlog.running} running, ${backlog.other} other) · ${cancelled} cancelled · ${excluded} other`}
        />
        <MetricBlock
          label="Repository push"
          value={formatRelativeTime(repository.pushed_at)}
          detail={`${formatNumber(repository.open_issues_count)} open issues + PRs`}
        />
        <MetricBlock
          label="Success on unretried runs"
          value={first.successRate === null ? 'n/a' : formatPercent(first.successRate)}
          detail={`${first.passed} passed · ${first.failed} failed · excludes reruns`}
        />
        <MetricBlock
          label="Median CI feedback"
          value={feedback ? formatDuration(feedback.median) : 'n/a'}
          detail={feedback ? `Created to last update · ${feedback.count} first-attempt results` : 'No timed first-attempt results'}
        />
        <MetricBlock
          label="Failed CI runtime"
          value={failedTime ? formatDuration(failedTime.seconds) : 'n/a'}
          detail={`Sum of estimated durations · ${failedTime?.count ?? 0} of ${failed} failures timed`}
        />
        <MetricBlock
          label="Median CI runtime"
          value={runtimes ? formatDuration(runtimes.medianSeconds) : 'n/a'}
          detail={runtimes
            ? `90th percentile ${formatDuration(runtimes.p90Seconds)} · ${runtimes.count} of ${runtimes.eligible} pass/fail runs timed`
            : 'No usable completed run timings'}
        />
        <MetricBlock
          label="Median CI queue wait"
          value={queueWait ? formatDuration(queueWait.medianSeconds) : 'n/a'}
          detail={queueWait ? `P90 ${formatDuration(queueWait.p90Seconds)} · ${queueWait.count} timed first attempts · ${queueCoverage.missing} missing timings` : 'No usable first-attempt start times'}
        />
        <MetricBlock
          label="Oldest queued CI run"
          value={oldestQueued === null ? 'n/a' : formatDuration(oldestQueued)}
          detail="First attempts in the selected sample at refresh"
        />
        <MetricBlock
          label="CI rerun share"
          value={reruns.share === null ? 'n/a' : formatPercent(reruns.share)}
          detail={reruns.known === 0 ? 'No known attempt numbers' : `${reruns.rerun} of ${reruns.known} runs with known attempts`}
        />
      </View>

      {failed > 0 && (
        <Text style={styles.sectionHint}>
          Failed runs · {breakdown.failures} failures · {breakdown.startup} startup failures · {breakdown.timeouts} timeouts
        </Text>
      )}

      {hotspots.length > 0 && (
        <>
          <View style={styles.commitHeader}>
            <Text style={styles.sectionTitle}>Failure hotspots</Text>
            <Text style={styles.sectionHint}>Workflows with the most failed runs. Select one to filter the dashboard.</Text>
          </View>
          {hotspots.map((hotspot) => (
            <Pressable
              key={hotspot.file}
              accessibilityRole="button"
              accessibilityLabel={`Filter to ${hotspot.file}, ${hotspot.failed} of ${hotspot.decided} runs failed`}
              onPress={() => setWorkflow(hotspot.file)}
              style={styles.ossRow}
            >
              <View style={styles.ossRowCopy}>
                <Text numberOfLines={1} style={styles.ossRowTitle}>{hotspot.file}</Text>
                <Text style={styles.ossRowMeta}>
                  {hotspot.failed} of {hotspot.decided} pass/fail runs failed
                </Text>
              </View>
            </Pressable>
          ))}
        </>
      )}

      {state.error && (
        <View style={styles.inlineWarning}>
          <Text style={styles.inlineWarningText}>{state.error} Showing the last successful response.</Text>
        </View>
      )}

      <View style={styles.subsectionHeader}>
        <View>
          <Text style={styles.sectionTitle}>Recent automation</Text>
          <Text style={styles.sectionHint}>{failuresOnly ? 'Latest failed GitHub Actions runs.' : 'Latest non-skipped GitHub Actions runs.'}</Text>
        </View>
        <Pressable disabled={state.loading} onPress={onRefresh} style={styles.refreshButton}>
          {state.loading ? (
            <ActivityIndicator color="#183d62" size="small" />
          ) : (
            <Text style={styles.refreshButtonText}>Refresh</Text>
          )}
        </Pressable>
      </View>

      <Pressable
        accessibilityRole="togglebutton"
        accessibilityState={{ checked: failuresOnly }}
        onPress={() => setFailuresOnly(!failuresOnly)}
        style={[styles.tabButton, failuresOnly && styles.tabButtonActive]}
      >
        <Text style={[styles.tabText, failuresOnly && styles.tabTextActive]}>Failures only</Text>
      </Pressable>
      {visibleRuns.length === 0 && (
        <Text style={styles.sectionHint}>{failuresOnly ? 'No failures in this selection.' : 'No non-skipped runs in this selection.'}</Text>
      )}
      {visibleRuns.map((run) => {
        const outcome = run.conclusion ?? run.status;
        const timing = workflowTiming(run, fetchedAt);
        const attempt = describeRerunAttempt(run.run_attempt);
        const successful = outcome === 'success';
        const active = outcome === 'in_progress' || outcome === 'queued';
        return (
          <Pressable key={run.id} onPress={() => openExternalUrl(run.html_url)} style={styles.ossRow}>
            <View style={styles.ossRowCopy}>
              <Text numberOfLines={1} style={styles.ossRowTitle}>
                {run.name}
              </Text>
              <Text numberOfLines={1} style={styles.ossRowMeta}>
                {run.head_branch} | {formatRelativeTime(run.created_at)}
                {attempt && ` | ${attempt}`}
                {timing && ` | ${formatDuration(timing.seconds)} ${timing.kind === 'elapsed' ? 'elapsed at refresh' : 'runtime (est.)'}`}
              </Text>
            </View>
            <View
              style={[
                styles.runStatus,
                successful && styles.runStatusSuccess,
                active && styles.runStatusActive,
              ]}
            >
              <Text
                style={[
                  styles.runStatusText,
                  successful && styles.runStatusTextSuccess,
                  active && styles.runStatusTextActive,
                ]}
              >
                {outcome.replace('_', ' ').toUpperCase()}
              </Text>
            </View>
          </Pressable>
        );
      })}

      <View style={styles.commitHeader}>
        <Text style={styles.sectionTitle}>Latest commits</Text>
        <Text style={styles.sectionHint}>Fresh activity on the default branch.</Text>
      </View>

      {commits.slice(0, 5).map((commit) => (
        <Pressable
          key={commit.sha}
          onPress={() => openExternalUrl(commit.html_url)}
          style={styles.commitRow}
        >
          <Text numberOfLines={2} style={styles.commitTitle}>
            {commit.commit.message.split('\n')[0]}
          </Text>
          <Text style={styles.commitMeta}>
            {commit.sha.slice(0, 7)} | {commit.author?.login ?? commit.commit.author.name} |{' '}
            {formatRelativeTime(commit.commit.author.date)}
          </Text>
        </Pressable>
      ))}

      <Text style={styles.fetchedAt}>Fetched from GitHub {formatRelativeTime(fetchedAt)}</Text>
    </View>
  );
}

function Bar({
  label,
  value,
  max,
  color,
  muted,
}: {
  label: string;
  value: number;
  max: number;
  color: string;
  muted?: boolean;
}) {
  const width = crashBarWidth(value, max);

  return (
    <View style={styles.barBlock}>
      <View style={styles.barHeader}>
        <Text style={styles.barLabel}>{label}</Text>
        <Text style={styles.barValue}>{formatPercent(value)}</Text>
      </View>
      <View style={styles.barTrack}>
        <View style={[styles.barFill, { width, backgroundColor: muted ? '#9aaabd' : color }]} />
      </View>
    </View>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#f4f7fb',
  },
  page: {
    padding: 18,
    paddingBottom: 36,
    maxWidth: Platform.OS === 'web' ? 920 : undefined,
    width: '100%',
    alignSelf: 'center',
  },
  header: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 16,
  },
  eyebrow: {
    color: '#52708f',
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  title: {
    color: '#101820',
    fontSize: 34,
    fontWeight: '800',
    marginTop: 4,
  },
  livePill: {
    alignItems: 'center',
    backgroundColor: '#e7f5ed',
    borderRadius: 999,
    flexDirection: 'row',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  liveDot: {
    backgroundColor: '#207a4c',
    borderRadius: 5,
    height: 10,
    width: 10,
  },
  liveText: {
    color: '#207a4c',
    fontSize: 12,
    fontWeight: '800',
  },
  simulatedPill: {
    backgroundColor: '#fff3d6',
  },
  simulatedDot: {
    backgroundColor: '#b7791f',
  },
  simulatedText: {
    color: '#7a4f08',
  },
  subtitle: {
    color: '#40566d',
    fontSize: 16,
    lineHeight: 23,
    marginTop: 12,
  },
  heroGrid: {
    flexDirection: Platform.OS === 'web' ? 'row' : 'column',
    flexWrap: Platform.OS === 'web' ? 'wrap' : 'nowrap',
    gap: 10,
    marginTop: 20,
  },
  metricBlock: {
    backgroundColor: '#ffffff',
    borderColor: '#dde7f1',
    borderRadius: 8,
    borderWidth: 1,
    flex: 1,
    minWidth: Platform.OS === 'web' ? 210 : undefined,
    padding: 16,
  },
  metricLabel: {
    color: '#6f8296',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  metricValue: {
    color: '#101820',
    fontSize: 28,
    fontWeight: '800',
    marginTop: 6,
  },
  metricValueDanger: {
    color: '#d04437',
  },
  metricDetail: {
    color: '#52708f',
    fontSize: 13,
    marginTop: 4,
  },
  tabBar: {
    backgroundColor: '#dfe8f2',
    borderRadius: 8,
    flexDirection: 'row',
    gap: 4,
    marginTop: 18,
    padding: 4,
  },
  tabButton: {
    alignItems: 'center',
    borderRadius: 6,
    flex: 1,
    minHeight: 42,
    justifyContent: 'center',
  },
  tabButtonActive: {
    backgroundColor: '#ffffff',
  },
  tabText: {
    color: '#52708f',
    fontSize: 14,
    fontWeight: '800',
  },
  tabTextActive: {
    color: '#101820',
  },
  section: {
    marginTop: 18,
  },
  sectionHeader: {
    marginBottom: 12,
  },
  sectionTitle: {
    color: '#101820',
    fontSize: 22,
    fontWeight: '800',
  },
  sectionHint: {
    color: '#52708f',
    fontSize: 14,
    lineHeight: 20,
    marginTop: 3,
  },
  releaseCard: {
    backgroundColor: '#ffffff',
    borderColor: '#dde7f1',
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 12,
    padding: 14,
  },
  releaseTopRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between',
  },
  releaseName: {
    color: '#101820',
    fontSize: 18,
    fontWeight: '800',
  },
  releaseMeta: {
    color: '#52708f',
    fontSize: 13,
    marginTop: 4,
  },
  statusPill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '900',
  },
  scoreRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 14,
    marginTop: 16,
  },
  scoreBadge: {
    alignItems: 'center',
    backgroundColor: '#101820',
    borderRadius: 8,
    height: 86,
    justifyContent: 'center',
    width: 86,
  },
  scoreValue: {
    color: '#ffffff',
    fontSize: 31,
    fontWeight: '900',
  },
  scoreLabel: {
    color: '#b9c7d6',
    fontSize: 12,
    fontWeight: '700',
  },
  scoreDetails: {
    flex: 1,
    gap: 10,
  },
  barBlock: {
    gap: 5,
  },
  barHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  barLabel: {
    color: '#40566d',
    fontSize: 12,
    fontWeight: '700',
  },
  barValue: {
    color: '#40566d',
    fontSize: 12,
    fontWeight: '700',
  },
  barTrack: {
    backgroundColor: '#edf2f7',
    borderRadius: 999,
    height: 9,
    overflow: 'hidden',
  },
  barFill: {
    borderRadius: 999,
    height: 9,
  },
  releaseStats: {
    borderTopColor: '#edf2f7',
    borderTopWidth: 1,
    flexDirection: 'row',
    gap: 8,
    marginTop: 14,
    paddingTop: 12,
  },
  stat: {
    flex: 1,
  },
  statLabel: {
    color: '#6f8296',
    fontSize: 12,
    fontWeight: '700',
  },
  statValue: {
    color: '#101820',
    fontSize: 15,
    fontWeight: '800',
    marginTop: 4,
  },
  anomalyRow: {
    backgroundColor: '#ffffff',
    borderColor: '#dde7f1',
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    marginBottom: 10,
    overflow: 'hidden',
  },
  severityRail: {
    width: 6,
  },
  anomalyContent: {
    flex: 1,
    padding: 14,
  },
  anomalyTitle: {
    color: '#101820',
    fontSize: 16,
    fontWeight: '800',
  },
  anomalyBody: {
    color: '#40566d',
    fontSize: 14,
    lineHeight: 20,
    marginTop: 5,
  },
  ruleBox: {
    backgroundColor: '#eef6ff',
    borderColor: '#c9dff7',
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 4,
    padding: 14,
  },
  ruleTitle: {
    color: '#183d62',
    fontSize: 15,
    fontWeight: '900',
  },
  ruleText: {
    color: '#2e557c',
    fontSize: 14,
    lineHeight: 20,
    marginTop: 5,
  },
  pipeline: {
    gap: 9,
    marginBottom: 14,
  },
  pipelineStep: {
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderColor: '#dde7f1',
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 12,
  },
  stepNumber: {
    alignItems: 'center',
    backgroundColor: '#101820',
    borderRadius: 16,
    height: 32,
    justifyContent: 'center',
    width: 32,
  },
  stepNumberText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '900',
  },
  stepText: {
    color: '#101820',
    fontSize: 15,
    fontWeight: '800',
  },
  validationRow: {
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderColor: '#dde7f1',
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 9,
    padding: 14,
  },
  validationLabel: {
    color: '#101820',
    fontSize: 15,
    fontWeight: '800',
  },
  validationHint: {
    color: '#6f8296',
    fontSize: 12,
    marginTop: 3,
  },
  validationValue: {
    color: '#207a4c',
    fontSize: 22,
    fontWeight: '900',
  },
  validationValueHot: {
    color: '#d04437',
  },
  recommendationBox: {
    backgroundColor: '#fff8eb',
    borderColor: '#f3d9a6',
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 5,
    padding: 14,
  },
  recommendationLabel: {
    color: '#7a4f08',
    fontSize: 13,
    fontWeight: '900',
    textTransform: 'uppercase',
  },
  recommendationText: {
    color: '#4d3714',
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 21,
    marginTop: 5,
  },
  loadingState: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 300,
    padding: 24,
  },
  loadingTitle: {
    color: '#101820',
    fontSize: 18,
    fontWeight: '800',
    marginTop: 16,
  },
  loadingText: {
    color: '#52708f',
    fontSize: 14,
    marginTop: 6,
    textAlign: 'center',
  },
  errorState: {
    alignItems: 'flex-start',
    backgroundColor: '#fff1ef',
    borderColor: '#efc6c1',
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 18,
    padding: 18,
  },
  errorTitle: {
    color: '#8f2f26',
    fontSize: 17,
    fontWeight: '900',
  },
  errorText: {
    color: '#6d3b36',
    fontSize: 14,
    lineHeight: 20,
    marginTop: 5,
  },
  retryButton: {
    backgroundColor: '#8f2f26',
    borderRadius: 6,
    marginTop: 14,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  retryButtonText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '800',
  },
  sourceBand: {
    alignItems: Platform.OS === 'web' ? 'center' : 'flex-start',
    backgroundColor: '#eaf4ff',
    borderColor: '#bfd8f0',
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: Platform.OS === 'web' ? 'row' : 'column',
    flexWrap: 'wrap',
    gap: 14,
    justifyContent: 'space-between',
    padding: 16,
  },
  sourceBandCopy: {
    flex: 1,
  },
  sourceLabel: {
    color: '#31638f',
    fontSize: 11,
    fontWeight: '900',
  },
  sourceTitle: {
    color: '#101820',
    fontSize: 22,
    fontWeight: '900',
    marginTop: 3,
  },
  sourceDescription: {
    color: '#40566d',
    fontSize: 13,
    lineHeight: 19,
    marginTop: 4,
  },
  sourceLink: {
    color: '#185f9c',
    fontSize: 13,
    fontWeight: '900',
  },
  inlineWarning: {
    backgroundColor: '#fff8eb',
    borderColor: '#f3d9a6',
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 12,
    padding: 12,
  },
  inlineWarningText: {
    color: '#6a4a15',
    fontSize: 13,
    lineHeight: 18,
  },
  subsectionHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between',
    marginBottom: 12,
    marginTop: 24,
  },
  refreshButton: {
    alignItems: 'center',
    borderColor: '#a9bfd4',
    borderRadius: 6,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 36,
    minWidth: 74,
    paddingHorizontal: 11,
  },
  refreshButtonText: {
    color: '#183d62',
    fontSize: 12,
    fontWeight: '900',
  },
  ossRow: {
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderColor: '#dde7f1',
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between',
    marginBottom: 9,
    minHeight: 66,
    padding: 13,
  },
  ossRowCopy: {
    flex: 1,
    minWidth: 0,
  },
  ossRowTitle: {
    color: '#101820',
    fontSize: 14,
    fontWeight: '800',
  },
  ossRowMeta: {
    color: '#6f8296',
    fontSize: 12,
    marginTop: 5,
  },
  runStatus: {
    backgroundColor: '#fff1ef',
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  runStatusSuccess: {
    backgroundColor: '#e7f5ed',
  },
  runStatusActive: {
    backgroundColor: '#eaf4ff',
  },
  runStatusText: {
    color: '#a1362c',
    fontSize: 10,
    fontWeight: '900',
  },
  runStatusTextSuccess: {
    color: '#207a4c',
  },
  runStatusTextActive: {
    color: '#185f9c',
  },
  commitHeader: {
    marginBottom: 12,
    marginTop: 24,
  },
  commitRow: {
    borderBottomColor: '#d9e3ec',
    borderBottomWidth: 1,
    paddingHorizontal: 2,
    paddingVertical: 12,
  },
  commitTitle: {
    color: '#101820',
    fontSize: 14,
    fontWeight: '800',
    lineHeight: 20,
  },
  commitMeta: {
    color: '#6f8296',
    fontSize: 12,
    marginTop: 5,
  },
  fetchedAt: {
    color: '#6f8296',
    fontSize: 12,
    marginTop: 14,
    textAlign: 'right',
  },
});
