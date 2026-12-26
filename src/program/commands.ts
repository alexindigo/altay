// The commands besides `serve`. They speak to a person and not to a log.
import { backUp, restore } from './backup.ts';
import { giveNewPassword } from './new-password.ts';
import { type Input, readNewPassword } from './password-input.ts';
import { isHealthy } from './health.ts';
import { loadSettings, type Settings, SettingsError } from './settings.ts';
import { StartError } from './start-error.ts';
import { forgetHome } from './unpair.ts';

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
  return `The backup is in place, in the folder ${data}.${kept}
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

/** Without `--yes` it only says what it would do. */
export function runUnpair(isCertain: boolean): Promise<number> {
  return run(({ role, data }) => {
    if (role !== 'facade') {
      throw new StartError(
        'not-facade',
        'This is for a Facade. At home, remove the public server in the web pages.',
      );
    }
    if (!isCertain) {
      throw new StartError(
        'not-certain',
        `This removes everything on this server, also changes that Home has not received yet.
To do it, stop Altay and use: altay unpair --yes`,
      );
    }
    const kept = forgetHome(data);
    const done = kept === null
      ? 'Everything is removed.'
      : `This data could not be read, so it was not removed: perhaps it is not from a Facade. It is kept as ${kept}.
Remove it yourself when you are sure that nobody needs it.`;
    return Promise.resolve(`${done}\nStart Altay for a new pairing code.`);
  });
}

/** For someone who forgot theirs, above all the admin, whom nobody else can help. */
export function runPassword(
  username: string,
  input: Input = Deno.stdin,
  say = (text: string) =>
    void Deno.stderr.writeSync(new TextEncoder().encode(text)),
): Promise<number> {
  return run(async ({ role, data }) => {
    if (role !== 'home') {
      throw new StartError(
        'not-home',
        'This is for Home. A Facade has no web pages.',
      );
    }
    await giveNewPassword(data, username, () => readNewPassword(input, say));
    return 'The new web password works now. All browsers of this person are signed out.';
  });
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
