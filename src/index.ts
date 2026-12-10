#!/usr/bin/env node

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createEnrowServer } from './server.js';

function requireEnvKey(): string {
  const key = process.env.ENROW_API_KEY;
  if (!key) throw new Error('ENROW_API_KEY environment variable is required');
  return key;
}

// Fail fast at startup if the key is missing (local/desktop usage).
requireEnvKey();

// The contact card is off unless ENROW_MCP_CARD is "1": over stdio nothing
// says which client is connected, so the one who runs the server opts in. The
// hosted server never reads this variable: there the Enrow API decides, per
// connection (see `keptCardAccess`).
const card = process.env.ENROW_MCP_CARD === '1';

// stdout is the JSON-RPC channel of this transport: the log line of the card
// goes to stderr.
const server = createEnrowServer(requireEnvKey, undefined, undefined, { card, cardLog: (line) => console.error(line) });
const transport = new StdioServerTransport();
await server.connect(transport);
