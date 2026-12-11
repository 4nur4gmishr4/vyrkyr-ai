export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

interface Bucket {
  timestamps: number[];
}

/** In-memory sliding-window rate limiter with bounded bucket pruning. */
export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, Bucket>();

  constructor(opts: { maxRequests: number; windowMs: number; now?: () => number }) {
    this.maxRequests = opts.maxRequests;
    this.windowMs = opts.windowMs;
    this.now = opts.now ?? Date.now;
  }

  check(key: string): RateLimitResult {
    const current = this.now();
    const cutoff = current - this.windowMs;

    if (this.buckets.size > 4096) {
      this.prune(cutoff);
    }

    const bucket = this.buckets.get(key) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

    if (bucket.timestamps.length >= this.maxRequests) {
      const oldest = bucket.timestamps[0] ?? current;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - current);
      this.buckets.set(key, bucket);
      return { allowed: false, remaining: 0, retryAfterMs };
    }

    bucket.timestamps.push(current);
    this.buckets.set(key, bucket);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - bucket.timestamps.length),
      retryAfterMs: 0,
    };
  }

  private prune(cutoff: number): void {
    for (const [key, bucket] of this.buckets.entries()) {
      const active = bucket.timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        bucket.timestamps = active;
      }
    }
  }
}
