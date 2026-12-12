import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createSignalRequest, githubSignalFailure } from './signal-request.ts';

test('respects HTTP dates and the longest advertised retry window', () => {
  const now = Date.parse('2026-12-12T04:00:00Z');
  const earlier = new Response(null, { status: 429, headers: { 'retry-after': '5' } });
  const later = new Response(null, { status: 429, headers: { 'retry-after': 'Sat, 12 Dec 2026 04:02:00 GMT' } });
  assert.equal(githubSignalFailure([earlier, later], now), 'GitHub rate limit reached. Try again in 2m.');
});

test('prefers rate-limit guidance when another endpoint also failed', () => {
  const failed = new Response(null, { status: 503 });
  const limited = new Response(null, { status: 429, headers: { 'retry-after': '25' } });
  assert.equal(githubSignalFailure([failed, limited]), 'GitHub rate limit reached. Try again in 25s.');
  assert.equal(githubSignalFailure([failed]), 'GitHub request failed (HTTP 503).');
  assert.equal(githubSignalFailure([new Response()]), null);
});

test('uses a GitHub reset timestamp and distinguishes ordinary forbidden requests', () => {
  const limited = new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '170' } });
  assert.equal(githubSignalFailure([limited], 100000), 'GitHub rate limit reached. Try again in 2m.');
  assert.equal(githubSignalFailure([limited], 170000), 'GitHub rate limit reached. Try again later.');
  assert.equal(githubSignalFailure([new Response(null, { status: 403 })]), 'GitHub request failed (HTTP 403).');
});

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
