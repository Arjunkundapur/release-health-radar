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
    const count = sample[key];
    const rate = sample.sessions > 0 ? (count * 1000) / sample.sessions : null;
    return { label, count, rate, limit, aboveLimit: rate !== null && rate > limit };
  });
}
