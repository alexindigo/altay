// Altay in processes of its own, as an operator runs it. They can reach nothing but this machine, whatever the
// code does.
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { fromFileUrl } from '@std/path';
import {
  FACADE_AT,
  FACADE_LINK_AT,
  HOME_AT,
  NEW_FACADE_AT,
} from './network.ts';
import metadata from '../../deno.json' with { type: 'json' };

/** Those of the program, except that it reaches only this machine. */
const PERMISSIONS = Object.entries({
  ...metadata.permissions.program,
  net: [HOME_AT, FACADE_AT, FACADE_LINK_AT, NEW_FACADE_AT],
}).map(([name, value]) =>
  Array.isArray(value) ? `--allow-${name}=${value}` : `--allow-${name}`
);
const MAIN = fromFileUrl(new URL('../../main.ts', import.meta.url));
const SERVE = fromFileUrl(new URL('./serve-process.ts', import.meta.url));

/** The one that `deploy/build-binary.sh` has built, instead of the sources. Its permissions are its own. */
let executable: string | null = null;
export function useExecutable(path: string): void {
  executable = path;
}

type Environment = Record<string, string>;
type Ports = { https: number; http: number; link: number };

function command(
  script: string,
  args: string[],
  environment: Environment,
  stderr: 'inherit' | 'piped',
  stdin: 'null' | 'piped' = 'null',
): Deno.Command {
  // Of the settings of whoever runs the test, nothing may reach Altay.
  const own = ['HOME', 'PATH', 'TMPDIR', 'DENO_DIR'].flatMap((name) => {
    const value = Deno.env.get(name);
    return value === undefined ? [] : [[name, value]];
  });
  const isBuilt = executable !== null && script === MAIN;
  return new Deno.Command(isBuilt ? executable! : Deno.execPath(), {
    args: isBuilt ? args : ['run', '--quiet', ...PERMISSIONS, script, ...args],
    clearEnv: true,
    env: { ...Object.fromEntries(own), ...environment },
    stdin,
    stdout: 'piped',
    stderr,
  });
}

/** One command of `altay` that ends by itself. Returns what it says. */
export async function altay(
  args: string[],
  environment: Environment,
): Promise<string> {
  const { code, stdout, stderr } = await command(
    MAIN,
    args,
    environment,
    'piped',
  ).output();
  const text = new TextDecoder().decode(stdout);
  assertEquals(code, 0, text + new TextDecoder().decode(stderr));
  return text;
}

/**
 * What others can read of a process. It has started before the kernel has put its arguments and its environment there,
 * and until then both are empty: that would also look as if no secret were in them.
 */
export async function onceFilled(
  read: () => Promise<string[]>,
  end: Promise<unknown>,
): Promise<string[]> {
  let hasEnded = false;
  void end.then(() => hasEnded = true);
  while (true) {
    const texts = await read();
    if (texts.every((text) => text !== '')) return texts;
    if (hasEnded) throw new Error('it ended before anybody could look');
    await new Promise((resolve) => setTimeout(resolve));
  }
}

/**
 * `altay password`, with the password from another program. While it runs, nothing that other users of the machine can
 * read may have it.
 */
export async function altayPassword(
  username: string,
  password: string,
  environment: Environment,
): Promise<string> {
  const args = ['password', username];
  const child = command(MAIN, args, environment, 'piped', 'piped').spawn();
  const known = await onceFilled(() =>
    Promise.all(
      ['cmdline', 'environ'].map((name) =>
        Deno.readTextFile(`/proc/${child.pid}/${name}`)
      ),
    ), child.status);
  assertStringIncludes(known[0], username);
  const writer = child.stdin.getWriter();
  await writer.write(new TextEncoder().encode(`${password}\n`));
  await writer.close();
  const { code, stdout, stderr } = await child.output();
  const text = [stdout, stderr].map((one) => new TextDecoder().decode(one))
    .join('');
  assertEquals(code, 0, text);
  assert(![...known, text].join('').includes(password));
  return text;
}

/** One node, from its start until it is asked to stop. */
export class Program implements AsyncDisposable {
  readonly log: string[] = [];
  ports: Ports = { https: 0, http: 0, link: 0 };
  readonly #child: Deno.ChildProcess;
  readonly #reading: Promise<void>;
  readonly #started = Promise.withResolvers<void>();
  #hasEnded = false;

  private constructor(child: Deno.ChildProcess) {
    this.#child = child;
    this.#reading = this.#read();
  }

  /** `root` is the file with the certificate of the authority whose directory is at `directory`. */
  static serve(
    environment: Environment,
    directory: string,
    root: string,
  ): Promise<Program> {
    const args = [directory, root];
    return this.#start(command(SERVE, args, environment, 'inherit'));
  }

  /** As an operator starts it. It would ask the real authority as soon as it is paired, so nobody may pair it. */
  static run(environment: Environment): Promise<Program> {
    return this.#start(command(MAIN, [], environment, 'inherit'));
  }

  static async #start(made: Deno.Command): Promise<Program> {
    const program = new Program(made.spawn());
    await program.#started.promise;
    return program;
  }

  async #read(): Promise<void> {
    let rest = '';
    const text = this.#child.stdout.pipeThrough(new TextDecoderStream());
    for await (const part of text) {
      const lines = (rest + part).split('\n');
      rest = lines.pop()!;
      for (const line of lines) this.#note(line);
    }
    this.#hasEnded = true;
    this.#started.reject(
      new Error(`it ended by itself:\n${this.log.join('\n')}`),
    );
  }

  #note(line: string): void {
    this.log.push(line);
    if (line.split(' ')[2] !== 'started') return;
    for (const [, name, port] of line.matchAll(/ (https?|link)=(\d+)/g)) {
      this.ports[name as keyof Ports] = Number(port);
    }
    this.#started.resolve();
  }

  /** As the system does it. Everything is on disk and closed when it ends. */
  async stop(): Promise<void> {
    this.#child.kill('SIGTERM');
    const { code } = await this.#child.status;
    await this.#reading;
    assertEquals(code, 0, this.log.join('\n'));
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (!this.#hasEnded) this.#child.kill('SIGKILL');
    await this.#child.status;
    await this.#reading;
  }
}
