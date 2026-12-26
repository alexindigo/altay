import { assertEquals } from '@std/assert';
import { parseToml } from '#altay/program/toml.ts';

Deno.test('sections, texts and numbers', () => {
  const { values, problems } = parseToml(`# a comment
name = "a # b" # not a part of it
path = 'C:\\x'

[https] # where apps connect
port = 443
key = "a\\"b\\\\"
`);
  assertEquals(problems, []);
  assertEquals([...values], [
    ['name', 'a # b'],
    ['path', 'C:\\x'],
    ['https.port', 443],
    ['https.key', 'a"b\\'],
  ]);
});

Deno.test('what is not understood is a problem, and its text is not repeated', () => {
  const { values, problems } = parseToml(
    'secret\nport = 080\na = "x\nb = true\nc = 1\nc = 2\n[a.b]\n',
  );
  assertEquals(values.get('c'), 2);
  assertEquals(problems, [
    'line 1: not a setting',
    'line 2: not a setting',
    'line 3: not a setting',
    'line 4: not a setting',
    'line 6: c again',
    'line 7: not a setting',
  ]);
});
