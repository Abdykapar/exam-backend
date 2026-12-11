import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * Sends email through Resend's HTTP API (DigitalOcean blocks SMTP ports on droplets).
 * Without RESEND_API_KEY (local dev, tests) emails are logged instead of sent.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger(MailService.name);
  private readonly apiKey: string | null;
  private readonly from: string;

  constructor(config: ConfigService) {
    this.apiKey = config.get<string>('RESEND_API_KEY')?.trim() || null;
    this.from = config.get<string>('EMAIL_FROM')?.trim() || 'Bilim <noreply@mail.bilim.biz>';
  }

  async send(mail: Mail): Promise<void> {
    if (!this.apiKey) {
      this.log.log(`[mail disabled] to=${mail.to} subject="${mail.subject}"\n${mail.text}`);
      return;
    }
    let res: Response;
    try {
      res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: this.from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      this.log.error(`Resend unreachable: ${(err as Error).message}`);
      throw new ServiceUnavailableException("We couldn't send the email. Please try again in a few minutes.");
    }
    if (!res.ok) {
      this.log.error(`Resend ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
      throw new ServiceUnavailableException("We couldn't send the email. Please try again in a few minutes.");
    }
  }
}
