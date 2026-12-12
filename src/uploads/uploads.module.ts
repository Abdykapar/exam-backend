import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { Upload, UploadSchema } from './upload.schema.js';
import { UploadsService } from './uploads.service.js';
import { FileStorage, LocalDiskStorage } from './storage.js';

/** Image uploads. UPLOADS_DIR is where files go; UPLOADS_URL the path they're served at. */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: Upload.name, schema: UploadSchema }]),
  ],
  providers: [
    UploadsService,
    {
      provide: FileStorage,
      inject: [ConfigService],
      useFactory: (c: ConfigService) =>
        new LocalDiskStorage(
          c.get<string>('UPLOADS_DIR', 'uploads'),
          c.get<string>('UPLOADS_URL', '/uploads'),
        ),
    },
  ],
  exports: [UploadsService, FileStorage],
})
export class UploadsModule {}
