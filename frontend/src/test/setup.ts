import '@testing-library/jest-dom';
import { afterEach } from 'vitest';
import { MotionGlobalConfig } from 'motion/react';
import { clearResourceCache } from '../live/api';

// Floating panels animate with motion; tests see the end state immediately.
MotionGlobalConfig.skipAnimations = true;

afterEach(() => {
  clearResourceCache();
});

// Node 26 experimental localStorage shadows jsdom's Storage unless polyfilled in test setup
const createMemoryStorage = (): Storage => {
  let store: Record<string, string> = {};
  return {
    get length() {
      return Object.keys(store).length;
    },
    clear() {
      store = {};
    },
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
    },
    key(index: number) {
      return Object.keys(store)[index] ?? null;
    },
    removeItem(key: string) {
      delete store[key];
    },
    setItem(key: string, value: string) {
      store[key] = String(value);
    },
  };
};

Object.defineProperty(window, 'localStorage', {
  value: createMemoryStorage(),
  writable: true,
});

if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = () => {};
}
