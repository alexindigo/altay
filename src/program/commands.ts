// The commands besides `serve`. They speak to a person and not to a log.
import { backUp, restore } from './backup.ts';
import { isHealthy } from './health.ts';
import { loadSettings, type Settings, SettingsError } from './settings.ts';
import { StartError } from './start-error.ts';

async function backupCommand(
  { data }: Settings,
  file: string,
): Promise<string> {
  await backUp(data, file);
  return `The backup is complete. Keep it safe: whoever has it can read everything.`;
}

function restoreCommand({ data }: Settings, file: string): string {
  const old = restore(data, file);
  const kept = old === null
    ? ''
    : `\nThe data from before is kept as ${old}. Remove it when you do not need it any more.`;
  return `The backup is in place.${kept}
Start Altay, then check the devices and who can see what: changes from after the backup are not in it.`;
}

const COMMANDS = { backup: backupCommand, restore: restoreCommand };
export type FileCommand = keyof typeof COMMANDS;

export function isFileCommand(name: string): name is FileCommand {
  return Object.hasOwn(COMMANDS, name);
}

export function runFileCommand(
  name: FileCommand,
  file: string,
): Promise<number> {
  return run(async (settings) => await COMMANDS[name](settings, file));
}

export function runHealth(): Promise<number> {
  return run(async ({ http }) => {
    if (await isHealthy(http)) return 'Altay answers.';
    throw new StartError('unhealthy', 'Altay does not answer.');
  });
}

/** Prints the answer of `work`. Returns the exit code. */
async function run(
  work: (settings: Settings) => Promise<string>,
): Promise<number> {
  try {
    console.log(await work(await loadSettings()));
    return 0;
  } catch (error) {
    if (!(error instanceof StartError || error instanceof SettingsError)) {
      throw error;
    }
    console.error(error.message);
    return 1;
  }
}
