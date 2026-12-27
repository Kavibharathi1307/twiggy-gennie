import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from './server/dist/app.js';

const app = createApp();
const srv = app.listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const port = srv.address().port;
const base = `http://127.0.0.1:${port}`;
const tokenRes = await fetch(base + '/api/eval/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru' }),
});
const { token } = await tokenRes.json();
const transport = new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
  requestInit: { headers: { Authorization: 'Bearer ' + token } },
});
const client = new Client({ name: 'schema-check', version: '1.0.0' });
await client.connect(transport);
const { tools } = await client.listTools();
console.log(JSON.stringify(tools.map((t) => ({ name: t.name, inputSchema: t.inputSchema })), null, 2));
await transport.close();
srv.closeAllConnections?.();
srv.close();
await new Promise((r) => setTimeout(r, 100));
