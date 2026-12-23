import type { RuntimeMessage, RuntimeResponse } from './types';

let invalidated = false;
const teardownCallbacks = new Set<() => void>();

export function isContextInvalidatedError(err: unknown): boolean {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : typeof err === 'object' && err !== null && 'message' in err
          ? String((err as { message: unknown }).message)
          : '';
  return (
    /extension context invalidated/i.test(message) ||
    /context invalidated/i.test(message) ||
    /receiving end does not exist/i.test(message) === false && /cannot read properties of undefined \(reading 'sendmessage'\)/i.test(message)
  );
}

export function isContextInvalidated(): boolean {
  if (invalidated) return true;
  if (typeof chrome !== 'undefined' && chrome.runtime && !chrome.runtime.id) {
    triggerTeardown();
    return true;
  }
  return false;
}

export function registerTeardown(cb: () => void): () => void {
  teardownCallbacks.add(cb);
  return () => {
    teardownCallbacks.delete(cb);
  };
}

// Runs registered cleanup handlers exactly once so stale content scripts exit silently.
export function triggerTeardown(): void {
  if (invalidated) return;
  invalidated = true;
  for (const cb of Array.from(teardownCallbacks)) {
    try {
      cb();
    } catch {
      // Never throw during silent teardown.
    }
  }
  teardownCallbacks.clear();
}

export async function safeChromeCall<T>(
  fn: () => Promise<T> | T,
  fallback: T
): Promise<T> {
  if (isContextInvalidated()) {
    return fallback;
  }
  try {
    return await fn();
  } catch (err) {
    if (isContextInvalidatedError(err)) {
      triggerTeardown();
    }
    return fallback;
  }
}

export async function safeSendMessage<T = unknown>(
  message: RuntimeMessage
): Promise<RuntimeResponse<T> | null> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return null;
  }
  return safeChromeCall<RuntimeResponse<T> | null>(async () => {
    const res = (await chrome.runtime.sendMessage(message)) as RuntimeResponse<T> | undefined;
    return res ?? null;
  }, null);
}

export function safeAddStorageListener(
  listener: (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string
  ) => void
): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged || isContextInvalidated()) {
    return () => {};
  }
  try {
    chrome.storage.onChanged.addListener(listener);
  } catch (err) {
    if (isContextInvalidatedError(err)) triggerTeardown();
    return () => {};
  }
  const remove = () => {
    try {
      chrome.storage?.onChanged?.removeListener(listener);
    } catch {
      // Ignore invalidated context during removal.
    }
  };
  const unregister = registerTeardown(remove);
  return () => {
    unregister();
    remove();
  };
}

export function safeAddRuntimeMessageListener(
  listener: (
    message: RuntimeMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: RuntimeResponse) => void
  ) => boolean | void
): () => void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage || isContextInvalidated()) {
    return () => {};
  }
  try {
    chrome.runtime.onMessage.addListener(listener);
  } catch (err) {
    if (isContextInvalidatedError(err)) triggerTeardown();
    return () => {};
  }
  const remove = () => {
    try {
      chrome.runtime?.onMessage?.removeListener(listener);
    } catch {
      // Ignore invalidated context during removal.
    }
  };
  const unregister = registerTeardown(remove);
  return () => {
    unregister();
    remove();
  };
}
