/**
 * Background heartbeat for hosts: calls `fn` about every 100 ms even while the tab is hidden or minimised,
 * so a host keeps running the round (bots, timer, publishing) for everyone else.
 */
export function startTicker(fn: () => void): () => void {
  try {
    const w = new Worker(new URL('./ticker.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = () => fn();
    return () => w.terminate();
  } catch {
    const id = setInterval(fn, 100);
    return () => clearInterval(id);
  }
}
