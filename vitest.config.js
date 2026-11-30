/**
 * Vitest config: the browser code imports the engine at /engine/... (the
 * URL the site serves it at); in tests, that is the engine/ folder.
 */

import { fileURLToPath } from 'node:url';

export default {
    resolve: {
        alias: [{ find: /^\/engine\//, replacement: fileURLToPath(new URL('./engine/', import.meta.url)) }],
    },
};
