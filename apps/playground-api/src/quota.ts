import { createHmac, randomBytes } from 'node:crypto';

/** Fixed-window counter with a bounded key table. */
export class WindowQuota {
  readonly #counts = new Map<string, { start: number; used: number }>();
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #now: () => number;
  readonly #maxKeys: number;

  constructor(limit: number, windowMs: number, now: () => number, maxKeys = 10_000) {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#now = now;
    this.#maxKeys = maxKeys;
  }

  /** Takes `cost` units, or nothing. A full table refuses new keys instead of forgetting old ones. */
  take(key: string, cost = 1): boolean {
    const now = this.#now();
    let entry = this.#counts.get(key);
    if (entry === undefined || now - entry.start >= this.#windowMs) {
      if (entry === undefined && this.#counts.size >= this.#maxKeys) this.sweep();
      if (entry === undefined && this.#counts.size >= this.#maxKeys) return false;
      entry = { start: now, used: 0 };
      this.#counts.set(key, entry);
    }
    if (entry.used + cost > this.#limit) return false;
    entry.used += cost;
    return true;
  }

  sweep(): void {
    const now = this.#now();
    for (const [key, entry] of this.#counts) {
      if (now - entry.start >= this.#windowMs) this.#counts.delete(key);
    }
  }
}

const SALT_LIFETIME_MS = 24 * 60 * 60_000;

/** Client addresses are only ever held as an HMAC under a salt that lives in memory for a day (section 10). */
export class AddressHasher {
  #salt = randomBytes(32);
  #since: number;
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
    this.#since = now();
  }

  hash(address: string): string {
    if (this.#now() - this.#since >= SALT_LIFETIME_MS) {
      this.#salt = randomBytes(32);
      this.#since = this.#now();
    }
    return createHmac('sha256', this.#salt).update(address).digest('hex');
  }
}
