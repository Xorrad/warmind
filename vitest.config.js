/**
 * Vitest config: the browser code imports the engine at /engine/... (the
 * URL the site serves it at); in tests, that is the engine/ folder.
 */

import { fileURLToPath } from 'node:url';

export default {
    // Generating a map with its rivers and roads takes about a second, and
    // the test files run side by side: more than the default 5 s for tests
    // that make several
    test: { testTimeout: 20000 },
    resolve: {
        alias: [{ find: /^\/engine\//, replacement: fileURLToPath(new URL('./engine/', import.meta.url)) }],
    },
};
