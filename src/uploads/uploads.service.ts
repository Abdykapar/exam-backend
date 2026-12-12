import {
  BadRequestException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { FileStorage, joinKey } from './storage.js';
import { InvalidImageError, processImage } from './image.js';
import { ImageRef, Upload, UploadPurpose } from './upload.schema.js';

/** Longest side of the large copy, by purpose. */
const MAX_SIZE: Record<UploadPurpose, number> = {
  logo: 512,
  cover: 1920,
  post: 1920,
  event: 1920,
  gallery: 1920,
  staff: 512,
};

/** Images nothing refers to are deleted once they are this old (time to finish writing a post). */
const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;
const SWEEP_EVERY_MS = 60 * 60 * 1000;

/** Returns the ids of the uploads one kind of document refers to. */
export type UploadReferences = () => Promise<unknown[]>;

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

@Injectable()
export class UploadsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(UploadsService.name);
  private readonly quotaBytes: number;
  private readonly references = new Map<string, UploadReferences>();
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectModel(Upload.name) private uploads: Model<Upload>,
    private storage: FileStorage,
    config: ConfigService,
  ) {
    this.quotaBytes = Number(config.get('UPLOAD_QUOTA_MB', 1024)) * 1024 * 1024;
  }

  /** Bytes a school's images take up. */
  async usedBytes(school: Types.ObjectId) {
    const [r] = await this.uploads.aggregate<{ total: number }>([
      { $match: { school } },
      { $group: { _id: null, total: { $sum: '$size' } } },
    ]);
    return r?.total ?? 0;
  }

  async usage(school: Types.ObjectId) {
    return { used: await this.usedBytes(school), quota: this.quotaBytes };
  }

  /** Stores an uploaded image for a school and returns how documents refer to it. */
  async saveImage(
    school: Types.ObjectId,
    uploader: string,
    purpose: UploadPurpose,
    file: { buffer: Buffer } | undefined,
  ): Promise<ImageRef> {
    if (!file?.buffer?.length)
      throw new BadRequestException('Choose an image to upload');

    let img;
    try {
      img = await processImage(file.buffer, MAX_SIZE[purpose]);
    } catch (e) {
      if (e instanceof InvalidImageError)
        throw new BadRequestException(e.message);
      throw e;
    }
    const size = img.large.length + img.small.length;
    // Checked before writing; two uploads at once can overshoot by one image, which is fine
    if ((await this.usedBytes(school)) + size > this.quotaBytes) {
      throw new PayloadTooLargeException(
        "Your school's storage is full. Delete some images first.",
      );
    }

    const _id = new Types.ObjectId();
    const dir = joinKey('schools', school.toString());
    const key = joinKey(dir, `${_id}.webp`);
    const smallKey = joinKey(dir, `${_id}-sm.webp`);
    await this.storage.put(key, img.large);
    try {
      await this.storage.put(smallKey, img.small);
      await this.uploads.create({
        _id,
        school,
        uploader: new Types.ObjectId(uploader),
        purpose,
        key,
        smallKey,
        width: img.width,
        height: img.height,
        size,
      });
    } catch (e) {
      await Promise.all([
        this.storage.remove(key),
        this.storage.remove(smallKey),
      ]).catch(() => undefined);
      throw e;
    }
    return {
      upload: _id,
      url: this.storage.url(key),
      smallUrl: this.storage.url(smallKey),
      width: img.width,
      height: img.height,
    };
  }

  /** Deletes an image and its files. Failures are logged, not thrown: the caller's change already happened. */
  async remove(id: Types.ObjectId | null | undefined) {
    if (!id) return;
    try {
      const u = await this.uploads.findByIdAndDelete(id).lean();
      if (u)
        await Promise.all([
          this.storage.remove(u.key),
          this.storage.remove(u.smallKey),
        ]);
    } catch (e) {
      this.log.error(`Failed to delete upload ${String(id)}`, e as Error);
    }
  }

  /** The stored image with this id, if it belongs to the school; how a document should refer to it. */
  async refFor(school: Types.ObjectId, id: string): Promise<ImageRef> {
    const u = Types.ObjectId.isValid(id) ? await this.uploads.findOne({ _id: id, school }).lean() : null;
    if (!u) throw new BadRequestException('Unknown image. Upload it again.');
    return {
      upload: u._id,
      url: this.storage.url(u.key),
      smallUrl: this.storage.url(u.smallKey),
      width: u.width,
      height: u.height,
    };
  }

  /** The upload id in one of our image URLs (large or small copy), if it is from this school. */
  uploadIdInUrl(school: Types.ObjectId, url: string): string | null {
    const prefix = this.storage.url(`schools/${school.toString()}/`);
    if (!url.startsWith(prefix)) return null;
    const m = /^([0-9a-f]{24})(?:-sm)?\.webp$/.exec(url.slice(prefix.length));
    return m ? m[1] : null;
  }

  /** Each module that stores ImageRefs registers how to list the uploads it uses. */
  registerReferences(name: string, fn: UploadReferences) {
    this.references.set(name, fn);
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /**
   * Deletes uploads that no document refers to and that are older than the grace period:
   * pictures of deleted posts or albums, or uploaded but never saved. If any list fails,
   * nothing is deleted.
   */
  async sweep(now = new Date()) {
    try {
      const used = new Set<string>();
      for (const fn of this.references.values()) {
        for (const id of await fn()) if (id) used.add(String(id));
      }
      const old = await this.uploads
        .find({ createdAt: { $lt: new Date(now.getTime() - ORPHAN_GRACE_MS) } })
        .select('_id')
        .lean();
      const orphans = old.filter((u) => !used.has(String(u._id)));
      for (const u of orphans) await this.remove(u._id);
      if (orphans.length) this.log.log(`Deleted ${orphans.length} unused image(s)`);
      return orphans.length;
    } catch (e) {
      this.log.error('Image cleanup failed', e as Error);
      return 0;
    }
  }
}
