/**
 * @file Tests run in English, whatever the language of the computer
 * running them (the interface picks the browser's, here Node's).
 */

import { setLanguage } from '../../client/js/i18n.js';

setLanguage('en', { reload: false });
