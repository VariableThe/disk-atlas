import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const files = {
  '/index.html':'text/html; charset=utf-8', '/styles.css':'text/css; charset=utf-8',
  '/android-bridge.mjs':'text/javascript; charset=utf-8',
  '/android-shell.mjs':'text/javascript; charset=utf-8',
  '/android-overview.mjs':'text/javascript; charset=utf-8',
  '/android-shared-access.mjs':'text/javascript; charset=utf-8',
  '/app.mjs':'text/javascript; charset=utf-8', '/model.mjs':'text/javascript; charset=utf-8',
  '/wave.mjs':'text/javascript; charset=utf-8', '/wave-layout.mjs':'text/javascript; charset=utf-8', '/atlas.svg':'image/svg+xml',
  '/orbit.mjs':'text/javascript; charset=utf-8', '/orbit-morph.mjs':'text/javascript; charset=utf-8', '/preferences.mjs':'text/javascript; charset=utf-8',
  '/color.mjs':'text/javascript; charset=utf-8', '/accent-picker.mjs':'text/javascript; charset=utf-8',
  '/fonts/space-grotesk-variable.woff2':'font/woff2',
};

export async function preview(port = 4173) {
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      const file = path === '/' ? '/index.html' : path;
      if (!Object.hasOwn(files,file) || request.method !== 'GET') {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200,{
        'Content-Type':files[file],
        'X-Content-Type-Options':'nosniff',
        'Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      });
      response.end(await readFile(new URL('../frontend'+file,import.meta.url)));
    } catch {
      response.end();
    }
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,'127.0.0.1',resolve);
  });
  return server;
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  const server=await preview(Number(process.env.PORT)||4173);
  console.log('Disk Atlas demo: http://127.0.0.1:'+server.address().port+'/?demo=1');
}
