// Copies the browser's shared modules into public/, for hosts that serve static files without our server.
import { cp } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const copy = (from, to) => cp(path.join(root, from), path.join(root, 'public', to), { recursive: true });
const three = ['build/three.module.js', 'build/three.core.js', 'examples/jsm/controls/MapControls.js', 'examples/jsm/controls/OrbitControls.js', 'examples/jsm/utils/BufferGeometryUtils.js'];

await copy('engine', 'engine');
for (const f of three) await copy(`node_modules/three/${f}`, `vendor/three/${f}`);
