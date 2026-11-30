import { randomBytes, pbkdf2Sync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const outputDir = process.argv[2];
if (!outputDir) {
  console.error('Usage: node scripts/bootstrap-new-admin.mjs <private-output-directory>');
  process.exit(1);
}

const directory = resolve(outputDir);
mkdirSync(directory, { recursive: true });

const username = 'admin';
const password = randomBytes(24).toString('base64url');
const salt = randomBytes(16).toString('base64');
const hash = pbkdf2Sync(password, Buffer.from(salt, 'base64'), 100000, 32, 'sha256').toString('hex');
const id = randomBytes(16).toString('hex');
const sql = `INSERT INTO users(id,username,display_name,role,password_hash,salt,iterations,must_change_password,active,created_at) VALUES('${id}','${username}','${username}','admin','${hash}','${salt}',100000,1,1,${Date.now()});\n`;

writeFileSync(join(directory, 'admin-bootstrap.sql'), sql, { flag: 'wx', mode: 0o600 });
writeFileSync(join(directory, 'admin-one-time-password.txt'), `LightFix (linghtfix)\nUsername: ${username}\nOne-time password: ${password}\nChange this password after first sign-in.\n`, { flag: 'wx', mode: 0o600 });
console.log(`Created private bootstrap files in ${directory}`);
