// In-memory FIFO queue for judging jobs.
// A submission id is queued at most once (dedupe protects startup recovery
// from racing a fresh submission), and N workers consume it in order.
export function createJudgeQueue({ workers = 2, run }) {
  const queue = [];
  const active = new Set();
  const waiters = new Set();

  function signal() {
    for (const resolve of waiters) {
      waiters.delete(resolve);
      resolve();
    }
  }

  function enqueue(id) {
    if (active.has(id) || queue.includes(id)) return false;
    queue.push(id);
    signal();
    return true;
  }

  async function worker() {
    for (;;) {
      if (queue.length === 0) {
        await new Promise((resolve) => waiters.add(resolve));
        continue;
      }
      const id = queue.shift();
      active.add(id);
      try {
        await run(id);
      } catch (err) {
        console.error(`Judge worker error on submission ${id}:`, err);
      } finally {
        active.delete(id);
        // Wake any idle workers in case more items are still waiting.
        signal();
      }
    }
  }

  for (let i = 0; i < workers; i++) worker();

  return {
    enqueue,
    get size() { return queue.length; },
    get activeCount() { return active.size; },
  };
}
