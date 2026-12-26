// `Content-Type` of requests.
export type MediaType = { type: string; charset: string | null };

export function parseMediaType(text: string): MediaType {
  const [type, ...parameters] = text.split(';');
  let charset: string | null = null;
  for (const parameter of parameters) {
    const match = /^\s*charset\s*=\s*"?([^"\s]+)"?\s*$/i.exec(parameter);
    if (match !== null) charset = match[1].toLowerCase();
  }
  return { type: type.trim().toLowerCase(), charset };
}
