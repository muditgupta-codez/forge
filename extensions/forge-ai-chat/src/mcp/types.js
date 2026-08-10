/**
 * @typedef {Object} McpServerConfig
 * @property {string} name - Display name for the server
 * @property {'stdio'|'http'} transport - Transport type
 * @property {string} [command] - Command to start the server (stdio transport)
 * @property {string[]} [args] - Command arguments (stdio transport)
 * @property {string} [url] - Server URL (http transport)
 * @property {boolean} [enabled] - Whether to auto-connect on startup
 */

/**
 * @typedef {Object} McpToolDefinition
 * @property {string} name - Tool name (may include server prefix)
 * @property {string} description - Tool description
 * @property {Object} inputSchema - JSON Schema for tool parameters
 * @property {string} serverName - Source server name
 */

/**
 * @typedef {Object} McpServerStatus
 * @property {string} name - Server name
 * @property {string} transport - Transport type
 * @property {'connected'|'disconnected'|'error'} status - Connection status
 * @property {number} [toolCount] - Number of tools available
 * @property {string} [error] - Error message if status is 'error'
 * @property {number} [connectedAt] - Timestamp when connected
 */

module.exports = {};
