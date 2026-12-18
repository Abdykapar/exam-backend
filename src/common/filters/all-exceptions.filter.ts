import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { localeOf } from '../i18n/locale.js';
import { translate } from '../i18n/translate.js';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    let status = 500;
    let message = 'Internal server error';
    // Set by errors the web app reacts to, so it needn't read the (translated) text
    let code: string | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse() as
        | string
        | { message?: string | string[]; code?: string };
      const raw =
        typeof body === 'string' ? body : (body.message ?? exception.message);
      const locale = localeOf(http.getRequest<Request>());
      message = (Array.isArray(raw) ? raw : [raw])
        .map((m) => translate(m, locale))
        .join(', ');
      if (typeof body === 'object') code = body.code;
    } else if ((exception as { code?: number })?.code === 11000) {
      status = 409;
      message = translate(
        'A record with this value already exists',
        localeOf(http.getRequest<Request>()),
      );
    } else {
      this.logger.error(exception);
      message = translate(message, localeOf(http.getRequest<Request>()));
    }
    res.status(status).json({ success: false, message, ...(code && { code }) });
  }
}
