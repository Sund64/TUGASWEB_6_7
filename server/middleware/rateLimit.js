import { HttpError } from '../errors/HttpError.js'

/**
 * Simple in-memory per-user fixed-window rate limiter.
 * Protects expensive endpoints (such as AI proxy calls) against
 * OWASP API4:2023 Unrestricted Resource Consumption / LLM10 Unbounded Consumption.
 */
export function createRateLimiter({
  limit = 10,
  windowMs = 60_000,
  message = 'Terlalu banyak permintaan. Coba lagi sebentar.',
} = {}) {
  const buckets = new Map()

  return function rateLimitMiddleware(req, res, next) {
    const key = req.userId || req.ip || 'anonymous'
    const now = Date.now()
    const entry = buckets.get(key)

    if (!entry || now >= entry.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs })
      res.setHeader('X-RateLimit-Limit', String(limit))
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - 1)))
      next()
      return
    }

    if (entry.count >= limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
      res.setHeader('Retry-After', String(retryAfterSeconds))
      res.setHeader('X-RateLimit-Limit', String(limit))
      res.setHeader('X-RateLimit-Remaining', '0')
      next(new HttpError(429, message))
      return
    }

    entry.count += 1
    res.setHeader('X-RateLimit-Limit', String(limit))
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - entry.count)))
    next()
  }
}
