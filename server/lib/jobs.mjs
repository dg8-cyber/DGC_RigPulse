import crypto from 'node:crypto';

/**
 * Work that must not be cut off half way: repairs, installs, backups, scans, app updates and every
 * request that changes something. The server stays open while any of it is unfinished, even after the
 * last window has closed.
 */
const unfinished = new Map();
const listeners = new Set();
let restarting = false;

function notifyListeners() {
  for (const listener of listeners) listener();
}

/**
 * Registers work that is starting. Call `finish()` in a `finally` block once it is over.
 *
 * - `title` is what the user sees while the job runs, such as "Backing up drivers". Work without a
 *   title is not shown. It only keeps the server open, which is enough for a change that takes a moment.
 * - `stopNote` tells the user what stopping part way leaves behind, and puts a Stop button next to the
 *   job. The caller must then really stop the work when `signal` is aborted.
 * - `exclusive` is for an app update, which ends with a restart: it can't run next to another job.
 */
export function startJob({ kind = 'change', title = null, stopNote = null, exclusive = false } = {}) {
  if (restarting) {
    return {
      ok: false,
      status: 503,
      error: 'DGC_RigPulse is restarting to finish an update. Try again in a moment.',
    };
  }

  const activeJobs = [...unfinished.values()];
  if (exclusive && activeJobs.length > 0) {
    const titled = activeJobs.find((job) => job.title);
    return {
      ok: false,
      status: 409,
      error: titled
        ? `"${titled.title}" is still running. Install the update once it has finished.`
        : 'Another change is still finishing. Install the update once it has finished.',
    };
  }
  if (activeJobs.some((job) => job.exclusive)) {
    return {
      ok: false,
      status: 409,
      error: 'DGC_RigPulse is updating itself and will restart soon. Try again after that.',
    };
  }

  const controller = new AbortController();
  const id = crypto.randomUUID();
  unfinished.set(id, {
    id,
    kind,
    title,
    stopNote,
    exclusive,
    controller,
    startedAt: new Date().toISOString(),
  });
  if (title) notifyListeners();

  return {
    ok: true,
    signal: controller.signal,
    finish() {
      if (unfinished.delete(id) && title) notifyListeners();
    },
  };
}

/** The running jobs to show to the user, oldest first. */
export function listJobs() {
  return [...unfinished.values()]
    .filter((job) => job.title)
    .map(({ id, kind, title, startedAt, stopNote, controller }) => ({
      id,
      kind,
      title,
      startedAt,
      stopNote,
      stopping: controller.signal.aborted,
    }));
}

export function stopJob(id) {
  const job = unfinished.get(id);
  if (!job?.title) {
    return { ok: false, status: 404, error: 'That job has already finished.' };
  }
  if (!job.stopNote) {
    return { ok: false, status: 400, error: `"${job.title}" can't be stopped part way.` };
  }
  job.controller.abort();
  notifyListeners();
  return { ok: true };
}

/** Calls `listener` whenever a job starts, finishes or is being stopped. Returns a function that ends it. */
export function onJobsChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function hasUnfinishedWork() {
  return unfinished.size > 0;
}

/** For the last moments before an update closes the app: running work may finish, but nothing new starts. */
export function refuseNewWork() {
  restarting = true;
}

export function isRefusingNewWork() {
  return restarting;
}
