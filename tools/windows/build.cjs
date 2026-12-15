// Generate three self-contained launchers that do not depend on the old checkout's JS modules.
const fs = require('node:fs');
const path = require('node:path');
const folder = path.resolve(__dirname, '../../dist');
fs.mkdirSync(folder, { recursive: true });
const updater = fs.readFileSync(path.join(__dirname, 'update.cjs'), 'utf8');
const boundary = updater.indexOf('if (require.main === module)');
if (boundary < 0) throw Error('missing updater entry point');
const script =
  updater.slice(0, boundary) +
  `
run(process.cwd(), true).catch(err => { console.error(err.message); process.exitCode=1; });
`;
const shell = `#!/bin/sh
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
node - <<'ALETHEIA_JS'
${script}
ALETHEIA_JS
code=$?
if [ "$code" -ne 0 ] && [ -t 0 ]; then printf 'Press Enter to close...'; read -r answer; fi
exit "$code"
`;
for (const ext of ['command', 'sh']) {
  const file = path.join(folder, 'Update-Aletheia.' + ext);
  fs.writeFileSync(file, shell);
  fs.chmodSync(file, 0o755);
}
// Send only the JS suffix to Node. Paths stay quoted, even with spaces or Korean names.
const batch = `@echo off
setlocal
cd /d "%~dp0" || exit /b 1
node -e "const s=require('fs').readFileSync(process.argv[1],'utf8');process.stdout.write(s.slice(s.indexOf('\\n:ALETHEIA_JS')+1).split('\\n').slice(1).join('\\n'))" "%~f0" | node -
if errorlevel 1 (
  pause
  exit /b 1
)
exit /b 0
:ALETHEIA_JS
${script}`;
fs.writeFileSync(path.join(folder, 'Update-Aletheia.cmd'), batch.replace(/\r?\n/g, '\r\n'));
