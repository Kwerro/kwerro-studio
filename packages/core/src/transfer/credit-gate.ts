// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Counts what a sender may still send. `take` waits for a credit, so a fast
 * sender cannot run ahead of a slow receiver and fill memory. Once closed,
 * waiting and later takes reject with the reason given.
 */
export class CreditGate {
  private available: number;
  private readonly waiting: { resolve(): void; reject(reason: unknown): void }[] = [];
  private closed: { reason: unknown } | undefined;

  constructor(initial = 0) {
    this.available = initial;
  }

  async take(): Promise<void> {
    if (this.closed) throw this.closed.reason;
    if (this.available > 0) {
      this.available -= 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      this.waiting.push({ resolve, reject });
    });
  }

  grant(count: number): void {
    this.available += count;
    while (this.available > 0) {
      const next = this.waiting.shift();
      if (!next) return;
      this.available -= 1;
      next.resolve();
    }
  }

  close(reason: unknown): void {
    this.closed ??= { reason };
    for (const waiter of this.waiting.splice(0)) waiter.reject(reason);
  }
}
