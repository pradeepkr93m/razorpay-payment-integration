import { describe, expect, it } from 'vitest';
import { callWithRetry, GatewayError, toGatewayError } from '../src/gateway.js';

const fast = { baseDelayMs: 1, timeoutMs: 50 };

/** Fails with each given error in turn, then succeeds. */
function failing(...errors: unknown[]) {
  const state = { calls: 0 };
  const operation = async () => {
    const err = errors[state.calls];
    state.calls += 1;
    if (err) throw err;
    return 'ok';
  };
  return { state, operation };
}

describe('toGatewayError', () => {
  it.each([
    [400, 'bad_request', false],
    [401, 'misconfigured', false],
    [404, 'rejected', false],
    [429, 'unavailable', false],
    [500, 'unavailable', true],
    [503, 'unavailable', true],
  ])('maps HTTP %i to %s', (statusCode, kind, retryable) => {
    const err = toGatewayError({ statusCode, error: { code: 'X', description: 'why' } });
    expect(err).toMatchObject({ kind, retryable, message: 'why', code: 'X' });
  });

  it('treats an SDK error without a status as a network failure', () => {
    const err = toGatewayError(new TypeError("Cannot read properties of undefined (reading 'status')"));
    expect(err).toMatchObject({ kind: 'unavailable', retryable: true });
  });
});

describe('callWithRetry', () => {
  it('recovers when a 5xx clears within two retries', async () => {
    const { state, operation } = failing({ statusCode: 502 }, { statusCode: 503 });
    await expect(callWithRetry(operation, fast)).resolves.toBe('ok');
    expect(state.calls).toBe(3);
  });

  it('gives up after two retries', async () => {
    const { state, operation } = failing(...Array(5).fill({ statusCode: 500 }));
    await expect(callWithRetry(operation, fast)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(state.calls).toBe(3);
  });

  it.each([400, 401, 429])('never retries a %i', async (statusCode) => {
    const { state, operation } = failing({ statusCode });
    await expect(callWithRetry(operation, fast)).rejects.toBeInstanceOf(GatewayError);
    expect(state.calls).toBe(1);
  });

  it('times out a call that never answers', async () => {
    const hang = () => new Promise<never>(() => {});
    await expect(callWithRetry(hang, { ...fast, timeoutMs: 5 })).rejects.toMatchObject({ code: 'TIMEOUT' });
  });
});
