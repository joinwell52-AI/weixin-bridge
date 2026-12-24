// Export a JSON manifest only. Never execute code from a legacy installation.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { convertLegacy, exportDesk } from '../core/desk-migration.mjs';
import { normalizeDesk } from '../core/personal-apps.mjs';
const [input, profile] = process.argv.slice(2);
if (!input || !profile) throw Error('Usage: node export-personal-desk.mjs manifest.json profile-directory');
const data = JSON.parse(readFileSync(input, 'utf8').replace(/^\uFEFF/, ''));
const items = Array.isArray(data) ? data : data.items;
normalizeDesk(convertLegacy(items, 'board', 'brief'));
exportDesk(resolve(profile), items);
console.log('Exported', items.length, 'entries. Confirm the destination in desktop settings.');
