import { assertEquals, assertThrows } from '@std/assert';
import { ALTAY, CALDAV, DAV } from '#altay/dav/names.ts';
import {
  child,
  decodeXml,
  el,
  escapeXml,
  parseXml,
  serialize,
  textOf,
  withAttrs,
  XmlError,
} from '#altay/dav/xml.ts';

Deno.test('namespaces: default, prefixed and changed inside', () => {
  const root = parseXml(
    '<propfind xmlns="DAV:"><prop xmlns:c="urn:ietf:params:xml:ns:caldav">' +
      '<getetag/><c:calendar-data/><x xmlns="urn:x"><y/></x><z xmlns=""/>' +
      '</prop></propfind>',
  );
  const prop = child(root, DAV, 'prop')!;
  assertEquals(
    prop.children.map((entry) =>
      typeof entry === 'string' ? entry : [entry.ns, entry.name]
    ),
    [[DAV, 'getetag'], [CALDAV, 'calendar-data'], ['urn:x', 'x'], ['', 'z']],
  );
});

Deno.test('attributes, CDATA and character references are read', () => {
  const root = parseXml(
    '<a xmlns="DAV:" name="V&#69;VENT"><![CDATA[<b>]]>&amp;&#x20AC;</a>',
  );
  assertEquals(root.attrs, { name: 'VEVENT' });
  assertEquals(textOf(root), '<b>&\u20ac');
});

Deno.test('a document type is refused, and an external entity is named', () => {
  const inner = '<!DOCTYPE a [<!ENTITY b "bbbb"><!ENTITY c "&b;&b;">]>';
  const outer = '<!DOCTYPE a [<!ENTITY b SYSTEM "file:///etc/passwd">]>';
  assertEquals(
    assertThrows(() => parseXml(`${inner}<a>&c;</a>`), XmlError).externalEntity,
    false,
  );
  assertEquals(
    assertThrows(() => parseXml(`${outer}<a>&b;</a>`), XmlError).externalEntity,
    true,
  );
});

Deno.test('broken XML is refused', () => {
  const deep = '<a>'.repeat(100) + '</a>'.repeat(100);
  for (
    const text of ['', 'text', '<a>', '<a></b>', '<x:a/>', '<a>&b;</a>', deep]
  ) assertThrows(() => parseXml(text), XmlError);
});

Deno.test('UTF-8 and UTF-16 bodies are decoded', () => {
  const text = '<a>\u00fc</a>';
  const wide = new Uint8Array(2 + text.length * 2);
  const view = new DataView(wide.buffer);
  for (const little of [true, false]) {
    view.setUint16(0, 0xfeff, little);
    for (let at = 0; at < text.length; at++) {
      view.setUint16(2 + at * 2, text.charCodeAt(at), little);
    }
    assertEquals(decodeXml(wide), text);
  }
  assertEquals(decodeXml(new TextEncoder().encode(text)), text);
  assertThrows(() => decodeXml(new Uint8Array([0x3c, 0xff])), XmlError);
});

Deno.test('text that XML cannot carry is left out', () => {
  assertEquals(
    escapeXml('a\u0000\u000bb\ufffe\ud800c \ud83d\ude00\r\n<&>\t'),
    'abc \ud83d\ude00\n&lt;&amp;&gt;\t',
  );
});

Deno.test('what is written can be read again', () => {
  const tree = el(
    DAV,
    'multistatus',
    withAttrs(el(CALDAV, 'comp'), { name: 'a"<\n>' }),
    el('urn:other', 'x', 'text & more', el('urn:third', 'y')),
    el(ALTAY, 'needs-home'),
    el('', 'plain'),
  );
  assertEquals(parseXml(serialize(tree)), tree);
});

Deno.test('a tab in an attribute stays a tab', () => {
  const tree = withAttrs(el(DAV, 'comp'), { name: 'a\tb c' });
  assertEquals(serialize(tree).includes('name="a&#9;b c"'), true);
  assertEquals(parseXml(serialize(tree)), tree);
});

Deno.test('namespaces named like members of an object', () => {
  for (const ns of ['constructor', 'toString', '__proto__']) {
    const tree = el(ns, 'p', 'text');
    assertEquals(parseXml(serialize(tree)), tree);
  }
});

Deno.test('the charset of the header counts when there is no byte order mark', () => {
  const text = '<a>\u00fc</a>';
  const wide = (little: boolean, mark: boolean) => {
    const units = [...(mark ? '\ufeff' : ''), ...text];
    const view = new DataView(new ArrayBuffer(units.length * 2));
    units.forEach((unit, at) =>
      view.setUint16(at * 2, unit.charCodeAt(0), little)
    );
    return new Uint8Array(view.buffer);
  };
  assertEquals(decodeXml(wide(true, false), 'utf-16le'), text);
  assertEquals(decodeXml(wide(false, false), 'utf-16be'), text);
  // RFC 2781, section 4.3: big endian without a mark.
  assertEquals(decodeXml(wide(false, false), 'utf-16'), text);
  assertEquals(decodeXml(wide(true, true), 'utf-8'), text);
  assertEquals(
    decodeXml(new Uint8Array([0x3c, 0xfc]), 'iso-8859-1'),
    '<\u00fc',
  );
  assertThrows(() => decodeXml(wide(true, false), 'nonsense'), XmlError);
});

Deno.test('the encoding that the document names counts when nothing else does', () => {
  const latin = (encoding: string) =>
    Uint8Array.from(
      `<?xml version='1.0' encoding=${encoding}?><a>\u00fc</a>`,
      (char) => char.charCodeAt(0),
    );
  const named = latin('"ISO-8859-1"');
  const textIn = (bytes: Uint8Array, charset?: string) =>
    textOf(parseXml(decodeXml(bytes, charset)));
  assertEquals(textIn(named), '\u00fc');
  assertEquals(textIn(latin("'windows-1252'")), '\u00fc');
  // The header comes first.
  assertThrows(() => decodeXml(named, 'utf-8'), XmlError);
  // These cannot be true, or nobody knows them. Such a body was always read as UTF-8.
  for (const encoding of ['"UTF-16"', '"utf-16le"', '"nonsense"', '"UTF-8"']) {
    const text = `<?xml version="1.0" encoding=${encoding}?><a>\u00fc</a>`;
    assertEquals(textIn(new TextEncoder().encode(text)), '\u00fc', encoding);
  }
  // Only at the start.
  const later = '<a>\u00fc<?xml version="1.0" encoding="iso-8859-1"?></a>';
  assertEquals(decodeXml(new TextEncoder().encode(later)), later);
});
