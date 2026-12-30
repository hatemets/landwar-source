import rateLimit from "express-rate-limit";
import { isHashedAssetPath } from "./StaticAssetCache";

/**
 * The master's per-IP request limit. Hashed assets don't count: a page loads
 * dozens at once, and until nginx has cached them (after each deploy) every
 * one reaches the master, so counting them left players with broken icons.
 */
export function masterRateLimit() {
  return rateLimit({
    windowMs: 1000, // 1 second
    max: 20, // 20 requests per IP per second
    skip: (req) => isHashedAssetPath(req.path),
  });
}
