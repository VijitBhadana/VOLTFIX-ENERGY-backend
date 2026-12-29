import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { createTransport } from 'nodemailer';
import { APP_CONFIG, AppConfig } from '../config/config';

export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
}

type Transport = ReturnType<typeof createTransport>;

/**
 * Sends account emails over SMTP (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM).
 *
 * Without SMTP_HOST:
 *  - development prints each email, code included, to the backend log so sign-up can be tried locally;
 *  - test keeps them in `outbox` for the e2e tests;
 *  - production cannot send, so `ready` is false and the routes that need an email answer 503.
 */
@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly logger = new Logger('Mail');
  private readonly transport: Transport | null;
  /** Emails "sent" while NODE_ENV=test. */
  readonly outbox: Email[] = [];

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    const m = config.mail;
    this.transport = m.host
      ? createTransport({
          pool: true,
          maxConnections: 2,
          host: m.host,
          port: m.port,
          secure: m.secure,
          requireTLS: !m.secure, // never send credentials or codes over a plain connection
          auth: m.user ? { user: m.user, pass: m.pass ?? '' } : undefined,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 20_000,
        })
      : null;
    if (!this.transport && config.env === 'production') {
      this.logger.warn('SMTP_HOST is not set: sign-up and password reset are off until you add SMTP settings');
    } else if (!this.transport && config.env === 'development') {
      this.logger.warn('SMTP_HOST is not set: emails (with their codes) are printed here instead of sent');
    }
  }

  /** Whether emails can reach people. */
  get ready(): boolean {
    return this.transport !== null || this.config.env !== 'production';
  }

  /** smtp = sent; log = printed (development) or kept (test); off = production without SMTP. */
  get mode(): 'smtp' | 'log' | 'off' {
    return this.transport ? 'smtp' : this.ready ? 'log' : 'off';
  }

  /** Fire and forget: never throws, never delays the HTTP answer (so its timing tells nothing either). */
  send(email: Email): void {
    if (this.config.env === 'test') {
      this.outbox.push(email);
      return;
    }
    if (!this.transport) {
      if (this.config.env === 'development') this.logger.log(`\n── email to ${email.to}: ${email.subject}\n${email.text}\n──`);
      return;
    }
    this.transport
      .sendMail({ from: this.config.mail.from, ...email })
      .catch((e: Error) => this.logger.error(`could not send "${email.subject}": ${e.message}`));
  }

  onModuleDestroy(): void {
    this.transport?.close();
  }
}
