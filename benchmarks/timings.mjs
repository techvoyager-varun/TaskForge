// A clock jump can leave plausible percentiles even when one interval is negative.
// Reject the complete series so a corrupt observation cannot silently skew the mean.
export function summarizeTimings(name, values, expected) {
  if (!values.length || values.length !== expected)
    throw new Error(`${name}: expected ${expected} samples, received ${values.length}`);
  const sorted = values.map((raw, index) => {
    // PostgreSQL returns EXTRACT numeric values as strings, including fractional ms.
    const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
    if (!Number.isFinite(value) || value < 0)
      throw new Error(
        `${name}: invalid duration at sample ${index + 1}. Check timestamps and rerun.`,
      );
    return value;
  });
  sorted.sort((a, b) => a - b);
  const percentile = (p) => sorted[Math.ceil(sorted.length * p) - 1];
  return {
    samples: sorted.length,
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
  };
}
