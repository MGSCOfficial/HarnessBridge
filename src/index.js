import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerAllTools } from './tools.js';

const server = new McpServer({
  name: 'harnessbridge-mcp',
  version: '1.0.0'
});

registerAllTools(server);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[HarnessBridge MCP Fatal Error]:', err);
  process.exit(1);
});
