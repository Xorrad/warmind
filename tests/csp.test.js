import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { contentSecurityPolicy } from '../scripts/build-site.js';

describe('contentSecurityPolicy', () => {
    it("allows index.html's import map by the hash browsers compute (line breaks as \\n)", () => {
        const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8');
        const script = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1].replace(/\r\n?/g, '\n');
        const hash = crypto.createHash('sha256').update(script).digest('base64');
        expect(contentSecurityPolicy(html)).toContain(`'sha256-${hash}'`);
    });
});
