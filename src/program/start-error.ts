/** Something that the operator can put right. The text is for them and has no secrets in it. */
export class StartError extends Error {
  override name = 'StartError';
  constructor(readonly event: string, message: string) {
    super(message);
  }
}

/** Opening a port fails for reasons that the operator knows best, so it says which port. */
export async function listening<T>(
  setting: string,
  port: number,
  listen: () => T | Promise<T>,
): Promise<T> {
  try {
    return await listen();
  } catch (error) {
    const { name, code } = error as { name?: string; code?: string };
    if (name === 'AddrInUse' || code === 'EADDRINUSE') {
      throw new StartError(
        'port-in-use',
        `Port ${port} is in use by another program (${setting}).`,
      );
    }
    if (name === 'PermissionDenied' || code === 'EACCES') {
      throw new StartError(
        'port-not-allowed',
        `This user may not open port ${port} (${setting}). Ports below 1024 need a permission.`,
      );
    }
    if (
      name === 'AddrNotAvailable' || code === 'EADDRNOTAVAIL' ||
      code === 'ENOTFOUND'
    ) {
      throw new StartError(
        'address-not-here',
        `This machine does not have the address in ${setting}.`,
      );
    }
    throw error;
  }
}
