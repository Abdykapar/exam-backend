import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Album, MAX_ALBUM_PHOTOS } from './schemas/album.schema.js';
import { ContentAccess } from './content-access.js';
import { AlbumDto, UpdateAlbumDto } from './dto/content.dto.js';
import { UploadsService } from '../uploads/uploads.service.js';

/** Photo albums. Only the owner manages them. */
// "code" lets the web app stop a batch upload without reading the (translated) text
const ALBUM_FULL = {
  message: `An album holds up to ${MAX_ALBUM_PHOTOS} photos. Start a new album.`,
  code: 'album_full',
};

@Injectable()
export class AlbumsService {
  constructor(
    @InjectModel(Album.name) private albums: Model<Album>,
    private access: ContentAccess,
    private uploads: UploadsService,
  ) {}

  private async owned(userId: string, id: string) {
    const m = await this.access.owner(userId);
    const album = await this.albums.findOne({ _id: id, school: m.school });
    if (!album) throw new NotFoundException('Album not found');
    return { m, album };
  }

  async list(userId: string) {
    const m = await this.access.owner(userId);
    const albums = await this.albums.aggregate([
      { $match: { school: m.school } },
      { $sort: { createdAt: -1 } },
      {
        $project: {
          title: 1,
          description: 1,
          createdAt: 1,
          updatedAt: 1,
          photoCount: { $size: '$photos' },
          cover: { $ifNull: [{ $arrayElemAt: ['$photos.image', 0] }, null] },
        },
      },
    ]);
    return { data: { albums } };
  }

  async get(userId: string, id: string) {
    const { album } = await this.owned(userId, id);
    return { data: { album } };
  }

  async create(userId: string, dto: AlbumDto) {
    const m = await this.access.owner(userId);
    const album = await this.albums.create({
      school: m.school,
      title: dto.title.trim(),
      description: dto.description?.trim() ?? '',
    });
    return { data: { album } };
  }

  async update(userId: string, id: string, dto: UpdateAlbumDto) {
    const { album } = await this.owned(userId, id);
    if (dto.title !== undefined) album.title = dto.title.trim();
    if (dto.description !== undefined) album.description = dto.description.trim();
    await album.save();
    return { data: { album } };
  }

  async remove(userId: string, id: string) {
    const { album } = await this.owned(userId, id);
    await album.deleteOne();
    for (const p of album.photos) await this.uploads.remove(p.image.upload);
    return { data: {} };
  }

  /** Uploads one photo to the end of the album. */
  async addPhoto(userId: string, id: string, file: { buffer: Buffer } | undefined, caption = '') {
    const { m, album } = await this.owned(userId, id);
    if (album.photos.length >= MAX_ALBUM_PHOTOS) {
      throw new BadRequestException(ALBUM_FULL);
    }
    const image = await this.uploads.saveImage(m.school, userId, 'gallery', file);
    // $push, so photos uploaded at the same time don't overwrite each other
    const updated = await this.albums.findOneAndUpdate(
      { _id: album._id, [`photos.${MAX_ALBUM_PHOTOS - 1}`]: { $exists: false } },
      { $push: { photos: { image, caption: caption.trim().slice(0, 300) } } },
      { new: true },
    );
    if (!updated) {
      await this.uploads.remove(image.upload);
      throw new BadRequestException(ALBUM_FULL);
    }
    return { data: { photo: updated.photos[updated.photos.length - 1] } };
  }

  async setCaption(userId: string, id: string, photoId: string, caption: string) {
    const { album } = await this.owned(userId, id);
    const photo = album.photos.id(photoId);
    if (!photo) throw new NotFoundException('Photo not found');
    photo.caption = caption.trim();
    await album.save();
    return { data: { photo } };
  }

  async removePhoto(userId: string, id: string, photoId: string) {
    const { album } = await this.owned(userId, id);
    const photo = album.photos.id(photoId);
    if (!photo) throw new NotFoundException('Photo not found');
    const upload = photo.image.upload;
    await this.albums.updateOne({ _id: album._id }, { $pull: { photos: { _id: photo._id } } });
    await this.uploads.remove(upload);
    return { data: {} };
  }

  /** Puts the photos in the given order. The list must name every photo once. */
  async reorder(userId: string, id: string, photoIds: string[]) {
    const { album } = await this.owned(userId, id);
    const byId = new Map(album.photos.map((p) => [p._id.toString(), p]));
    if (photoIds.length !== byId.size || new Set(photoIds).size !== byId.size || photoIds.some((i) => !byId.has(i))) {
      throw new BadRequestException('The album changed meanwhile. Reload it and try again.');
    }
    album.set('photos', photoIds.map((i) => byId.get(i)!.toObject()));
    await album.save();
    return { data: { album } };
  }
}
