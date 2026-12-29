// The frontend renders the dropdowns from its own copy of these lists; the API validates against
// backend/src/common/catalog.ts. If they drift, every booking with the new value fails with 400.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CITIES, COMPANY_SLUGS, CONSUMER_TYPES, INDIAN_STATES, SERVICES } from '../../src/common/catalog';

const FRONTEND = join(__dirname, '..', '..', '..', 'frontend', 'lib');
const run = existsSync(FRONTEND) ? describe : describe.skip; // skipped when the backend is built on its own

/** Pull `export const <name> = [ ... ]` string values (or `slug:'…'` values) out of a frontend source file. */
function listFrom(file: string, name: string, item = /'([^']+)'/g): string[] {
  const src = readFileSync(join(FRONTEND, file), 'utf8');
  const m = src.match(new RegExp(`export const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\];`));
  if (!m) throw new Error(`${name} not found in frontend/lib/${file}`);
  return [...m[1].matchAll(item)].map((x) => x[1]);
}

/** Every service name in frontend/lib/catalog.json, category by category. */
function catalogServices(): string[] {
  const { categories } = JSON.parse(readFileSync(join(FRONTEND, 'catalog.json'), 'utf8')) as {
    categories: { slug: string; services: string[] }[];
  };
  return categories.flatMap((c) => c.services);
}

run('frontend and backend catalogs match', () => {
  test('services', () => expect(catalogServices()).toEqual([...SERVICES]));
  test('service names are unique', () => expect(new Set(SERVICES).size).toBe(SERVICES.length));
  test('cities', () => expect(listFrom('data.js', 'cities')).toEqual([...CITIES]));
  test('installer slugs', () => expect(listFrom('data.js', 'companies', /slug:'([^']+)'/g)).toEqual([...COMPANY_SLUGS]));
  test('states', () => expect(listFrom('constants/india.js', 'INDIAN_STATES')).toEqual([...INDIAN_STATES]));
  test('consumer types', () => expect(listFrom('constants/india.js', 'CONSUMER_TYPES')).toEqual([...CONSUMER_TYPES]));
});
