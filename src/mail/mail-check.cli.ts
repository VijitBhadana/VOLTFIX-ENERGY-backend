// npm run mail:check [-- you@example.com]: log in to the SMTP server from backend/.env and,
// given an address, send it a test email. Use it once after filling in the SMTP_* settings.
import { createTransport } from 'nodemailer';
import { loadConfig, loadEnvFiles } from '../config/config';

async function main(): Promise<void> {
  loadEnvFiles();
  const { mail } = loadConfig();
  if (!mail.host) throw new Error('SMTP_HOST is not set (add the SMTP_* settings to backend/.env)');
  const transport = createTransport({
    host: mail.host,
    port: mail.port,
    secure: mail.secure,
    requireTLS: !mail.secure,
    auth: mail.user ? { user: mail.user, pass: mail.pass ?? '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  try {
    await transport.verify();
    console.log(`SMTP login OK: ${mail.host}:${mail.port} (${mail.secure ? 'TLS' : 'STARTTLS'})`);
    const to = process.argv[2];
    if (to) {
      const info = await transport.sendMail({
        from: mail.from,
        to,
        subject: 'VoltFix Energy: test email',
        text: 'This is a test from npm run mail:check. Sign-up codes and password resets will come from this address.',
      });
      console.log(`test email sent to ${to} (${info.messageId})`);
    }
  } finally {
    transport.close();
  }
}

main().catch((e) => {
  console.error(`SMTP check failed: ${(e as Error).message}`);
  process.exit(1);
});
