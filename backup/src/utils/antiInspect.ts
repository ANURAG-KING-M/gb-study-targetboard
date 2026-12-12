// Client-side source protection & desktop DevTools guard.
// Safely avoids false positives inside embedded preview frames and mobile virtual keyboards.

let devToolsBlocked = false;
let initialized = false;
const listeners = new Set<() => void>();

export function isInspectionBlocked(): boolean {
  return devToolsBlocked;
}

export function onInspectionBlocked(cb: () => void): () => void {
  listeners.add(cb);
  if (devToolsBlocked) {
    cb();
  }
  return () => {
    listeners.delete(cb);
  };
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || target.isContentEditable;
}

function isDesktopStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.self !== window.top) return false;
  } catch {
    return false;
  }
  const hasFinePointer = window.matchMedia?.('(pointer: fine)').matches ?? false;
  return hasFinePointer && window.innerWidth >= 768;
}

function hasDevToolsDimensionGap(): boolean {
  if (!isDesktopStandalone()) return false;
  const widthDiff = Math.abs(window.outerWidth - window.innerWidth);
  const heightDiff = Math.abs(window.outerHeight - window.innerHeight);
  return widthDiff > 175 || heightDiff > 175;
}

function triggerInspectionLock(): void {
  if (devToolsBlocked) return;
  devToolsBlocked = true;

  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // ignore
    }
  }

  // Navigate back cleanly if browser history exists; otherwise blank the view via React state
  try {
    if (window.history.length > 1) {
      window.history.back();
    }
  } catch {
    // ignore
  }
}

function installNetworkGuards(): void {
  if (typeof window === 'undefined') return;

  try {
    const originalFetch = window.fetch.bind(window);
    const guardedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input?.url || '';

      const isApiCall = urlStr.startsWith('/api/') || urlStr.includes('/api/');
      if (isApiCall && (devToolsBlocked || hasDevToolsDimensionGap())) {
        if (hasDevToolsDimensionGap()) {
          triggerInspectionLock();
        }
        return Promise.reject(new Error('Network inspection restricted'));
      }
      return originalFetch(input, init);
    };

    const desc =
      Object.getOwnPropertyDescriptor(window, 'fetch') ||
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(window), 'fetch');

    if (!desc || desc.configurable !== false) {
      Object.defineProperty(window, 'fetch', {
        value: guardedFetch,
        configurable: true,
        writable: true
      });
    }
  } catch {
    // Skip fetch override if host runtime locks Window.fetch as non-configurable
  }

  try {
    const originalXhrOpen = XMLHttpRequest.prototype.open;
    const originalXhrSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function guardedXhrOpen(
      method: string,
      url: string | URL,
      asyncFlag?: boolean,
      username?: string | null,
      password?: string | null
    ) {
      (this as XMLHttpRequest & { __guardedUrl?: string }).__guardedUrl = String(url || '');
      return originalXhrOpen.call(this, method, url, asyncFlag !== false, username ?? null, password ?? null);
    };

    XMLHttpRequest.prototype.send = function guardedXhrSend(body?: Document | XMLHttpRequestBodyInit | null) {
      const targetUrl = (this as XMLHttpRequest & { __guardedUrl?: string }).__guardedUrl || '';
      const isApiCall = targetUrl.startsWith('/api/') || targetUrl.includes('/api/');
      if (isApiCall && (devToolsBlocked || hasDevToolsDimensionGap())) {
        if (hasDevToolsDimensionGap()) {
          triggerInspectionLock();
        }
        this.abort();
        return;
      }
      return originalXhrSend.call(this, body);
    };
  } catch {
    // Ignore if XMLHttpRequest prototype is frozen
  }
}

export function initAntiInspect(): void {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;

  // Silence console methods in production builds
  if (import.meta.env.PROD) {
    const noop = () => {};
    try {
      console.log = noop;
      console.info = noop;
      console.debug = noop;
      console.warn = noop;
      console.table = noop;
      console.dir = noop;
    } catch {
      // ignore frozen console
    }
  }

  installNetworkGuards();

  // Disable right-click context menu outside editable fields
  document.addEventListener(
    'contextmenu',
    (e) => {
      if (!isEditableElement(e.target)) {
        e.preventDefault();
      }
    },
    { capture: true }
  );

  // Disable copying/cutting outside inputs
  const blockCopy = (e: ClipboardEvent) => {
    if (!isEditableElement(e.target)) {
      e.preventDefault();
    }
  };
  document.addEventListener('copy', blockCopy, { capture: true });
  document.addEventListener('cut', blockCopy, { capture: true });

  // Block drag-out of images/content
  document.addEventListener(
    'dragstart',
    (e) => {
      if (!isEditableElement(e.target)) {
        e.preventDefault();
      }
    },
    { capture: true }
  );

  // Block DevTools, View-Source, Save-Page, and Print-Source shortcuts
  window.addEventListener(
    'keydown',
    (e) => {
      const key = e.key.toLowerCase();
      const ctrlOrMeta = e.ctrlKey || e.metaKey;

      const isF12 = e.key === 'F12';
      const isCtrlShiftDev =
        ctrlOrMeta &&
        e.shiftKey &&
        (key === 'i' || key === 'j' || key === 'c' || key === 'k' || key === 'e');
      const isMacOptionDev =
        e.metaKey &&
        e.altKey &&
        (key === 'i' || key === 'j' || key === 'c' || key === 'u');
      const isViewOrSave = ctrlOrMeta && !e.shiftKey && (key === 'u' || key === 's');

      if (isF12 || isCtrlShiftDev || isMacOptionDev || isViewOrSave) {
        e.preventDefault();
        e.stopPropagation();
        if (isDesktopStandalone() && (isF12 || isCtrlShiftDev || isMacOptionDev)) {
          triggerInspectionLock();
        }
      }
    },
    { capture: true }
  );

  // Monitor desktop standalone window resize & getter probe in production
  if (import.meta.env.PROD && isDesktopStandalone()) {
    if (hasDevToolsDimensionGap()) {
      triggerInspectionLock();
    }

    window.addEventListener('resize', () => {
      if (hasDevToolsDimensionGap()) {
        triggerInspectionLock();
      }
    });

    const interval = window.setInterval(() => {
      if (!isDesktopStandalone()) return;
      if (hasDevToolsDimensionGap()) {
        triggerInspectionLock();
        window.clearInterval(interval);
      }
    }, 1200);
  }
}
