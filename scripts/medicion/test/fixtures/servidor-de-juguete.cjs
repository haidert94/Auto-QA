'use strict';
// Servidor mínimo para probar startVariant/stopVariant sin la app objetivo.
// Args: <puerto> <msDeRetardoAntesDeEscuchar>
const http = require('node:http');
const port = Number(process.argv[2]);
const delay = Number(process.argv[3] || 0);
const server = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
setTimeout(() => server.listen(port, '127.0.0.1'), delay);
