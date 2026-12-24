'use client';

import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { useTransition } from 'react';

export function RefreshButton(): ReactNode {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  return (
    <button
      data-testid="refresh"
      disabled={isPending}
      onClick={() => {
        startTransition(() => {
          router.refresh();
        });
      }}
      type="button"
    >
      router.refresh this page
    </button>
  );
}
