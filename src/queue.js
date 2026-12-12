// The build queue. Building an app is the heaviest thing the server does (a build can
// take 1 to 2 GB of memory for a few minutes), so only MAX_CONCURRENT_BUILDS run at once
// and the rest wait their turn: higher-priority plans first, then first come, first served.
// A build also waits while the server is short of memory, for at most `maxHoldMs`, so
// that a busy server slows builds down but never stops them for good.
export function createBuildQueue({ max = 1, canStart = async () => null, retryMs = 15000, maxHoldMs = 10 * 60 * 1000, log = console, now = () => Date.now(), timer = setTimeout } = {}) {
  const waiting = []; // { slug, priority, seq, since, start, onWait }
  const running = new Map(); // slug -> started at
  let seq = 0;
  let pumping = false;
  let retry = null;
  let held = null; // why the head of the queue is being held back

  const order = (a, b) => b.priority - a.priority || a.seq - b.seq;

  function tell() {
    waiting.sort(order);
    waiting.forEach((w, i) => {
      try { w.onWait?.({ ahead: i + running.size, held }); } catch { /* a note only */ }
    });
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (waiting.length && running.size < Math.max(1, max)) {
        waiting.sort(order);
        const next = waiting[0];
        let reason = null;
        try { reason = await canStart(next); } catch (e) { log.error?.(`[queue] ${e.message}`); }
        if (reason && now() - next.since < maxHoldMs) {
          held = reason;
          tell();
          if (!retry) {
            retry = timer(() => { retry = null; pump(); }, retryMs);
            retry?.unref?.();
          }
          return;
        }
        if (reason) log.info?.(`[queue] ${next.slug} starts although ${reason}: it has waited ${Math.round((now() - next.since) / 60000)} minutes`);
        held = null;
        waiting.shift();
        running.set(next.slug, now());
        next.start();
        tell();
      }
    } finally {
      pumping = false;
    }
  }

  return {
    // Resolves with a release() to call when the build has finished (or failed).
    acquire({ slug, priority = 0, onWait }) {
      return new Promise((resolve) => {
        const release = () => {
          if (running.delete(slug)) pump();
        };
        waiting.push({ slug, priority, seq: seq++, since: now(), onWait, start: () => resolve(release) });
        tell();
        pump();
      });
    },
    state: () => ({
      max: Math.max(1, max),
      held,
      running: [...running].map(([slug, at]) => ({ slug, since: new Date(at).toISOString() })),
      waiting: [...waiting].sort(order).map((w) => ({ slug: w.slug, priority: w.priority, since: new Date(w.since).toISOString() })),
    }),
  };
}
