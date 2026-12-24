/**
 * @fileoverview Helpers ligeros para el arnés local de QA de Sentry (SE-05).
 */

import { canRunDiagnostics, __resetQaCountersOnly } from '../services/sentryService';

export { canRunDiagnostics };

export function resetLogThrottleForQa() {
    if (typeof __resetQaCountersOnly === 'function') {
        __resetQaCountersOnly();
    }
}
