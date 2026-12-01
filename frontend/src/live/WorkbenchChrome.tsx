import React, { Suspense, lazy, useEffect, useState } from 'react';
import { type Get, useLive, useResource } from './api';
import { useAssistant } from '../components/assistant';
import { applyStoredTheme, rememberAppearance } from '../components/theme';

type WorkbenchChrome = Get<'/v1/workbench/chrome'>;

let resolvedChat: React.ComponentType | null = null;
let chatPromise: Promise<{ default: React.ComponentType }> | null = null;

function loadChat() {
  if (!chatPromise) {
    chatPromise = import('./AiAssistant').then(mod => {
      resolvedChat = mod.AiAssistant;
      return { default: mod.AiAssistant };
    });
  }
  return chatPromise;
}

const LazyHouseBotChat = lazy(loadChat);

function MountedChat() {
  // Keep the initially chosen component type. Swapping a resolved lazy component for its export
  // later would remount the chat and detach the pending reply from the visible conversation.
  const [Chat] = useState(() => resolvedChat ?? LazyHouseBotChat);
  return <Suspense fallback={null}><Chat /></Suspense>;
}

export function Appearance() {
  const { data } = useResource<WorkbenchChrome>('/v1/workbench/chrome');
  useEffect(() => {
    if (!data) return;
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (data.appearance) rememberAppearance(data.appearance);
    function apply() {
      document.documentElement.dataset.theme =
        (data?.appearance === 'system' ? (media?.matches ? 'dark' : 'light') : data?.appearance) ?? 'light';
    }
    apply();
    media?.addEventListener('change', apply);
    // Leaving the workspace (sign-out, expiry) keeps the remembered theme instead of flashing to light.
    return () => {
      media?.removeEventListener('change', apply);
      applyStoredTheme();
    };
  }, [data?.appearance]);
  return null;
}

/** Load the conversation when HouseBot first opens, then keep in-flight turns across navigation. */
export const LazyAiAssistant: React.FC = () => {
  const live = useLive();
  const shell = useAssistant();
  const chrome = useResource<WorkbenchChrome>(live ? '/v1/workbench/chrome' : null);
  const [activated, setActivated] = useState(false);

  const available = live && (chrome.data?.assistantEnabled ?? true);
  useEffect(() => {
    if (!activated) shell?.setAvailable(available);
  }, [activated, shell?.setAvailable, available]);
  useEffect(() => () => shell?.setAvailable(false), [shell?.setAvailable]);

  const requested = Boolean(shell?.homeSlot);
  useEffect(() => { if (requested) setActivated(true); }, [requested]);

  return activated || requested ? <MountedChat /> : null;
};
