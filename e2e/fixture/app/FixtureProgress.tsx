'use client';

import { NavigationProgress } from 'vinext-progress';

export const FixtureProgress: React.FC = () => {
  return (
    // Short in-flight budget so the hung-navigation E2E test completes quickly.
    <NavigationProgress
      inFlightTimeoutMs={3000}
      trackRouterRefreshes={!(globalThis as { ignoresRefreshes?: boolean }).ignoresRefreshes}
    />
  );
};
