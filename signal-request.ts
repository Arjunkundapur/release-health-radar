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
