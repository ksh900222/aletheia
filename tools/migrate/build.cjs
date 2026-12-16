'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { version } = require('../../package.json');
const dist = path.resolve(__dirname, '../../dist');
const code = fs.readFileSync(path.join(__dirname, 'move.cjs'), 'utf8');
const sum = (file) =>
  crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(dist, file)))
    .digest('hex');
const sums = [];
for (const [platform, name, ext] of [
  ['win32', 'Aletheia-Windows-x64.exe', 'cmd'],
  ['linux', 'Aletheia-Ubuntu-amd64.deb', 'sh'],
]) {
  const release = { platform, name, version, sha256: sum(name) };
  const js =
    code +
    '\nmain(' +
    JSON.stringify(release) +
    ').catch(err=>{console.error(err.message);process.exitCode=1;});\n';
  const windows = `@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
node --no-warnings -e "const s=require('fs').readFileSync(process.argv[1],'utf8');new Function('require','module',s.split('\\n:ALETHEIA_JS')[1])(require,module)" "%~f0"
if errorlevel 1 (
  pause
  exit /b 1
)
exit /b 0
:ALETHEIA_JS
${js}`;
  const linux = `#!/bin/sh
cd "$(dirname "$0")" || exit 1
umask 077
node --no-warnings - <<'ALETHEIA_JS'
${js}
ALETHEIA_JS
`;
  const file = 'Migrate-Aletheia.' + ext;
  fs.writeFileSync(
    path.join(dist, file),
    platform === 'win32' ? windows.replace(/\r?\n/g, '\r\n') : linux,
    { mode: 0o755 }
  );
  sums.push(sum(file) + '  ' + file);
  console.log(file, release);
}
fs.writeFileSync(path.join(dist, 'Migration-SHA256SUMS.txt'), sums.join('\n') + '\n');
