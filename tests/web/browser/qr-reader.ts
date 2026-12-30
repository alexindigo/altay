// Reads QR codes with a program that knows nothing of ours.

/** Everything that `zbarimg` finds in picture files, in their order. */
export async function readCodes(...files: string[]): Promise<string[]> {
  const { code, stdout, stderr } = await new Deno.Command('zbarimg', {
    args: ['--quiet', '--raw', '-Sdisable', '-Sqrcode.enable', ...files],
  }).output();
  // 4: there is none.
  if (code !== 0 && code !== 4) {
    throw new Error(new TextDecoder().decode(stderr));
  }
  return new TextDecoder().decode(stdout).split('\n').filter(Boolean);
}
