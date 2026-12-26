// Signed requests to a certificate authority (RFC 8555, section 6).
import { Buffer } from 'node:buffer';
import { createHash, createPublicKey } from 'node:crypto';
import { concat } from '../der.ts';
import { readPrivateKey } from '../certificate.ts';

const PROBLEM = 'urn:ietf:params:acme:error:';
const MAX_BYTES = 256 * 1024;
const REQUEST_MS = 30_000;
const NONCE_TRIES = 3;

/** `code` is from a fixed form and never holds text of the authority, addresses or tokens. */
export class AcmeProblem extends Error {
  override name = 'AcmeProblem';
  constructor(
    readonly code: string,
    readonly status = 0,
    /** The header `Retry-After`, unread. */
    readonly retry?: string,
  ) {
    super(`certificate request failed: ${code}`);
  }
}

export type Json = Record<string, unknown>;

export function record(value: unknown): Json {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AcmeProblem('invalidResponse');
  }
  return value as Json;
}

export function problemCode(type: unknown): string {
  if (typeof type !== 'string' || !type.startsWith(PROBLEM)) return 'server';
  const code = type.slice(PROBLEM.length);
  return /^[A-Za-z]{1,32}$/.test(code) ? code : 'server';
}

export const base64url = (value: string | Uint8Array) =>
  Buffer.from(value).toString('base64url');

/** The token goes into a path that this server answers, so its form is checked. */
export const isToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{22,256}$/.test(value);

export type Signer = {
  jwk: { crv: string; kty: string; x: string; y: string };
  /** RFC 7638. */
  thumbprint: string;
  sign(text: string): Promise<string>;
};

/** Signs with a P-256 key given as PKCS#8 PEM. */
export async function createSigner(pem: string): Promise<Signer> {
  const key = readPrivateKey(pem);
  if (!key) throw new AcmeProblem('accountKey');
  const { crv, kty, x, y } = createPublicKey(key).export({ format: 'jwk' });
  const jwk = { crv: crv!, kty: kty!, x: x!, y: y! }; // The order that RFC 7638 wants.
  const signing = await crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(key.export({ type: 'pkcs8', format: 'der' })),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return {
    jwk,
    thumbprint: createHash('sha256').update(JSON.stringify(jwk))
      .digest('base64url'),
    async sign(text) {
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        signing,
        new TextEncoder().encode(text),
      );
      return base64url(new Uint8Array(signature));
    },
  };
}

export type Reply = { headers: Headers; text: string };

export function json(reply: Reply): Json {
  try {
    return record(JSON.parse(reply.text));
  } catch {
    throw new AcmeProblem('invalidResponse', 0, retryHeader(reply.headers));
  }
}

export const retryHeader = (headers: Headers) =>
  headers.get('retry-after') ?? undefined;

export type Directory = {
  newNonce: string;
  newAccount: string;
  newOrder: string;
  revokeCert: string;
};

async function readText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new AcmeProblem('invalidResponse');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(concat(...chunks));
}

export class AcmeWire {
  readonly #origin: string;
  readonly #client?: Deno.HttpClient;
  #nonce: string | null = null;
  #directory: Directory | null = null;

  /** `roots` are PEM certificates to trust instead of the public ones, for tests. */
  constructor(private readonly endpoint: string, roots?: string[]) {
    this.#origin = new URL(endpoint).origin;
    if (roots) this.#client = Deno.createHttpClient({ caCerts: roots });
  }

  close(): void {
    this.#client?.close();
  }

  /** An address from the authority. It must be on the authority's own server. */
  resource(value: unknown): string {
    const url = typeof value === 'string' && value.length <= 4096
      ? URL.parse(value)
      : null;
    if (
      !url || url.protocol !== 'https:' || url.origin !== this.#origin ||
      url.username || url.password || url.hash
    ) throw new AcmeProblem('invalidResponse');
    return url.href;
  }

  /** The error of `fetch` names the address, so it is not passed on. */
  async #send(
    url: string,
    init: RequestInit,
    signal: AbortSignal,
  ): Promise<{ response: Response; text: string }> {
    try {
      const response = await fetch(this.resource(url), {
        ...init,
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
        client: this.#client,
        redirect: 'error',
      });
      return { response, text: await readText(response) };
    } catch (error) {
      if (error instanceof AcmeProblem) throw error;
      throw new AcmeProblem('transport');
    }
  }

  async #request(
    url: string,
    init: RequestInit,
    signal: AbortSignal,
  ): Promise<Reply> {
    const { response, text } = await this.#send(url, init, signal);
    const { headers, ok, status } = response;
    const nonce = headers.get('replay-nonce');
    if (nonce && /^[A-Za-z0-9_-]{1,512}$/.test(nonce)) this.#nonce = nonce;
    if (ok) return { headers, text };
    let code = 'server';
    try {
      code = problemCode(record(JSON.parse(text)).type);
    } catch {
      /* A proxy may answer with something else. The status still counts. */
    }
    throw new AcmeProblem(code, status, retryHeader(headers));
  }

  async directory(signal: AbortSignal): Promise<Directory> {
    if (this.#directory) return this.#directory;
    const row = json(await this.#request(this.endpoint, {}, signal));
    return this.#directory = {
      newNonce: this.resource(row.newNonce),
      newAccount: this.resource(row.newAccount),
      newOrder: this.resource(row.newOrder),
      revokeCert: this.resource(row.revokeCert),
    };
  }

  async #takeNonce(signal: AbortSignal): Promise<string> {
    if (!this.#nonce) {
      const { newNonce } = await this.directory(signal);
      await this.#request(
        newNonce,
        { method: 'HEAD', cache: 'no-store' },
        signal,
      );
    }
    const nonce = this.#nonce;
    this.#nonce = null; // Each one works once.
    if (!nonce) throw new AcmeProblem('invalidResponse');
    return nonce;
  }

  /** `account` is its address, or `null` to send the key itself. Without `payload` it only reads. */
  async post(
    url: string,
    signer: Signer,
    account: string | null,
    payload: object | undefined,
    signal: AbortSignal,
  ): Promise<Reply> {
    const data = payload === undefined
      ? ''
      : base64url(JSON.stringify(payload));
    for (let tries = 1;; tries++) {
      const head = base64url(JSON.stringify({
        alg: 'ES256',
        ...(account === null ? { jwk: signer.jwk } : { kid: account }),
        nonce: await this.#takeNonce(signal),
        url,
      }));
      const body = JSON.stringify({
        protected: head,
        payload: data,
        signature: await signer.sign(`${head}.${data}`),
      });
      try {
        return await this.#request(url, {
          method: 'POST',
          headers: { 'content-type': 'application/jose+json' },
          body,
        }, signal);
      } catch (error) {
        const old = error instanceof AcmeProblem && error.code === 'badNonce';
        if (!old || tries === NONCE_TRIES) throw error;
      }
    }
  }
}
