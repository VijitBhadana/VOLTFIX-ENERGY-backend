import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

const digest = (v: string) => createHash('sha256').update(v).digest();
/** Compares two secrets in constant time, whatever their lengths. */
export const sameSecret = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/** Reachable without the website in between: uptime monitors and the host's own health check. */
const OPEN = new Set(['/api/health', '/api/status']);

/**
 * With PROXY_SECRET set, only the website's server may call the API. It sends the secret and the
 * visitor's IP with each call. Without this, anyone could call the backend's public address with a
 * made-up X-Forwarded-For and be counted as a new visitor every time, past all per-IP limits.
 */
export function onlyFromWebsite(secret: string | undefined) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const given = req.headers['x-proxy-secret'];
    const ip = req.headers['x-client-ip'];
    delete req.headers['x-proxy-secret'];
    delete req.headers['x-client-ip'];
    if (!secret) return next();
    if (typeof given === 'string' && sameSecret(given, secret)) {
      if (typeof ip === 'string' && isIP(ip)) Object.defineProperty(req, 'ip', { value: ip, configurable: true });
      return next();
    }
    if (OPEN.has(req.path)) return next();
    res.status(403).json({ error: 'Forbidden.' });
  };
}

/** What limits count by: the IPv4 address, or the /64 of an IPv6 one (a single line gets a whole /64). */
export function ipKey(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1];
  if (isIP(ip) !== 6) return ip;
  const [head, tail] = ip.toLowerCase().split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
