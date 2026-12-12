import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distFile = path.resolve(__dirname, '..', 'dist', 'index.html');
const port = Number(process.env.PORT || 4173);

const server = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(distFile).pipe(res);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`VERDANT Phi-1 dev server running at http://localhost:${port}`);
});
