// Reading a message of limited size.
import type { IncomingMessage } from 'node:http';
import { join } from './der.ts';

export class BodyProblem extends Error {
  override name = 'BodyProblem';
  constructor(readonly reason: 'too-large' | 'broken' | 'not-json') {
    super(`message body: ${reason}`);
  }
}

/** Stops reading at the limit. A body that ends early is an error, never a short body. `heard`: a piece has come. */
export async function readBody(
  message: IncomingMessage,
  most: number,
  heard: () => void = () => {},
): Promise<Uint8Array> {
  if (Number(message.headers['content-length'] ?? 0) > most) {
    throw new BodyProblem('too-large');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    // Without `destroyOnReturn` the connection stays usable for the answer.
    for await (const chunk of message.iterator({ destroyOnReturn: false })) {
      heard();
      size += chunk.length;
      if (size > most) break;
      chunks.push(chunk);
    }
  } catch {
    throw new BodyProblem('broken');
  }
  if (size > most) throw new BodyProblem('too-large');
  if (!message.complete) throw new BodyProblem('broken');
  return join(chunks);
}

export async function readJson(
  message: IncomingMessage,
  most: number,
  heard?: () => void,
): Promise<unknown> {
  const bytes = await readBody(message, most, heard);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new BodyProblem('not-json');
  }
}

/** A body that takes longer is cut together with its connection. */
export async function readWithin(
  ms: number,
  request: IncomingMessage,
  most: number,
): Promise<unknown> {
  const timer = setTimeout(() => request.socket.destroy(), ms);
  try {
    return await readJson(request, most);
  } finally {
    clearTimeout(timer);
  }
}
