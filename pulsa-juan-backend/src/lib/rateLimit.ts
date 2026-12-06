import { NextFunction, Request, Response } from 'express';

/**
 * Express middleware that allows each client IP at most `max` requests per `windowMs`, counted in
 * memory per process; one request over the limit gets 429 `RATE_LIMITED`.
 */
export function rateLimitPerIp(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = String(req.headers['x-real-ip'] ?? req.ip ?? 'unknown');
    const now = Date.now();
    const entry = hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
      return next();
    }
    entry.count += 1;
    if (entry.count > max) return res.status(429).json({ error: 'Terlalu banyak percobaan. Coba lagi sebentar lagi.', code: 'RATE_LIMITED' });
    next();
  };
}
