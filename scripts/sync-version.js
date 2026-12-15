// Copies the version from the "version" file into package.json and package-lock.json.
// Runs automatically before "npm start" and "npm run build".
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const version = fs.readFileSync(path.join(root, 'version'), 'utf8').trim();

if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  console.error(`The "version" file must contain only a version such as 2.1.0, but it contains: "${version}"`);
  process.exit(1);
}

for (const name of ['package.json', 'package-lock.json']) {
  const file = path.join(root, name);
  const text = fs.readFileSync(file, 'utf8');
  const json = JSON.parse(text);
  const targets = [json, json.packages && json.packages['']].filter(Boolean);
  if (targets.every((t) => t.version === version)) continue;

  targets.forEach((t) => { t.version = version; });
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  fs.writeFileSync(file, (JSON.stringify(json, null, 2) + '\n').replace(/\n/g, eol));
  console.log(`${name} is now version ${version}`);
}
