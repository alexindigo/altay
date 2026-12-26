// Names and positions shared by both roles. See the Home-Facade API, sections 3 and 4.

/** 16 random bytes as 26 lowercase base32 characters (RFC 4648, no padding). */
export type Id = string;

/** `<run>.<seq>`: one entry in the log of the node that created it. */
export type Position = string;

/** A point in a log. `null` means nothing yet. */
export type Cut = Position | null;

/** The range of `seq` that one process of a node has written. */
export type Run = { run: Id; first: number; last: number };

/** The first 9 bytes of the SHA-256 of a position, as 12 base64url characters. */
export type Mark = string;
