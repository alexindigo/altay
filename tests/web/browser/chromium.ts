// A small driver for Chromium over its debugging protocol. No package is needed for it.
import { assert } from '@std/assert';
import { findBrowser } from './which.ts';

const CALL = 60_000;

/** A name for this machine, as a family has one: a phone could open it, but not `127.0.0.1`. */
export const HOME = 'altay.home';

/** Anything but this machine. */
export function isOutside(address: string): boolean {
  const { protocol, hostname } = new URL(address);
  if (protocol === 'data:' || protocol === 'about:') return false;
  return protocol !== 'http:' ||
    (hostname !== '127.0.0.1' && hostname !== HOME);
}

/** What the browsers say that the pages treat in a way of their own. */
const AGENTS = {
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1',
  android:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36',
};
export type Agent = keyof typeof AGENTS;

export type View = {
  phone?: boolean;
  dark?: boolean;
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
};

type Reply = { id?: number; sessionId?: string; method?: string } & {
  result?: unknown;
  error?: { message: string };
  params?: Record<string, unknown>;
};
type Send = (
  method: string,
  params?: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

const WAIT = 15_000;
// The first start on a busy machine has everything to load from its disk.
const START_WAIT = 60_000;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * The runners of GitHub forbid the sandbox of Chromium. The tests only open pages of our own. `port`: where `HOME`
 * leads, whatever port its address has.
 */
export function argumentsFor(
  folder: string,
  isOnGitHub: boolean,
  port?: number,
): string[] {
  const machine = port === undefined ? '127.0.0.1' : `127.0.0.1:${port}`;
  return [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${folder}`,
    '--no-first-run',
    '--disable-background-networking',
    '--disable-gpu',
    '--force-color-profile=srgb',
    '--hide-scrollbars',
    `--host-resolver-rules=MAP ${HOME} ${machine}`,
    ...(isOnGitHub ? ['--no-sandbox'] : []),
    'about:blank',
  ];
}

/** The last of what it prints, which nobody wants to see unless it fails. */
class Words {
  text = '';
  readonly #reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>;
  readonly #end: Promise<void>;

  constructor(stream: ReadableStream<Uint8Array<ArrayBuffer>>) {
    this.#reader = stream.getReader();
    this.#end = this.#read();
  }

  async #read(): Promise<void> {
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await this.#reader.read();
      if (done) return;
      const part = decoder.decode(value, { stream: true });
      this.text = (this.text + part).slice(-4000);
    }
  }

  /** After the browser has ended. Something that it has left behind may hold the stream for ever. */
  async stop(): Promise<void> {
    const timer = setTimeout(() => void this.#reader.cancel(), 1000);
    await this.#end;
    clearTimeout(timer);
  }
}

/** One that has ended by itself is no error. */
async function kill(process: Deno.ChildProcess): Promise<void> {
  try {
    process.kill('SIGKILL');
  } catch {
    // It was faster.
  }
  await process.status;
}

async function readPort(
  folder: string,
  process: Deno.ChildProcess,
): Promise<string> {
  let ended: number | null = null;
  void process.status.then(({ code }) => ended = code);
  const end = Date.now() + START_WAIT;
  while (Date.now() < end) {
    const text = await Deno.readTextFile(`${folder}/DevToolsActivePort`)
      .catch(() => '');
    const [port, path] = text.split('\n');
    if (port && path) return `ws://127.0.0.1:${port}${path}`;
    if (ended !== null) throw new Error(`Chromium ended with code ${ended}`);
    await pause(50);
  }
  throw new Error('Chromium did not start');
}

type Started = { process: Deno.ChildProcess; socket: WebSocket; words: Words };

async function launch(
  folder: string,
  browser: string,
  port?: number,
): Promise<Started> {
  const isOnGitHub = Deno.env.get('GITHUB_ACTIONS') === 'true';
  const process = new Deno.Command(browser, {
    args: argumentsFor(folder, isOnGitHub, port),
    stdout: 'null',
    stderr: 'piped',
  }).spawn();
  const words = new Words(process.stderr);
  try {
    const socket = new WebSocket(await readPort(folder, process));
    await new Promise((open, fail) => {
      socket.onopen = open;
      socket.onerror = () => fail(new Error('Chromium does not answer'));
    });
    return { process, socket, words };
  } catch (error) {
    await kill(process);
    await words.stop();
    throw new Error(`${(error as Error).message}. It said:\n${words.text}`);
  }
}

export async function startChromium(
  browserFile = findBrowser(),
  port?: number,
) {
  const folder = await Deno.makeTempDir({ prefix: 'altay-chromium-' });
  const removeFolder = () => Deno.remove(folder, { recursive: true });
  const { process, socket, words } = await launch(folder, browserFile, port)
    .catch(async (error) => {
      await removeFolder();
      throw error;
    });

  let count = 0;
  const waiting = new Map<
    number,
    PromiseWithResolvers<Record<string, unknown>>
  >();
  const listeners = new Map<string, (reply: Reply) => void>();
  let gone = false;
  /** Nobody answers any more: every call that waits has failed. */
  function lose(): void {
    gone = true;
    for (const call of waiting.values()) {
      call.reject(new Error('Chromium is gone'));
    }
    waiting.clear();
  }
  socket.onclose = lose;
  socket.onerror = lose;
  socket.onmessage = ({ data }) => {
    const reply = JSON.parse(data) as Reply;
    if (reply.id === undefined) {
      listeners.get(reply.sessionId ?? '')?.(reply);
      return;
    }
    const call = waiting.get(reply.id);
    waiting.delete(reply.id);
    if (reply.error) call?.reject(new Error(reply.error.message));
    else call?.resolve(reply.result as Record<string, unknown>);
  };
  const sender = (sessionId?: string): Send => (method, params = {}) => {
    if (gone) return Promise.reject(new Error('Chromium is gone'));
    const id = ++count;
    const call = Promise.withResolvers<Record<string, unknown>>();
    const timer = setTimeout(() => {
      waiting.delete(id);
      call.reject(new Error(`Chromium did not answer ${method}`));
    }, CALL);
    waiting.set(id, call);
    socket.send(JSON.stringify({ id, method, params, sessionId }));
    return call.promise.finally(() => clearTimeout(timer));
  };
  const browser = sender();

  /** A window with its own cookies and storage. */
  async function open(options: View & {
    agent?: Agent;
    beforeLoad?: string;
  } = {}): Promise<Page> {
    const { browserContextId } = await browser('Target.createBrowserContext');
    const { targetId } = await browser('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    });
    const { sessionId } = await browser('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const send = sender(sessionId as string);
    const errors: string[] = [];
    const outside: string[] = [];
    const questions: string[] = [];
    listeners.set(sessionId as string, ({ method, params }) => {
      if (method === 'Page.javascriptDialogOpening') {
        // The browser's own question before a page with unsaved work is closed.
        questions.push(String(params?.type));
        send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
      if (method === 'Runtime.exceptionThrown') {
        const details = params?.exceptionDetails as {
          text: string;
          exception?: { description?: string };
        };
        errors.push(details.exception?.description ?? details.text);
      }
      if (method === 'Runtime.consoleAPICalled') {
        const { type, args } = params as {
          type: string;
          args: { value?: unknown; description?: string }[];
        };
        if (type === 'error' || type === 'warning') {
          errors.push(
            args.map(({ value, description }) => value ?? description)
              .join(' '),
          );
        }
      }
      if (method === 'Log.entryAdded') {
        const { level, text, source } = (params as {
          entry: { level: string; text: string; source: string };
        }).entry;
        // A refused call is logged by the browser. The pages have to handle it, and the tests look at that.
        if (level === 'error' && source !== 'network') errors.push(text);
      }
      if (method === 'Network.requestWillBeSent') {
        const { url } = (params as { request: { url: string } }).request;
        if (isOutside(url)) outside.push(url);
      }
    });
    await Promise.all([
      send('Page.enable'),
      send('Runtime.enable'),
      send('Log.enable'),
      send('Network.enable'),
      send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' }),
      send('Emulation.setLocaleOverride', { locale: 'en-US' }),
      ...options.agent
        ? [send('Emulation.setUserAgentOverride', {
          userAgent: AGENTS[options.agent],
        })]
        : [],
    ]);
    if (options.beforeLoad) {
      await send('Page.addScriptToEvaluateOnNewDocument', {
        source: options.beforeLoad,
      });
    }
    const page = new Page(send, errors, outside, questions, async () => {
      listeners.delete(sessionId as string);
      await browser('Target.disposeBrowserContext', { browserContextId });
    });
    await page.show(options);
    return page;
  }

  return {
    open,
    async close(): Promise<void> {
      await browser('Browser.close').catch(() => {});
      lose();
      socket.close();
      const timer = setTimeout(() => void kill(process), WAIT);
      await process.status;
      clearTimeout(timer);
      await words.stop();
      await removeFolder();
    },
  };
}

export type Chromium = Awaited<ReturnType<typeof startChromium>>;

/** Finds what a person would find: a control by its name, as a screen reader says it. */
const find = `(function find(name) {
  const own = (el) => el.getAttribute('aria-label') ??
    (el.labels?.length ? el.labels[0].textContent : el.textContent);
  const seen = (el) => el.checkVisibility({ visibilityProperty: true });
  const scope = document.querySelector('dialog[open]') ?? document;
  return [...scope.querySelectorAll('a,button,summary,input,select,textarea')]
    .find((el) => seen(el) && own(el).trim().replace(/\\s+/g, ' ') === name);
})`;

const keys: Record<string, [code: string, number: number, text?: string]> = {
  Tab: ['Tab', 9],
  Enter: ['Enter', 13, '\r'],
  Escape: ['Escape', 27],
  ' ': ['Space', 32, ' '],
  ArrowDown: ['ArrowDown', 40],
};

export class Page {
  readonly #send: Send;
  /** Everything that went wrong, in the page or against the Content-Security-Policy. */
  readonly errors: string[];
  /** Requests to anywhere else. */
  readonly outside: string[];
  /** What the browser itself has asked, such as `beforeunload`. All are answered with yes. */
  readonly questions: string[];
  readonly close: () => Promise<void>;

  constructor(
    send: Send,
    errors: string[],
    outside: string[],
    questions: string[],
    close: () => Promise<void>,
  ) {
    this.#send = send;
    this.errors = errors;
    this.outside = outside;
    this.questions = questions;
    this.close = close;
  }

  /** The size of the window, and what the system says about colors. The page has to follow both. */
  async show(
    { phone = false, dark = false, width, height, deviceScaleFactor }: View,
  ): Promise<void> {
    await this.#send('Emulation.setDeviceMetricsOverride', {
      width: width ?? (phone ? 390 : 1280),
      height: height ?? (phone ? 844 : 900),
      deviceScaleFactor: deviceScaleFactor ?? 1,
      mobile: phone,
    });
    await this.#send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' },
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ],
    });
    await this.evaluate(
      'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(0))))',
    );
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.#send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    }) as {
      result: { value: T };
      exceptionDetails?: { text: string; exception?: { description: string } };
    };
    if (exceptionDetails) {
      throw new Error(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      );
    }
    return result.value;
  }

  async waitFor(expression: string, what = expression): Promise<void> {
    const end = Date.now() + WAIT;
    while (Date.now() < end) {
      const value = await this.evaluate(
        `(async () => !!(await (${expression})))()`,
      ).catch((error) => {
        if (error.message.startsWith('Chromium')) throw error;
        return false;
      });
      if (value) return;
      await pause(20);
    }
    const now = await this.evaluate<string>('document.body.innerText')
      .catch(() => '');
    throw new Error(
      `Waited in vain for: ${what}\nErrors: ${this.errors.join('\n')}\nPage: ${
        now.slice(0, 1500)
      }`,
    );
  }

  async goto(url: string): Promise<void> {
    await this.#send('Page.navigate', { url });
    await this.settled();
  }

  /** The page has its heading and has read everything. */
  settled(): Promise<void> {
    return this.waitFor(
      `document.readyState === 'complete' && document.querySelector('h1') && !document.querySelector('[aria-busy]')`,
      'the page to be ready',
    );
  }

  title(text: string): Promise<void> {
    return this.waitFor(
      `document.querySelector('h1')?.textContent.trim() === ${
        JSON.stringify(text)
      } && !document.querySelector('[aria-busy]')`,
      `the page "${text}"`,
    );
  }

  sees(text: string): Promise<void> {
    return this.waitFor(
      `document.body.innerText.replace(/\\s+/g, ' ').includes(${
        JSON.stringify(text)
      })`,
      `the words "${text}"`,
    );
  }

  /** On the page itself, without what is only said to a screen reader. */
  async has(text: string): Promise<boolean> {
    return await this.evaluate(
      `document.querySelector('main').innerText.replace(/\\s+/g, ' ').includes(${
        JSON.stringify(text)
      })`,
    );
  }

  /** With the mouse, where the control really is. */
  async click(name: string): Promise<void> {
    const at = JSON.stringify(name);
    await this.waitFor(`${find}(${at})`, `the control "${name}"`);
    const spot = await this.evaluate<{ x: number; y: number; hit: boolean }>(`
      (() => {
        const el = ${find}(${at});
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        const box = el.getClientRects()[0];
        const x = box.x + Math.min(box.width / 2, 40), y = box.y + box.height / 2;
        const top = document.elementFromPoint(x, y);
        return { x, y, hit: el === top || el.contains(top) || !!el.labels?.[0]?.contains(top) };
      })()`);
    assert(spot.hit, `Something covers "${name}"`);
    await this.clickAt(spot);
  }

  async clickAt({ x, y }: { x: number; y: number }): Promise<void> {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.#send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        clickCount: 1,
      });
    }
  }

  async focus(name: string): Promise<void> {
    const at = JSON.stringify(name);
    await this.waitFor(`${find}(${at})`, `the control "${name}"`);
    await this.evaluate(`${find}(${at}).focus()`);
  }

  async type(text: string): Promise<void> {
    await this.#send('Input.insertText', { text });
  }

  async fill(name: string, text: string): Promise<void> {
    await this.focus(name);
    await this.evaluate('document.activeElement.select?.()');
    if (text) await this.type(text);
    else await this.press('Backspace');
  }

  async choose(name: string, option: string): Promise<void> {
    const at = JSON.stringify(name);
    await this.waitFor(`${find}(${at})`, `the control "${name}"`);
    const worked = await this.evaluate(`(() => {
      const select = ${find}(${at});
      const option = [...select.options].find((o) => o.text === ${
      JSON.stringify(option)
    });
      if (!option) return false;
      select.value = option.value;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    assert(worked, `"${name}" has no choice "${option}"`);
  }

  async press(key: string, shift = false): Promise<void> {
    const [code, number, text] = keys[key] ?? [key, 8];
    const event = {
      key,
      code,
      windowsVirtualKeyCode: number,
      modifiers: shift ? 8 : 0,
    };
    await this.#send('Input.dispatchKeyEvent', {
      ...event,
      type: 'keyDown',
      ...text && { text },
    });
    await this.#send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  }

  /** What has the focus, by its name. */
  async focused(): Promise<string> {
    return await this.evaluate(`(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return '';
      return (el.getAttribute('aria-label') ??
        (el.labels?.length ? el.labels[0].textContent : el.textContent))
        .trim().replace(/\\s+/g, ' ');
    })()`);
  }

  /** The next call to Home does not leave the page before `release`. */
  async hold(): Promise<void> {
    await this.evaluate(`(() => {
      const real = fetch;
      window.fetch = (...asked) => new Promise((done) => {
        window.fetch = real;
        window.letGo = () => done(real(...asked));
      });
    })()`);
  }

  async release(): Promise<void> {
    await this.evaluate('window.letGo()');
  }

  /** The next call is answered with this and never reaches Home. */
  async answerNext(status: number, body: unknown): Promise<void> {
    await this.evaluate(`(() => {
      const real = fetch;
      window.fetch = async () => {
        window.fetch = real;
        return Response.json(${JSON.stringify(body)}, { status: ${status} });
      };
    })()`);
  }

  async failPeople(): Promise<void> {
    await this.evaluate(`(() => {
      const real = fetch;
      window.fetch = async (url, init) => url.endsWith('/people')
        ? Response.json({ error: 'internal', message: 'No people now.' }, { status: 500 })
        : real(url, init);
    })()`);
  }

  async back(): Promise<void> {
    await this.evaluate('history.back()');
  }

  async reload(): Promise<void> {
    await this.evaluate('window.beforeReload = true');
    await this.#send('Page.reload');
    await this.waitFor('!window.beforeReload', 'the page to load again');
    await this.settled();
  }

  async picture(file: string): Promise<void> {
    const height = await this.evaluate<number>(
      'Math.max(document.documentElement.scrollHeight, innerHeight)',
    );
    const width = await this.evaluate<number>('innerWidth');
    const { data } = await this.#send('Page.captureScreenshot', {
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    });
    const bytes = Uint8Array.from(
      atob(data as string),
      (character) => character.charCodeAt(0),
    );
    await Deno.writeFile(file, bytes);
  }
}
