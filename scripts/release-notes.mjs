import { readFileSync } from 'node:fs';

const version = process.argv[2]?.replace(/^v/, '');
const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const sections = changelog.split(/^## /m).slice(1);
const section = sections.find(text => text.split(/\s/, 1)[0] === `[${version}]`);
const notes = section?.split('\n').slice(1).join('\n').trim();
if (!notes) { throw Error(`Missing release notes for ${version} in CHANGELOG.md`); }
console.log(notes);
