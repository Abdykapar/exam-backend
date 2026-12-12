import {
  BadRequestException,
  Injectable,
  Logger,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { FileStorage, joinKey } from './storage.js';
import { InvalidImageError, processImage } from './image.js';
import { ImageRef, Upload, UploadPurpose } from './upload.schema.js';

/** Longest side of the large copy, by purpose. */
const MAX_SIZE: Record<UploadPurpose, number> = { logo: 512, cover: 1920 };

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

@Injectable()
export class UploadsService {
  private readonly log = new Logger(UploadsService.name);
  private readonly quotaBytes: number;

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
}
