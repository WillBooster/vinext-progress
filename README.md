# vinext-progress

[![Test](https://github.com/WillBooster/vinext-progress/actions/workflows/test.yml/badge.svg)](https://github.com/WillBooster/vinext-progress/actions/workflows/test.yml)
[![semantic-release](https://img.shields.io/badge/%20%20%F0%9F%93%A6%F0%9F%9A%80-semantic--release-e10079.svg)](https://github.com/semantic-release/semantic-release)
[![wbfy](https://img.shields.io/badge/wbfy-22.13.0-1e90ff.svg)](https://github.com/WillBooster/shared/tree/main/packages/wbfy)

Framework-native navigation progress bar for [vinext](https://github.com/cloudflare/vinext). Detects route transitions through the router itself — no history monkey-patching, no stuck bars, ~2 kB gzipped, accessible by default.

> This is an independent community package by [WillBooster Inc.](https://willbooster.com) and is not affiliated with or endorsed by Cloudflare or the vinext project.

## Why not nextjs-toploader / holy-loader?

Existing top loaders finish the bar by monkey-patching `window.history.pushState`. vinext's App Router deliberately bypasses external history patches (it commits URLs through a captured native `pushState` to avoid spurious re-renders), so those loaders start the bar but never finish it — the bar trickles forever.

vinext-progress takes the opposite approach:

- **URL commits** — The component observes committed path and query changes through `usePathname()` and `useSearchParams()`. These hooks cover links, programmatic navigation, redirects, server actions, and back/forward.
- **Start** — a document-level click listener that mirrors the router's own link-acceptance rules (same-origin, not `target=_blank`, not `download`, not modified clicks, not hash-only), a submit listener for GET form navigations (`next/form`), plus a wrapper around vinext's public `appRouterInstance` so programmatic `router.push`/`router.replace` also show the bar. On vinext, any navigation the router itself reports as in-flight also starts the bar — covering back/forward traversals that refetch, server-action redirects, `router.refresh()`, and same-URL navigations (which vinext really does refetch). Disable with `trackRouterReportedNavigations={false}`. To leave out only `router.refresh()`, set `trackRouterRefreshes={false}`.
- **Finite timeouts** — A provisional start uses `stallTimeoutMs`. Once vinext reports a pending route, an active bar switches to `inFlightTimeoutMs` (30 seconds by default). A URL commit or pending-path reset finishes the bar, including when a redirect returns to the current URL. The timeout clears it when neither signal arrives.
- **Waiting for slow routes** — With router-reported tracking enabled (the default), set `inFlightTimeoutMs={Infinity}` to follow vinext's operation through settlement. The indicator can stay visible after a URL commit or pending-path reset while a streamed destination is still loading. Its discard hook also clears progress immediately when a history write discards the navigation while a shared prefetch continues. A hung operation can remain visible indefinitely. If the operation, its discard hook, or history snapshot restores cannot be observed, confirmed progress follows the finite lifecycle above with the default 30-second timeout. With `trackRouterReportedNavigations={false}`, `Infinity` likewise uses that finite in-flight timeout, and an interaction that starts after the pending signal keeps its stall timeout.

Additional properties:

- ~2 kB gzipped (~5 kB minified), zero dependencies, no nprogress.
- No CSS injection at all (inline styles only) — no `<style>` tags or runtime stylesheets. Note: a strict nonce/hash-based CSP blocks inline style _attributes_, so the bar needs `style-src 'unsafe-inline'` (or `'unsafe-hashes'` with the style hashes) to be visible.
- `role="progressbar"` with live `aria-valuenow`; respects `prefers-reduced-motion`.
- ESM-only with proper `use client` directives — no CJS interop hacks under Vite/Rolldown.

## Usage

Add the component once to your root layout:

```tsx
// app/layout.tsx
import { NavigationProgress } from 'vinext-progress';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <NavigationProgress color="var(--your-brand-color)" />
        {children}
      </body>
    </html>
  );
}
```

### Props

| Prop                             | Default             | Description                                                                                                                                                                                                  |
| -------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `color`                          | `#29d`              | Bar color (any CSS color, including `var(...)`)                                                                                                                                                              |
| `height`                         | `3`                 | Bar height in px                                                                                                                                                                                             |
| `zIndex`                         | `1600`              | Stacking order                                                                                                                                                                                               |
| `ariaLabel`                      | `'Page navigation'` | Accessible name                                                                                                                                                                                              |
| `trackLinkClicks`                | `true`              | Start at click time on same-origin link clicks¹                                                                                                                                                              |
| `trackFormSubmits`               | `true`              | Start at submit time on same-origin GET form submissions (`next/form`)¹                                                                                                                                      |
| `trackRouterCalls`               | `true`              | Start at call time on `router.push`/`replace` (vinext only; no-op on plain Next)¹                                                                                                                            |
| `trackRouterReportedNavigations` | `true`              | Start whenever vinext reports an in-flight navigation (back/forward, server-action redirects, `router.refresh()`)                                                                                            |
| `trackRouterRefreshes`           | `true`              | Start on `router.refresh()`. Set to `false` when a page refreshes itself, e.g. on a timer; every other navigation still starts the bar                                                                       |
| `minimum`                        | `0.08`              | Initial progress value                                                                                                                                                                                       |
| `maximum`                        | `0.994`             | Trickle upper bound                                                                                                                                                                                          |
| `trickleSpeed`                   | `200`               | ms between trickle increments                                                                                                                                                                                |
| `speed`                          | `200`               | CSS transition duration (ms)                                                                                                                                                                                 |
| `stallTimeoutMs`                 | `10000`             | Auto-finish timeout for starts with no observed navigation (ms)                                                                                                                                              |
| `inFlightTimeoutMs`              | `30000`             | Timeout for a confirmed navigation (ms). `Infinity` waits for settlement when router-reported tracking can observe vinext's operation, discards, and history restores. Otherwise it uses the finite default. |

¹ These three props only remove the _early_, interaction-time start signal. On vinext the resulting navigation is still reported by the router and starts the bar unless `trackRouterReportedNavigations` is also `false`; set all four to `false` for fully manual control.

### Manual control

```tsx
'use client';
import { useNavigationProgress } from 'vinext-progress';

const progress = useNavigationProgress();
progress.start();
progress.set(0.5);
progress.finish();
```

A manually started bar is not subject to the automatic stall/in-flight timeouts — it trickles until you call `finish()` (or `reset()`), so long-running work is never cut off. Exception: a navigation that starts while the manual bar is showing takes the bar over and finishes it when the navigation commits or settles. `isActive()` is a point-in-time read, not reactive state.

## Known limitations

- With finite timeouts or without the vinext operation hooks, the document listeners can briefly start the bar for a click or GET form submission canceled with `preventDefault()`. The stall timeout clears it. In these configurations, `trackLinkClicks={false}` or `trackFormSubmits={false}` disables the corresponding early signal for all links or forms. With the hooks active and `inFlightTimeoutMs={Infinity}`, an intercepted interaction shows progress only when vinext reports a navigation. A handler that loads a document directly after canceling the event must provide its own feedback.
- With a `basePath`, programmatic same-URL detection may start the bar unnecessarily; the settlement watcher, commit watcher, or stall timeout clears it.
- Same-URL navigations the router actually performs (a `<Link>` to the current URL, a same-destination GET form submit) briefly show the bar: vinext refetches the page, the router reports the navigation, and the settlement watcher starts and then finishes the bar.
- `trackRouterRefreshes={false}` needs vinext's navigation function to tell a refresh from other navigations. If a vinext version does not expose it, refreshes start the bar.

## Development

```sh
bun install
bun run build              # tsc → dist/
bun run test               # unit (bun test) + e2e (Playwright against a real vinext app in e2e/fixture)
bun test test/unit/        # unit tests only
bun run test test/e2e/     # e2e tests only
```

## License

[Apache License 2.0](LICENSE) © WillBooster Inc.
