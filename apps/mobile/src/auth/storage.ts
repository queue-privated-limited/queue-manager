import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import type { TokenStorage } from "./session";

/**
 * Session storage per platform (QM-60).
 * - Native: the OS keychain/keystore via expo-secure-store, so the session survives app restarts.
 * - Web: this tab's sessionStorage, so a reload keeps you signed in but closing the tab ends the
 *   session (the browser shares nothing between tabs). The mobile tsconfig has no DOM lib, so
 *   the browser API is reached through globalThis.
 */
type WebStore = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };

function webStorage(): TokenStorage {
  const store = () => (globalThis as { sessionStorage?: WebStore }).sessionStorage;
  return {
    get: async (k) => {
      try {
        return store()?.getItem(k) ?? null;
      } catch {
        return null; // private mode or blocked storage: behave as signed out
      }
    },
    set: async (k, v) => {
      try {
        store()?.setItem(k, v);
      } catch {
        // storage blocked: the session still works for this page view
      }
    },
    remove: async (k) => {
      try {
        store()?.removeItem(k);
      } catch {
        // nothing stored
      }
    },
  };
}

const nativeStorage: TokenStorage = {
  get: async (k) => {
    try {
      return await SecureStore.getItemAsync(k);
    } catch {
      // e.g. Android "could not decrypt" after a backup restore or lock-screen change: drop the
      // unreadable item so the next launch starts clean instead of failing the same way.
      await SecureStore.deleteItemAsync(k).catch(() => undefined);
      return null;
    }
  },
  // Write errors propagate: the session manager then keeps the session in memory and clears storage.
  set: (k, v) => SecureStore.setItemAsync(k, v),
  remove: (k) => SecureStore.deleteItemAsync(k).catch(() => undefined),
};

export const sessionStorageForPlatform: TokenStorage = Platform.OS === "web" ? webStorage() : nativeStorage;
