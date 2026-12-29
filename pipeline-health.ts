import type { Release } from './release-health';

const checks = [
  { key: 'schemaErrors', label: 'Schema errors', limit: 4 },
  { key: 'duplicateEvents', label: 'Duplicate events', limit: 12 },
  { key: 'lateEvents', label: 'Late arrivals', limit: 26 },
] as const;

type PipelineSample = Pick<Release, 'sessions' | (typeof checks)[number]['key']>;

export function selectPipelineRelease<T extends Pick<Release, 'id'>>(
  rankedReleases: readonly T[],
  preferredId: string | null,
): T | undefined {
  return rankedReleases.find((release) => release.id === preferredId) ?? rankedReleases[0];
}

export function pipelineChecks(sample: PipelineSample) {
  return checks.map(({ key, label, limit }) => {
    const observed = sample[key];
    const count = Number.isSafeInteger(observed) && observed >= 0 ? observed : null;
    const hasSessions = Number.isSafeInteger(sample.sessions) && sample.sessions > 0;
    const rate = hasSessions && count !== null ? (count * 1000) / sample.sessions : null;
    const remainingEvents = hasSessions && count !== null ? eventBudget(sample.sessions, limit) - count : null;
    return { label, count, rate, limit, remainingEvents, aboveLimit: remainingEvents !== null && remainingEvents < 0 };
  });
}

function eventBudget(sessions: number, limit: number) {
  // Split exposure before multiplying so safe-integer session counts stay exact.
  const remainder = sessions % 1000;
  return ((sessions - remainder) / 1000) * limit + Math.floor((remainder * limit) / 1000);
}

export function summarizePipelineChecks(rows: ReturnType<typeof pipelineChecks>) {
  let withinBudget = 0;
  let overBudget = 0;
  let unavailable = 0;
  for (const row of rows) {
    if (row.remainingEvents === null) unavailable += 1;
    else if (row.aboveLimit) overBudget += 1;
    else withinBudget += 1;
  }
  return { withinBudget, overBudget, unavailable };
}

export function prioritizePipelineChecks(rows: ReturnType<typeof pipelineChecks>) {
  const overBudget = rows.filter((row) => row.aboveLimit);
  const other = rows.filter((row) => !row.aboveLimit);
  return [...overBudget, ...other];
}

export function pipelineReleaseSummary(sample: PipelineSample) {
  const { overBudget, unavailable } = summarizePipelineChecks(pipelineChecks(sample));
  const warnings = [];
  if (overBudget) warnings.push(`${overBudget} over budget`);
  if (unavailable) warnings.push(`${unavailable} unavailable`);
  return warnings.join(' · ') || 'All within budget';
}

export function peerRates(samples: readonly PipelineSample[]) {
  return checks.map(({ key }) => {
    let events = 0;
    let sessions = 0;
    let measured = 0;
    for (const sample of samples) {
      if (!Number.isSafeInteger(sample.sessions) || sample.sessions <= 0 ||
          !Number.isSafeInteger(sample[key]) || sample[key] < 0) continue;
      sessions += sample.sessions;
      events += sample[key];
      measured++;
    }
    return { measured, rate: sessions ? events * 1000 / sessions : null };
  });
}

export function pipelineExposure(samples: readonly PipelineSample[]) {
  let breached = 0, measured = 0, unknown = 0;
  for (const sample of samples) {
    const summary = summarizePipelineChecks(pipelineChecks(sample));
    if (!summary.overBudget && summary.unavailable) {
      unknown++;
      continue;
    }
    measured += sample.sessions;
    if (summary.overBudget) breached += sample.sessions;
  }
  return { breached, measured, unknown };
}

export function visibleChecks(rows: ReturnType<typeof pipelineChecks>, attentionOnly: boolean) {
  return prioritizePipelineChecks(rows).filter(row =>
    !attentionOnly || row.remainingEvents === null || row.remainingEvents <= 0);
}

export function rateLabel(row: ReturnType<typeof pipelineChecks>[number]) {
  if (row.rate === null) return 'Unavailable';
  const rounded = row.rate.toFixed(2);
  if (row.aboveLimit && Number(rounded) === row.limit) return `>${rounded} / 1k`;
  if (row.rate > 0 && Number(rounded) === 0) return '<0.01 / 1k';
  return `${rounded} / 1k`;
}

export function peerLabel(peer: ReturnType<typeof peerRates>[number], total: number) {
  const coverage = `${peer.measured} of ${total} peers`;
  if (peer.rate === null) return `Unavailable · ${coverage}`;
  const rounded = peer.rate.toFixed(2);
  const rate = peer.rate > 0 && Number(rounded) === 0 ? '<0.01' : rounded;
  return `${rate} / 1k · ${coverage}`;
}
