// Local signing tool. Publishing a GitHub Release is a separate, explicit action.
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const pub = path.join(__dirname, 'update-key.hex');
const key =
  process.env.ALETHEIA_SIGNING_KEY ||
  path.join(require('node:os').homedir(), '.config', 'aletheia-release', 'signing.pem');
const raw = (k) => Buffer.from(k.export({ format: 'jwk' }).x, 'base64url').toString('hex');
if (process.argv[2] === '--init') {
  if (fs.existsSync(pub)) throw Error('A release public key already exists.');
  const pair = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(key), { recursive: true, mode: 0o700 });
  fs.writeFileSync(key, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    flag: 'wx',
    mode: 0o600,
  });
  fs.writeFileSync(pub, raw(pair.publicKey) + '\n', { flag: 'wx' });
  process.exit(0);
}
const privateKey = crypto.createPrivateKey(fs.readFileSync(key));
if (raw(crypto.createPublicKey(privateKey)) !== fs.readFileSync(pub, 'utf8').trim())
  throw Error('Incorrect release key');
const version = require('../../package.json').version;
const out = path.join(root, 'dist', 'updates');
fs.mkdirSync(out, { recursive: true });
for (const target of ['win32-x64', 'darwin-arm64', 'linux-x64']) {
  const file = path.join(root, '.desktop-build', target, 'app.zip');
  const zip = fs.readFileSync(file);
  const sha256 = crypto.createHash('sha256').update(zip).digest('hex');
  const message = Buffer.from(['aletheia-v1', target, version, sha256].join('\n'));
  const signature = crypto.sign(null, message, privateKey).toString('hex');
  const stem = path.join(out, 'aletheia-' + target);
  fs.writeFileSync(stem + '.zip', zip);
  fs.writeFileSync(stem + '.json', JSON.stringify({ version, target, sha256, signature }) + '\n');
  console.log('Signed', target, version, sha256);
}
