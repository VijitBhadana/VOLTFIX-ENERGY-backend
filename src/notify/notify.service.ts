import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/config';

export type Lead =
  | { kind: 'booking'; ref: string; service: string; city: string; date: string; name: string; phone: string; email: string; company?: string; notes?: string }
  | { kind: 'electrician'; name: string; city: string; phone: string; email: string; skills: string; experience: number; license?: string }
  | { kind: 'contact'; name: string; phone: string; message: string };

export function leadText(lead: Lead): string {
  switch (lead.kind) {
    case 'booking':
      return `🔧 New booking ${lead.ref}: ${lead.service} in ${lead.city} on ${lead.date}\n${lead.name} · ${lead.phone} · ${lead.email}${lead.company ? `\nInstaller: ${lead.company}` : ''}${lead.notes ? `\nNotes: ${lead.notes}` : ''}`;
    case 'electrician':
      return `⚡ New electrician application: ${lead.name} (${lead.city})\n${lead.phone} · ${lead.email}\nSkills: ${lead.skills} · ${lead.experience} yrs${lead.license ? ` · Licence ${lead.license}` : ''}`;
    case 'contact':
      return `✉️ New contact message from ${lead.name} (${lead.phone})\n${lead.message}`;
  }
}

/** Pings a Slack-compatible webhook (Zapier and Make accept it too) on every new lead. */
@Injectable()
export class NotifyService {
  private readonly logger = new Logger('Notify');

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** Fire and forget: never throws and never delays the response. */
  lead(lead: Lead): void {
    const url = this.config.leadWebhookUrl;
    if (!url) return;
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: leadText(lead) }),
      signal: AbortSignal.timeout(4000),
    })
      .then((res) => {
        if (!res.ok) this.logger.error(`lead webhook answered ${res.status}`);
      })
      .catch((e: Error) => this.logger.error(`lead webhook failed: ${e.message}`));
  }
}
