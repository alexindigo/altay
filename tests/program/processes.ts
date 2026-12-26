// Altay in processes of its own, as an operator runs it. They can reach nothing but this machine, whatever the
// code does.
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { fromFileUrl } from '@std/path';

const PERMISSIONS = [
  '--allow-read',
  '--allow-write',
  '--allow-env',
  '--allow-net=127.0.0.1',
];
const MAIN = fromFileUrl(new URL('../../main.ts', import.meta.url));
const FACADE = fromFileUrl(new URL('./facade-process.ts', import.meta.url));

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
  return new Deno.Command(Deno.execPath(), {
    args: ['run', '--quiet', ...PERMISSIONS, script, ...args],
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
  const known = await Promise.all(
    ['cmdline', 'environ'].map((name) =>
      Deno.readTextFile(`/proc/${child.pid}/${name}`)
    ),
  );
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

  static home(environment: Environment): Promise<Program> {
    return this.#start(command(MAIN, [], environment, 'inherit'));
  }

  /** `root` is the file with the certificate of the authority whose directory is at `directory`. */
  static facade(
    environment: Environment,
    directory: string,
    root: string,
  ): Promise<Program> {
    const args = [directory, root];
    return this.#start(command(FACADE, args, environment, 'inherit'));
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
