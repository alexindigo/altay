// Runs one node from its settings until the system asks it to stop.
import type { Authority, Names } from './authority.ts';
import { startFacade } from './facade.ts';
import { type Running, startHome } from './home.ts';
import { createLog, divertConsole, kindOf, type Log } from './log.ts';
import { loadSettings, SettingsError } from './settings.ts';
import { StartError } from './start-error.ts';

const SIGNALS = ['SIGINT', 'SIGTERM'] as const;

/** Returns the exit code. Only tests give it something of their own. */
export async function serve(outside: Authority & Names = {}): Promise<number> {
  let log = createLog('info');
  try {
    const settings = await loadSettings();
    log = createLog(settings.log.level);
    divertConsole(log);
    const stop = stopRequested();
    const running = settings.role === 'home'
      ? await startHome(settings, log, outside)
      : await startFacade(settings, log, outside);
    log.info('started', { role: settings.role, ...running.ports });
    await stop;
    return await finish(running, log);
  } catch (error) {
    explain(error, log);
    return 1;
  }
}

async function finish(running: Running, log: Log): Promise<number> {
  log.info('stopping');
  await running[Symbol.asyncDispose]();
  log.info('stopped');
  return 0;
}

/** The first signal ends the work in order. A second one ends the process at once. */
function stopRequested(): Promise<void> {
  return new Promise((resolve) => {
    const stop = () => {
      for (const signal of SIGNALS) Deno.removeSignalListener(signal, stop);
      resolve();
    };
    for (const signal of SIGNALS) Deno.addSignalListener(signal, stop);
  });
}

/** Mistakes of the operator are explained in words, everything else only by its kind. */
export function explain(error: unknown, log: Log): void {
  if (error instanceof SettingsError) {
    for (const problem of error.problems) {
      log.error('settings', { problem });
    }
  } else if (error instanceof StartError) {
    log.error(error.event, { problem: error.message });
  } else {
    log.error('start-failed', kindOf(error));
  }
}
