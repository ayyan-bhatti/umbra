// Vercel entry point: the same API as server/index.js, as one serverless function. Static files come from public/.
import { createServer } from '../server/http.js';
import { routes } from '../server/index.js';

const server = createServer({ routes, mounts: {} });
export default (req, res) => server.emit('request', req, res);
