// `Content-Type` of requests.
export type MediaType = { type: string; charset: string | null };

/** A semicolon inside a quoted string does not separate (RFC 9110, section 5.6.4). */
function splitParameters(text: string): string[] {
  const parts = [''];
  for (const [piece] of text.matchAll(/"(?:\\.|[^"\\])*"|[^]/g)) {
    if (piece === ';') parts.push('');
    else parts[parts.length - 1] += piece;
  }
  return parts;
}

export function parseMediaType(text: string): MediaType {
  const [type, ...parameters] = splitParameters(text);
  let charset: string | null = null;
  for (const parameter of parameters) {
    const match = /^\s*charset\s*=\s*"?([^"\s]+)"?\s*$/i.exec(parameter);
    if (match !== null) charset = match[1].toLowerCase();
  }
  return { type: type.trim().toLowerCase(), charset };
}
