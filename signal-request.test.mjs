import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createSignalRequest } from './signal-request.ts';

test('aborts immediately on cancellation without presenting it as a timeout', () => {
  const request = createSignalRequest();
  assert.equal(request.options.signal.aborted, false);
  request.cancel();
  assert.equal(request.options.signal.aborted, true);
  assert.equal(request.didTimeOut(), false);
});

test('marks deadline-driven aborts as a timeout', async () => {
  const request = createSignalRequest(0);
  await once(request.options.signal, 'abort');
  assert.equal(request.didTimeOut(), true);
  request.cancel();
});
