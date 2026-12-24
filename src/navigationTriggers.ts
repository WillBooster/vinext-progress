import {
  claimNavigationProgress,
  finishNavigationProgress,
  finishRouterOperation,
  getProgressStartCount,
  markNavigationInFlight,
  startProgress,
} from './progressStore.js';

/**
 * Start the bar when a same-origin, different-URL link is clicked.
 * This mirrors what the router itself will accept as a client-side navigation,
 * so external links, downloads, `target=_blank`, modified clicks, and
 * hash-only / same-URL clicks never trigger the bar.
 */
export function handleDocumentClick(event: MouseEvent): void {
  if (waitForRouterOperation && event.defaultPrevented) return;
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const target = event.target instanceof Element ? event.target : undefined;
  const anchor = target?.closest('a');
  if (!(anchor instanceof HTMLAnchorElement)) return;
  if (anchor.hasAttribute('download')) return;
  // Case-sensitive on purpose: vinext's own `<Link>` skips client-side navigation unless
  // `target === '_self'` exactly, so `target="_SELF"` becomes a full page load. Accepting it here
  // would show the bar for a navigation the router never performs.
  if (anchor.target && anchor.target !== '_self') return;
  const rawHref = anchor.getAttribute('href');
  if (!rawHref || rawHref.startsWith('#')) return;
  maybeStartForInteraction(event, anchor.href);
}

/**
 * Start the bar for GET form navigations (notably vinext's `next/form`, which
 * calls `navigateClientSide` directly and so bypasses both the click listener
 * and the router patch). Server-action forms are skipped: vinext renders them
 * with `method="POST"` (and stamps `formMethod="POST"` on submit buttons that
 * carry a `formAction`), so the GET check excludes them; the `action` check
 * additionally skips plain forms with no URL to navigate to.
 * The destination is predicted the same way vinext's
 * `createFormSubmitDestinationUrl` builds it — drop the action URL's own
 * search, then append the submitted fields — so in-page search forms
 * (action = current pathname) start the bar too, while true no-op submits
 * still hit the same-URL skip.
 */
export function handleDocumentSubmit(event: SubmitEvent): void {
  if (waitForRouterOperation && event.defaultPrevented) return;
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  const submitter = event.submitter;
  const target = submitter?.getAttribute('formtarget') ?? form.getAttribute('target');
  // Case-sensitive for the same reason as the anchor target above: vinext's `<Form>` disables its
  // own navigation for any target other than exactly `_self`.
  if (target && target !== '_self') return;
  const method = (submitter?.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get').toLowerCase();
  if (method !== 'get') return;
  const action = submitter?.getAttribute('formaction') ?? form.getAttribute('action');
  // An empty string is a valid action (vinext resolves it against the current
  // URL); only a missing attribute means "not a URL-navigating form".
  if (action === null) return;
  let url: URL;
  try {
    url = new URL(action, globalThis.location.href);
  } catch {
    return;
  }
  url.search = '';
  const formData = buildFormData(form, submitter);
  for (const [key, value] of formData.entries()) {
    // File entries contribute their file name, mirroring vinext's behavior.
    url.searchParams.append(key, typeof value === 'string' ? value : (value as unknown as File).name);
  }
  maybeStartForInteraction(event, url.href);
}

/**
 * Mirrors vinext's own `buildFormData`: some browsers implement `FormData(form)` but reject the
 * newer submitter argument, and vinext falls back to appending the enabled named submitter by hand.
 */
function buildFormData(form: HTMLFormElement, submitter: HTMLElement | null): FormData {
  if (!submitter) return new FormData(form);
  try {
    return new FormData(form, submitter);
  } catch {
    const formData = new FormData(form);
    const button = submitter as HTMLButtonElement;
    if (!button.disabled && button.name) formData.append(button.name, button.value);
    return formData;
  }
}

interface AppRouterLike {
  push: (...args: unknown[]) => unknown;
  replace: (...args: unknown[]) => unknown;
}

const patchedRouters = new WeakSet<object>();
let routerTrackingEnabled = true;
let routerReportedTrackingEnabled = true;
let refreshTrackingEnabled = true;

export function setRouterTracking(enabled: boolean): void {
  routerTrackingEnabled = enabled;
}

export function setRouterReportedTracking(enabled: boolean): void {
  routerReportedTrackingEnabled = enabled;
}

export function setRouterRefreshTracking(enabled: boolean): void {
  refreshTrackingEnabled = enabled;
  if (!enabled) observeRouterFunctions();
}

/**
 * Wrap `router.push` / `router.replace` on vinext's public App Router
 * singleton so programmatic navigations also start the bar. vinext exposes
 * `appRouterInstance` from its `next/navigation` shim; on plain Next.js the
 * export is absent and this becomes a no-op (link clicks still work).
 *
 * Must run at module-evaluation time (before hydration): vinext's
 * `useRouter()` spread-copies the singleton's methods during render and
 * memoizes the copy, so a patch installed in an effect would never be seen by
 * components that rendered first.
 */
export function patchAppRouter(navigationModule: unknown): void {
  patchRouterObject((navigationModule as { appRouterInstance?: AppRouterLike }).appRouterInstance);
  // Vite may create a second copy of the navigation shim (pre-bundled for app
  // code vs. raw for this library), so also patch the live singleton that
  // vinext's browser entry installs on `window.next.router` before hydration.
  patchRouterObject((globalThis as { next?: { router?: AppRouterLike } }).next?.router);
}

const routerMethods = ['push', 'replace'] as const;

/**
 * Whether `router[method] = ...` can be assigned without throwing: an own data property must be
 * writable, and an inherited one must be writable too (strict-mode assignment throws over an
 * inherited read-only method even on an extensible object) with the object accepting a new own
 * property. An accessor never has `writable: true`, so it is conservatively treated as
 * non-replaceable.
 */
function isMethodReplaceable(router: object, method: string): boolean {
  for (let object: object | null = router; object !== null; object = Object.getPrototypeOf(object)) {
    const descriptor = Object.getOwnPropertyDescriptor(object, method);
    if (!descriptor) continue;
    if (descriptor.writable !== true) return false;
    return object === router || Object.isExtensible(router);
  }
  return Object.isExtensible(router);
}

function patchRouterObject(router: AppRouterLike | undefined): void {
  if (!router || typeof router.push !== 'function' || typeof router.replace !== 'function') return;
  // Assigning to a frozen, sealed, or read-only method throws, and this runs while the module is
  // evaluated, so the throw would crash the host app on import. Both methods are checked up front so a
  // rejected router is never left half-patched. Skipping only costs the bar its start signal for
  // programmatic navigations; link clicks, form submissions, and the commit watcher still work.
  if (!routerMethods.every((method) => isMethodReplaceable(router, method))) return;
  if (patchedRouters.has(router)) return;
  patchedRouters.add(router);
  for (const method of routerMethods) {
    const original = router[method].bind(router);
    // Forward all arguments and the return value so the wrapper preserves the
    // full contract even when window.next.router is a Pages Router instance
    // (push(url, as, options) returning Promise<boolean>).
    router[method] = (...args) => {
      const [href] = args;
      if (routerTrackingEnabled && typeof href === 'string') maybeStartForHref(href);
      return original(...args);
    };
  }
}

type RouterNavigate = (...args: unknown[]) => unknown;

const observedRouterMethods = new WeakSet<RouterNavigate>();
let waitForRouterOperation = false;
let isNextReportOfRefreshedPage = false;
interface RouterOperation {
  token: symbol;
  discarded: boolean;
  hasCommittedPath: boolean;
  canBeRestoredOver: boolean;
}

let activeOperation: RouterOperation | undefined;

export function configureRouterOperationTracking(enabled: boolean): void {
  waitForRouterOperation = false;
  if (!enabled || !observeRouterFunctions()) return;
  watchSnapshotRestores();
  waitForRouterOperation = watchingRestores;
}

/** @returns whether both functions are observed */
function observeRouterFunctions(): boolean {
  const runtime = (globalThis as Record<symbol, unknown>)[Symbol.for('vinext.navigationRuntime')] as
    | { functions?: { navigate?: RouterNavigate; discardPendingNavigation?: RouterNavigate } }
    | undefined;
  const functions = runtime?.functions;
  if (!functions) return false;
  for (const name of ['navigate', 'discardPendingNavigation'] as const) {
    const original = functions[name];
    if (typeof original !== 'function') return false;
    if (observedRouterMethods.has(original)) continue;
    if (!isMethodReplaceable(functions, name)) return false;
    const wrapper = name === 'navigate' ? observeRouterNavigate(original) : observeRouterDiscard(original);
    functions[name] = wrapper;
    observedRouterMethods.add(wrapper);
  }
  return true;
}

let watchingRestores = false;

// A synchronous history snapshot restore bypasses navigate and discard. vinext
// publishes null here during popstate even when a shared prefetch stays alive.
function watchSnapshotRestores(): void {
  if (watchingRestores) return;
  const key = '__VINEXT_RSC_PENDING__';
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  if (descriptor ? !descriptor.configurable || !descriptor.writable : !Object.isExtensible(globalThis)) return;
  let pending: unknown = descriptor?.value;
  Object.defineProperty(globalThis, key, {
    configurable: true,
    enumerable: descriptor?.enumerable ?? true,
    get: () => pending,
    set: (value: unknown) => {
      if (value === null && activeOperation?.canBeRestoredOver) void finishSnapshotRestore(activeOperation, pending);
      pending = value;
    },
  });
  watchingRestores = true;
}

async function finishSnapshotRestore(operation: RouterOperation, previousTraversal: unknown): Promise<void> {
  if (previousTraversal instanceof Promise) {
    // vinext also clears the slot in a traversal's finally handler. An already
    // settled promise wins this race even if tracking began after that handler
    // was registered. A still-pending traversal was superseded by a restore.
    const pending = Symbol();
    try {
      if ((await Promise.race([previousTraversal, pending])) !== pending) return;
    } catch {
      return;
    }
  }
  discardOperation(operation);
}

function observeRouterDiscard(original: RouterNavigate): RouterNavigate {
  return function (this: unknown, ...args) {
    const operation = activeOperation;
    const result = original.apply(this, args);
    if (operation && !operation.hasCommittedPath) discardOperation(operation);
    return result;
  };
}

function observeRouterNavigate(original: RouterNavigate): RouterNavigate {
  return function (this: unknown, ...args) {
    // vinext passes the navigation kind third. The superseded operation reports no pending path after
    // this call. A refresh fetches the page being shown and reports a path again only to follow a
    // redirect, which is a navigation to another page.
    const isRefresh = args[2] === 'refresh';
    isNextReportOfRefreshedPage = isRefresh;
    if (!waitForRouterOperation) return original.apply(this, args);
    const operation = { token: Symbol(), discarded: false, hasCommittedPath: false, canBeRestoredOver: false };
    // vinext publishes a synchronous snapshot restore after mounting the restored
    // tree. A navigation started in its layout effects belongs to the new tree.
    queueMicrotask(() => {
      operation.canBeRestoredOver = true;
    });
    const isIgnored = isRefresh && !refreshTrackingEnabled;
    if (!isIgnored) claimNavigationProgress(operation.token);
    // The replaced operation's promise can outlast the refresh, e.g. while it awaits a shared prefetch or
    // the rest of a streamed page. Until the refresh is done, that page can still be the one on screen.
    const replacedOperation = isIgnored ? activeOperation : undefined;
    activeOperation = operation;
    const settle = (): void => {
      if (activeOperation === operation) activeOperation = undefined;
      finishRouterOperation(operation.token);
      if (replacedOperation) finishRouterOperation(replacedOperation.token);
    };
    let result: unknown;
    try {
      result = original.apply(this, args);
    } finally {
      if (result instanceof Promise) void result.then(settle, settle);
      else settle();
    }
    return result;
  };
}

function discardOperation(operation: RouterOperation): void {
  operation.discarded = true;
  finishRouterOperation(operation.token);
}

interface ClientNavigationStateLike {
  pendingPathname?: string | null;
}

/**
 * Start the bar whenever the router itself reports an in-flight navigation and
 * finish it whenever a navigation settles. Starting here covers navigations
 * that have no interaction-time signal — back/forward traversals, server
 * action redirects, `router.refresh()` — and finishing here covers commits
 * whose URL equals the starting URL (e.g. a server-side `redirect()` back to
 * the current page), where `usePathname`/`useSearchParams` never change and
 * the commit watcher alone would leave the bar running until the stall timeout.
 *
 * vinext stores its navigation state on a window-global object (shared across
 * duplicated module copies, and created eagerly when its `next/navigation`
 * shim evaluates — which this library's own import guarantees happens before
 * this runs). A same-URL history write can discard a fetch without clearing
 * `pendingPathname`. A discarded operation can still await a shared prefetch,
 * so unbounded waits observe the discard hook as well as the operation promise.
 * If vinext ever removes this internal, the accessor is simply never installed
 * and the interaction listeners + commit watcher + stall timeout still apply.
 */
export function watchNavigationSettlement(): void {
  const state = (globalThis as Record<symbol, unknown>)[Symbol.for('vinext.clientNavigationState')] as
    | ClientNavigationStateLike
    | undefined;
  if (!state) return;
  const descriptor = Object.getOwnPropertyDescriptor(state, 'pendingPathname');
  // `writable` also excludes an accessor (already installed); `configurable` keeps a future vinext that
  // seals this property from turning `defineProperty` into a TypeError that would crash the host app,
  // since not installing the accessor degrades gracefully as described above.
  if (!descriptor || !descriptor.writable || !descriptor.configurable) return;
  // oxlint-disable-next-line unicorn/no-null -- vinext's internal state uses null for "no pending navigation"
  let pendingPathname = state.pendingPathname ?? null;
  let isPendingRefreshIgnored = false;
  Object.defineProperty(state, 'pendingPathname', {
    configurable: true,
    enumerable: true,
    get: () => pendingPathname,
    set: (value: string | null) => {
      const previous = pendingPathname;
      pendingPathname = value;
      // Only a non-null → null transition is a settlement: vinext also writes
      // null over null on idle commits (external history.pushState/replaceState,
      // hash-only commits), which must not finish a manually started bar or one
      // started in the gap before setPendingPathname runs.
      // Deferred so the store update never runs inside React's render/commit,
      // where vinext may assign this property. Re-checked at flush time so a
      // navigation that starts before the microtask runs is not finished early.
      if (value === null && previous !== null) {
        // finishNavigationProgress (not finishProgress): a bar the app claimed
        // via a manual start() — even one taking over this very navigation —
        // must survive the settlement, matching the commit watcher.
        markOperationCommitted();
        queueMicrotask(() => {
          if (pendingPathname === null) finishNavigationProgress();
        });
      } else if (value !== null) {
        // With router-reported starts disabled, only a bar already active when
        // this signal is handled can acquire the in-flight budget.
        // Decided at each report, as a later operation can begin before the microtask runs. The
        // microtask goes by the latest report, which replaces an earlier one still waiting for its own.
        isPendingRefreshIgnored = isNextReportOfRefreshedPage && !refreshTrackingEnabled;
        isNextReportOfRefreshedPage = false;
        queueMicrotask(() => {
          if (pendingPathname === null || isPendingRefreshIgnored) return;
          promoteNavigationProgress();
        });
      }
    },
  });
}

// A redirect may set another pending path after a shell commit. vinext keeps
// that operation across history writes until its promise settles.
function markOperationCommitted(): void {
  if (activeOperation) activeOperation.hasCommittedPath = true;
}

function promoteNavigationProgress(): void {
  const operation = waitForRouterOperation ? activeOperation : undefined;
  if (operation?.discarded) return;
  if (routerReportedTrackingEnabled) startProgress();
  markNavigationInFlight(operation?.token);
}

function maybeStartForInteraction(event: Event, href: string): void {
  if (!waitForRouterOperation) {
    maybeStartForHref(href);
    return;
  }
  const startCount = getProgressStartCount();
  // Browsers can run microtasks between event listeners. A later task sees
  // cancellations from listeners on window as well as those on document.
  setTimeout(() => {
    if (!event.defaultPrevented && getProgressStartCount() === startCount) maybeStartForHref(href);
  }, 0);
}

function maybeStartForHref(href: string): void {
  let url: URL;
  try {
    url = new URL(href, globalThis.location.href);
  } catch {
    return;
  }
  if (url.origin !== globalThis.location.origin || !url.protocol.startsWith('http')) return;
  // Same pathname + search may be a hash-only change or a click the router turns
  // into a no-op — neither produces a URL commit, so starting here would stall.
  // A same-URL navigation the router really performs (it does refetch) is still
  // covered: the settlement watcher starts the bar once the router reports it.
  if (url.pathname === globalThis.location.pathname && url.search === globalThis.location.search) return;
  startProgress();
}
