import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

/**
 * Where uploaded files live. Keys are relative paths such as "schools/<id>/<file>.webp".
 * Only LocalDiskStorage exists for now; an S3/Spaces implementation can replace it later.
 */
export abstract class FileStorage {
  abstract put(key: string, data: Buffer): Promise<void>;
  /** Deleting a missing file is not an error. */
  abstract remove(key: string): Promise<void>;
  /** The URL the browser loads the file from. */
  abstract url(key: string): string;
}

/** Files under a directory on this machine; Caddy (or Nest in development) serves them. */
export class LocalDiskStorage extends FileStorage {
  private readonly root: string;

  constructor(
    root: string,
    /** URL prefix the directory is served at, e.g. "/uploads". */
    private readonly baseUrl: string,
  ) {
    super();
    this.root = resolve(root);
  }

  private path(key: string) {
    const p = resolve(this.root, key);
    // Keys are built by the server, but never let one escape the root
    if (!p.startsWith(this.root + sep))
      throw new Error(`Invalid storage key: ${key}`);
    return p;
  }

  async put(key: string, data: Buffer) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
  }

  async remove(key: string) {
    await rm(this.path(key), { force: true });
  }

  url(key: string) {
    return `${this.baseUrl.replace(/\/$/, '')}/${key}`;
  }

  get directory() {
    return this.root;
  }
}

export const joinKey = (...parts: string[]) =>
  join(...parts)
    .split(sep)
    .join('/');
