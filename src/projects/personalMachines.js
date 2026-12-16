// Display information belongs to a personal connection, never to a project
// or report body. Its ID and address come from the authenticated connection.
const os = require('node:os');
const crypto = require('node:crypto');
const db = require('../db');
const net = require('./transport');
const platforms = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
const find = db.prepare('SELECT hostname,os FROM personal_machines WHERE device=?');
const save = db.prepare(
  'INSERT INTO personal_machines(device,hostname,os) VALUES (?,?,?) ON CONFLICT(device) DO UPDATE SET hostname=excluded.hostname,os=excluded.os WHERE hostname<>excluded.hostname OR os<>excluded.os'
);

function local() {
  const platform = os.platform();
  return {
    hostname: os.hostname().trim().slice(0, 128),
    os:
      platform === 'linux' && /ubuntu/i.test(os.version())
        ? 'Ubuntu'
        : platforms[platform] || '기타',
  };
}
function remember(id, machine) {
  // Missing or malformed optional fields must not break pairing with 0.2.19.
  if (
    !machine ||
    typeof machine.hostname !== 'string' ||
    machine.hostname.length > 128 ||
    !/^[\p{L}\p{M}\p{N}._ -]+$/u.test(machine.hostname) ||
    !['Windows', 'macOS', 'Ubuntu', 'Linux', '기타'].includes(machine.os)
  )
    return;
  save.run(id, machine.hostname.trim(), machine.os);
}
function describe(pub, ip, machine) {
  const id = crypto
    .createHash('sha256')
    .update('aletheia/machine/' + pub)
    .digest('hex')
    .slice(0, 10)
    .toUpperCase();
  return { id, ip, ...machine };
}
function self() {
  return describe(require('./devices').keys().pub, net.addresses().join(', '), local());
}
function peer(d) {
  return describe(d.public_key, d.ip, find.get(d.id));
}
module.exports = { local, remember, self, peer, lookup: (id) => find.get(id) };
