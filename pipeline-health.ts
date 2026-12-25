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
