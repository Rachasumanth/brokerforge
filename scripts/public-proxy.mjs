import http from 'node:http';
import net from 'node:net';

const PROXY_PORT = Number(process.env.PUBLIC_PROXY_PORT || 8080);
const WEB_PORT = Number(process.env.WEB_PORT || 3000);
const API_PORT = Number(process.env.API_PORT || 4000);
const HOST = process.env.PUBLIC_PROXY_HOST || '127.0.0.1';

function isApiPath(url = '/') {
  const pathname = url.split('?')[0];
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/health' ||
    pathname === '/openapi.json' ||
    pathname === '/docs' ||
    pathname.startsWith('/docs/')
  );
}

const server = http.createServer((req, res) => {
  const targetPort = isApiPath(req.url) ? API_PORT : WEB_PORT;
  const headers = {
    ...req.headers,
    'x-forwarded-host': req.headers.host || `${HOST}:${PROXY_PORT}`,
    'x-forwarded-proto': String(req.headers['x-forwarded-proto'] || 'http'),
  };

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: targetPort,
      path: req.url,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    }
  );

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
    }
    res.end(
      JSON.stringify({
        error: 'BAD_GATEWAY',
        message: `Upstream port ${targetPort} unavailable: ${err.message}`,
      })
    );
  });

  req.pipe(proxyReq, { end: true });
});

server.on('upgrade', (req, socket, head) => {
  const targetPort = isApiPath(req.url) ? API_PORT : WEB_PORT;
  const upstream = net.connect(targetPort, '127.0.0.1', () => {
    const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      headerLines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    }
    upstream.write(`${headerLines.join('\r\n')}\r\n\r\n`);
    if (head.length > 0) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });

  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.listen(PROXY_PORT, '0.0.0.0', () => {
  console.log(
    `[brokerforge-proxy] Listening on http://0.0.0.0:${PROXY_PORT} -> API :${API_PORT} (/api/*, /health, /docs) | Web :${WEB_PORT} (/*)`
  );
});
