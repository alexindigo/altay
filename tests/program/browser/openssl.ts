// OpenSSL as somebody who has nothing in common with Altay.
import { assertEquals } from '@std/assert';

/** What was signed. Fails when the signature is not good, or does not lead to `root`. */
export async function openSigned(
  signed: Uint8Array,
  root: string,
): Promise<string> {
  const folder = await Deno.makeTempDir();
  try {
    await Deno.writeFile(`${folder}/signed`, signed);
    await Deno.writeTextFile(`${folder}/root.pem`, root);
    const { code, stderr } = await new Deno.Command('openssl', {
      // The certificate is one for servers. Phones accept that for a profile.
      args:
        'cms -verify -inform DER -in signed -CAfile root.pem -purpose any -out content'
          .split(' '),
      cwd: folder,
      stdout: 'null',
      stderr: 'piped',
    }).output();
    assertEquals(code, 0, new TextDecoder().decode(stderr));
    return await Deno.readTextFile(`${folder}/content`);
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
}
