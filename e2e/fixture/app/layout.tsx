import type { ReactNode } from 'react';

import { FixtureProgress } from './FixtureProgress';
import { HydrationMarker } from './HydrationMarker';

export default function RootLayout({ children }: { children: ReactNode }): ReactNode {
  return (
    <html lang="en">
      <body>
        <FixtureProgress />
        <HydrationMarker />
        {children}
      </body>
    </html>
  );
}
