import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeTimings } from '../../benchmarks/timings.mjs';

test('benchmark summaries preserve zero and fractional PostgreSQL timings', () => {
  assert.deepEqual(summarizeTimings('execution_ms', ['2.5', 0, '1.25'], 3), {
    samples: 3,
    mean: 1.25,
    p50: 1.25,
    p95: 2.5,
    p99: 2.5,
  });
});

test('a single corrupt or missing interval prevents a benchmark summary', () => {
  for (const bad of ['-0.001', -15, null, undefined, '', ' ', NaN, Infinity, 'NaN']) {
    assert.throws(() => summarizeTimings('execution_ms', [1, bad, 2], 3), /execution_ms: invalid/);
  }
  assert.throws(() => summarizeTimings('queue_wait_ms', [10], 80), /expected 80/);
  assert.throws(() => summarizeTimings('queue_wait_ms', [], 0), /expected 0/);
});
