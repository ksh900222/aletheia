// A local Host header is not evidence of ownership. Use the direct TCP peer
// for that decision, independently of the hostname supplied by the browser.
const ip = (address) => address?.replace(/^::ffff:/, '');
function localClient(req) {
  const client = ip(req.socket.remoteAddress);
  return (
    client === '127.0.0.1' || client === '::1' || (!!client && client === ip(req.socket.localAddress))
  );
}
function localHost(req) {
  const port = req.socket.localPort;
  const address = ip(req.socket.localAddress);
  const allowed = [address, '127.0.0.1', 'localhost', '[::1]'];
  return allowed.some(
    (a) => req.headers.host === a + ':' + port || (port === 80 && req.headers.host === a)
  );
}
module.exports = { localClient, localHost };
