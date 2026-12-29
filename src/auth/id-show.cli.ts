// npm run id:show -- pro@example.com [photo.jpg]: show a professional's Aadhaar details and save the
// photo of the card to a file, so that someone can check them. Needs ID_ENCRYPTION_KEY and database
// access. Delete the file afterwards.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { loadConfig, loadEnvFiles } from '../config/config';
import { buildPoolConfig } from '../database/pool-config';
import { unseal } from './identity';

async function main(): Promise<void> {
  const [email, file = 'aadhaar-photo.jpg'] = process.argv.slice(2);
  if (!email) throw new Error('usage: npm run id:show -- pro@example.com [photo.jpg]');
  loadEnvFiles();
  const { database, identityKey } = loadConfig();
  if (!database.url || !identityKey) throw new Error('DATABASE_URL and ID_ENCRYPTION_KEY must be set in backend/.env');
  const pool = new Pool(buildPoolConfig(database));
  try {
    const { rows } = await pool.query<{ name: string; phone: string; details: Buffer; photo: Buffer; created_at: Date }>(
      'select u.name, u.phone, i.details, i.photo, i.created_at from pro_identities i join users u on u.id = i.user_id where u.email = $1',
      [email.trim().toLowerCase()],
    );
    if (!rows[0]) throw new Error(`no Aadhaar details for ${email}`);
    const { name, phone, details, photo, created_at } = rows[0];
    const { number, dob } = JSON.parse(unseal(identityKey, 'details', details).toString()) as { number: string; dob: string };
    writeFileSync(resolve(file), unseal(identityKey, 'photo', photo), { flag: 'wx', mode: 0o600 });
    console.log(`Name:          ${name}\nMobile:        ${phone}\nAadhaar:       ${number.replace(/(\d{4})(?=\d)/g, '$1 ')}\nDate of birth: ${dob}\nSigned up:     ${created_at.toISOString().slice(0, 10)}`);
    console.log(`Photo:         ${resolve(file)}  (delete it when you are done)`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
