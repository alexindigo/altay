// The phone of these tests has to do what a real one does, or a test says nothing.
import { assertEquals, assertRejects } from '@std/assert';
import { Phone } from './phones.ts';

const HREF = '/dav/calendars/anna/work/a.ics';

Deno.test('a phone whose refresh fails asks again for the same changes', async () => {
  const tokens: string[] = [];
  let isBroken = true;
  const node = {
    send: (method: string, _path: string, options?: { body?: string }) => {
      if (method === 'GET') {
        const headers = { etag: '"1"' };
        return Promise.resolve(
          new Response('SUMMARY:One', {
            status: isBroken ? 503 : 200,
            headers,
          }),
        );
      }
      const token = /<sync-token>([^<]*)</.exec(options!.body!)![1];
      tokens.push(token);
      const item = token === 'after'
        ? ''
        : `<d:response><d:href>${HREF}</d:href><d:propstat><d:prop><d:getetag>"1"</d:getetag></d:prop>` +
          '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
      return Promise.resolve(
        new Response(
          `<d:multistatus xmlns:d="DAV:">${item}<d:sync-token>after</d:sync-token></d:multistatus>`,
          { status: 207 },
        ),
      );
    },
  };
  const login = { username: 'anna', password: 'x' };
  const phone = new Phone(login, '/dav/calendars/anna/work/');
  await assertRejects(() => phone.refresh(node), Error, 'status 503');
  isBroken = false;
  await phone.refresh(node);
  assertEquals([...phone.items.keys()], [HREF]);
  await phone.refresh(node);
  assertEquals(tokens, ['', '', 'after']);
});
