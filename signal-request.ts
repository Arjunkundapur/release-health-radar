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

export function githubSignalFailure(responses: readonly SignalResponse[], now = Date.now()) {
  const failures = responses.filter((response) => !response.ok);
  const limited = failures.find(({ status, headers }) => status === 429 ||
    (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after'))));
  if (limited) {
    const retry = limited.headers.get('retry-after');
    const reset = limited.headers.get('x-ratelimit-reset');
    const seconds = retry !== null && /^\d+$/.test(retry)
      ? Number(retry)
      : reset !== null && /^\d+$/.test(reset)
        ? Math.ceil((Number(reset) * 1000 - now) / 1000)
        : 0;
    if (Number.isFinite(seconds) && seconds > 0) {
      const delay = seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)}m`;
      return `GitHub rate limit reached. Try again in ${delay}.`;
    }
    return 'GitHub rate limit reached. Try again later.';
  }
  return failures.length > 0 ? `GitHub request failed (HTTP ${failures[0].status}).` : null;
}
