import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);

  // Caddy on the same machine forwards the client's address in X-Forwarded-For.
  // Without this every request looks like it comes from 127.0.0.1, and rate
  // limits would be shared by all users at once.
  app.set('trust proxy', 'loopback');
  app.setGlobalPrefix('api');
  app.enableCors({
    origin: config.get<string>('CLIENT_URL', 'http://localhost:3000'),
  });

  // Uploaded images. In production Caddy serves this directory itself.
  if (process.env.NODE_ENV !== 'production') {
    app.useStaticAssets(config.get<string>('UPLOADS_DIR', 'uploads'), {
      prefix: '/uploads',
      index: false,
      setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
    });
  }

  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('ExamPro API').addBearerAuth().build(),
  );
  SwaggerModule.setup('api/docs', app, doc);

  await app.listen(config.get<number>('PORT', 5000));
}
await bootstrap();
