'use client';

import type { ReactNode } from 'react';
import { NavigationProgress } from 'vinext-progress';

export function FixtureProgress(): ReactNode {
  return (
    // Short in-flight budget so the hung-navigation E2E test completes quickly.
    <NavigationProgress
      inFlightTimeoutMs={3000}
      trackRouterRefreshes={!(globalThis as { ignoresRefreshes?: boolean }).ignoresRefreshes}
    />
  );
}
