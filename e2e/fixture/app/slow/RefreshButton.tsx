'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

export const RefreshButton: React.FC = () => {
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
};
