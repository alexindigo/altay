import { assert, assertEquals, assertThrows } from '@std/assert';
import { createLeaving, opensApp } from '../../web/src/client/leaving.ts';

Deno.test('an address is for another app when the browser makes no page of it', () => {
  for (
    const address of [
      'davx5://jun:walnut-candle@sync.vale.example/',
      'mailto:jun@vale.example',
      'tel:+15550100',
    ]
  ) assert(opensApp(address), address);
  for (
    const address of [
      'https://f-droid.org/',
      'http://altay.home/p/bdkm-rtwx-hjqs',
      'HTTP://altay.home/',
      'blob:http://altay.home/1',
      'javascript:void 0',
      'intent://sync.vale.example/#Intent;scheme=davx5;end',
      '#/devices',
      '',
    ]
  ) assert(!opensApp(address), address);
});

Deno.test('only for the app itself the browser does not ask', () => {
  let guarded = true;
  const asked: boolean[] = [];
  const gone: string[] = [];
  const leaving = createLeaving({
    guarded: () => guarded,
    go: (address) => {
      gone.push(address);
      asked.push(leaving.mustAsk());
      if (address === 'refused:') throw new Error('refused');
    },
  });
  assert(leaving.mustAsk());
  leaving.openApp('davx5://sync.vale.example/');
  assert(leaving.mustAsk());
  assertThrows(() => leaving.openApp('refused:'), Error, 'refused');
  assert(leaving.mustAsk());
  assertEquals(gone, ['davx5://sync.vale.example/', 'refused:']);
  assertEquals(asked, [false, false]);
  guarded = false;
  assert(!leaving.mustAsk());
});
