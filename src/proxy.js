// Proxy string <-> Chromium proxyRules. Chromium cannot carry credentials in
// proxyRules, so they are peeled out and handed to the app 'login' handler.
function parseProxy(raw) {
  const s = String(raw || '').trim();
  if (!s) return { rules: '', username: '', password: '' };
  let u;
  try {
    u = new URL(/^[a-z0-9]+:\/\//i.test(s) ? s : 'http://' + s);
  } catch {
    return { rules: '', username: '', password: '', error: 'bad format' };
  }
  const proto =
    u.protocol === 'socks5:' || u.protocol === 'socks:' ? 'socks5'
    : u.protocol === 'https:' ? 'https'
    : 'http';
  const port = u.port || (proto === 'socks5' ? '1080' : '80');
  return {
    rules: `${proto}://${u.hostname}:${port}`,
    username: decodeURIComponent(u.username || ''),
    password: decodeURIComponent(u.password || ''),
  };
}

function maskProxy(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(/^[a-z0-9]+:\/\//i.test(s) ? s : 'http://' + s);
    if (!u.username && !u.password) return s;
    u.password = '****';
    return u.toString().replace(/\/$/, '');
  } catch {
    return s;
  }
}

module.exports = { parseProxy, maskProxy };
