export function createSignalRequest(timeoutMs = 10_000) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    options: {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json' },
    },
    didTimeOut: () => timedOut,
    cancel() {
      clearTimeout(timer);
      controller.abort();
    },
  };
}

type SignalResponse = Pick<Response, 'ok' | 'status' | 'headers'>;

export class GitHubSignalResponseError extends Error {}

export async function resolveSignalResponses(requests: readonly Promise<Response>[]) {
  const results = await Promise.allSettled(requests);
  const responses = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  const failure = githubSignalFailure(responses);
  if (failure) throw new GitHubSignalResponseError(failure);

  return results.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

export function githubSignalFailure(responses: readonly SignalResponse[], now = Date.now()) {
  const failures = responses.filter((response) => !response.ok);
  const limited = failures.filter(({ status, headers }) => status === 429 ||
    (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after'))));
  if (limited.length > 0) {
    const seconds = Math.max(...limited.map(({ headers }) => retryDelay(headers, now)));
    if (seconds === 0) return 'GitHub rate limit reached. You can retry now.';
    if (seconds > 0) {
      const delay = seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)}m`;
      return `GitHub rate limit reached. Try again in ${delay}.`;
    }
    return 'GitHub rate limit reached. Try again later.';
  }
  return failures.length > 0 ? `GitHub request failed (HTTP ${failures[0].status}).` : null;
}

function retryDelay(headers: Headers, now: number) {
  const retry = headers.get('retry-after');
  if (retry !== null) {
    const seconds = /^\d+$/.test(retry) ? Number(retry) : Math.ceil((Date.parse(retry) - now) / 1000);
    if (Number.isFinite(seconds)) return Math.max(0, seconds);
  }

  const reset = headers.get('x-ratelimit-reset');
  if (reset === null || !/^\d+$/.test(reset)) return -1;
  const seconds = Math.ceil((Number(reset) * 1000 - now) / 1000);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : -1;
}
