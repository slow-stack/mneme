// In-process hot reload coordination for mneme's own settings writes.
//
// Why this exists: feature_flags / panel_mode / external-api edits are persisted
// in memory.db, which the DSH file watcher does not watch (and even if it did,
// it would reconcile the profile, not re-read the plugin's own kv). Until this
// module the panel had to tell the user to restart DSH (or toggle the plugin
// off and on in the plugin manager).
//
// The small fix: after a successful settings write that actually changes
// runtime inputs, wait for the HTTP response to finish, then call Cordis'
// fiber.restart() once. The next apply re-reads the kv and registers fresh
// routes/tools/listeners; the old fiber's disposer tears down its own set.
//
// Rules kept here (covered by test/live-reload.test.js):
//  * coalesce rapid saves: every schedule() resets the debounce timer, so
//    flipping three switches in a row costs one restart, not three;
//  * never restart a failed write: callers only call schedule() on the success
//    path;
//  * never restart after the plugin/api was disposed: cancel() clears the
//    timer and is registered in the api disposers;
//  * let already-running HTTP handlers finish before tearing down: the
//    scheduler waits for the activity tracker to drain (with a bounded grace),
//    so an in-flight SQLite transaction is not cut in half by store.close();
//  * if there is no fiber (standalone API, tests, old hosts), schedule()
//    returns false and callers report the old "needs manual restart" state
//    instead of pretending the reload happened.

export const LIVE_RELOAD_DEBOUNCE_MS = 300;
export const LIVE_RELOAD_DRAIN_GRACE_MS = 1500;

/**
 * Counts in-flight HTTP handlers and resolves drain() once none are running.
 * One tracker belongs to one createApi() instance, so a freshly mounted api
 * after reload starts from zero instead of inheriting old counters.
 */
export function createActivityTracker(graceMs = LIVE_RELOAD_DRAIN_GRACE_MS) {
  let active = 0;
  const waiters = [];

  function release() {
    if (active > 0) active -= 1;
    if (active !== 0) return;
    for (const done of waiters.splice(0)) done(true);
  }

  return {
    begin() {
      active += 1;
    },
    end() {
      release();
    },
    get active() {
      return active;
    },
    /** Resolve true when idle before the grace runs out; false on timeout. */
    drain() {
      if (active === 0) return Promise.resolve(true);
      return new Promise((resolve) => {
        let timer = null;
        const done = (settled) => {
          if (timer !== null) clearTimeout(timer);
          timer = null;
          resolve(settled === true);
        };
        waiters.push(done);
        timer = setTimeout(() => {
          const index = waiters.indexOf(done);
          if (index >= 0) waiters.splice(index, 1);
          timer = null;
          resolve(false);
        }, graceMs);
        if (timer && typeof timer.unref === "function") timer.unref();
      });
    }
  };
}

/**
 * Create the debounced restart scheduler owned by one api/plugin instance.
 *
 * restart: () => Promise|void — normally () => ctx.fiber.restart()
 * drain:   () => Promise<boolean> — optional in-flight request drain
 * setTimer/clearTimer exist so unit tests can drive a fake clock.
 */
export function createReloadScheduler({
  restart,
  debounceMs = LIVE_RELOAD_DEBOUNCE_MS,
  logger = null,
  drain = null,
  setTimer = setTimeout,
  clearTimer = clearTimeout
} = {}) {
  const available = typeof restart === "function";
  let timer = null;

  function fire() {
    timer = null;
    const run = () => {
      try {
        const result = restart();
        if (result && typeof result.catch === "function") {
          result.catch((error) => {
            logger?.warn?.(`[dsh-mneme] automatic hot reload failed: ${error?.message ?? error}`);
          });
        }
      } catch (error) {
        logger?.warn?.(`[dsh-mneme] automatic hot reload failed: ${error?.message ?? error}`);
      }
    };
    if (typeof drain === "function") {
      Promise.resolve()
        .then(() => drain())
        .then(run, run);
    } else {
      run();
    }
  }

  return {
    available,
    schedule() {
      if (!available) return false;
      if (timer !== null) clearTimer(timer);
      timer = setTimer(fire, debounceMs);
      if (timer && typeof timer.unref === "function") timer.unref();
      return true;
    },
    cancel() {
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    get pending() {
      return timer !== null;
    }
  };
}
