import { useCallback, useLayoutEffect, useRef, useState } from 'react';

const nearBottom = 24;
const messageNode = (id: string) => document.getElementById('live-msg-' + id);

/** Keep either the bottom edge or the first visible message fixed across page and media resizes. */
export function useChatViewport(qq: boolean, highlight: string | null, scrollKey: string, unreadId: string | null, hasNewer: boolean) {
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const bottom = useRef(qq && !highlight);
  const anchor = useRef<{node: HTMLElement; offset: number} | null>(null);
  const pending = useRef<{id: string; center?: boolean} | null>(null);
  const [following, setFollowing] = useState(bottom.current);
  const [unreadAbove, setUnreadAbove] = useState(false);

  const locate = useCallback((id: string, center = false) => {
    bottom.current = false;
    anchor.current = null;
    pending.current = {id, center};
    setFollowing(false);
  }, []);

  const measure = useCallback(() => {
    const el = scroll.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    if (qq && !bottom.current) {
      const node = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'))
        .find(row => row.getBoundingClientRect().bottom > top + 1);
      anchor.current = node ? {node, offset:node.getBoundingClientRect().top - top} : null;
    }
    const unread = unreadId && messageNode(unreadId);
    setUnreadAbove(Boolean(unreadId && (!unread || unread.getBoundingClientRect().top < top - 1)));
  }, [qq, unreadId]);

  const restore = useCallback(() => {
    const el = scroll.current;
    if (!el) return;
    const target = pending.current && messageNode(pending.current.id);
    if (pending.current && target) {
      const offset = pending.current.center ? Math.max(0, (el.clientHeight - target.offsetHeight) / 2) : 8;
      el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - offset;
      target.focus({preventScroll:true});
      pending.current = null;
    } else if (qq && bottom.current) {
      el.scrollTop = el.scrollHeight;
    } else if (qq && anchor.current?.node.isConnected) {
      const delta = anchor.current.node.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.current.offset;
      if (Math.abs(delta) > 0.5) el.scrollTop += delta;
    }
    measure();
  }, [measure, qq]);

  useLayoutEffect(() => {
    if (highlight) locate(highlight, true);
    else if (qq) { bottom.current = true; setFollowing(true); anchor.current = null; pending.current = null; }
    else if (scroll.current) scroll.current.scrollTop = Number(sessionStorage.getItem(scrollKey)) || 0;
  }, [highlight, qq, scrollKey, locate]);
  useLayoutEffect(restore);
  useLayoutEffect(() => {
    if (!qq || !scroll.current || !content.current || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(restore);
    observer.observe(scroll.current);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [qq, restore]);

  function onScroll() {
    const el = scroll.current;
    if (!el) return;
    if (qq) {
      bottom.current = !hasNewer && el.scrollHeight - el.scrollTop - el.clientHeight <= nearBottom;
      setFollowing(bottom.current);
    } else sessionStorage.setItem(scrollKey, String(el.scrollTop));
    measure();
  }
  return {scroll, content, following, unreadAbove, onScroll, locate, restore};
}
