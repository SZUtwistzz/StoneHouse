import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FileDown, Image as ImageIcon, X } from 'lucide-react';
import { chatMediaUrl } from '../components/ChatMediaImage';
import { SHORTCUT_PRIORITY, useShortcut } from '../components/shortcuts';
import { Button, IconButton } from '../components/ui';
import { RecentChatImages, useResource, write } from './api';
import { errorMessage, type Message } from './MessagingDraft';

type ImagePart = Extract<NonNullable<Message['parts']>[number], {type: 'image'}>;

// Observe the actual placeholders: a tall message can contain several images,
// only one of which is currently inside the clipped message pane.
export function observePendingImages(root: HTMLElement, changed: () => void) {
  const targets = new Set<HTMLElement>();
  const visible = new Set<HTMLElement>();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const target = entry.target as HTMLElement;
      if (entry.isIntersecting && targets.has(target)) visible.add(target);
      else visible.delete(target);
    }
    changed();
  });
  function sync() {
    const current = new Set(root.querySelectorAll<HTMLElement>('[data-pending-image]'));
    for (const target of targets) {
      if (current.has(target)) continue;
      observer.unobserve(target);
      targets.delete(target);
      if (visible.delete(target)) changed();
    }
    for (const target of current) {
      if (targets.has(target)) continue;
      targets.add(target);
      observer.observe(target);
    }
  }
  sync();
  const mutations = new MutationObserver(sync);
  mutations.observe(root, {subtree: true, childList: true, attributes: true, attributeFilter: ['data-pending-image']});
  return {
    activity(selected?: string) {
      // A desktop list can already show a conversation before its link is opened.
      const conversationId = selected ?? visible.values().next().value?.dataset.conversation;
      if (!conversationId) return {};
      const ids = new Set<string>();
      for (const element of visible) {
        if (element.dataset.conversation === conversationId && element.dataset.pendingImage) ids.add(element.dataset.pendingImage);
        if (ids.size === 30) break;
      }
      return {conversationId, visibleMessageIds:[...ids].sort()};
    },
    disconnect() { observer.disconnect(); mutations.disconnect(); },
  };
}
export const observePendingQqImages = observePendingImages;

function ImageViewer({src, close, trigger}: {src: string; close: () => void; trigger: HTMLButtonElement | null}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (typeof element.showModal === 'function') element.showModal();
    else element.open = true;
    dismiss.current?.focus();
    return () => {
      if (element.open) element.close?.();
      if (trigger?.isConnected) trigger.focus();
    };
  }, [trigger]);
  useShortcut({key: 'Escape', priority: SHORTCUT_PRIORITY.search + 1}, close);
  return <dialog ref={dialog} className="msg-image-dialog" aria-label="消息图片"
    onCancel={event => { event.preventDefault(); close(); }} onClick={event => {
      if (event.target === dialog.current) close();
    }}>
    <div className="msg-image-frame">
      <IconButton ref={dismiss} className="msg-image-close" icon={X} label="关闭大图" tooltip={false} onClick={close}/>
      {failed
        ? <div className="msg-image-status"><span role="status">大图暂不可用</span><Button size="sm" onClick={() => setFailed(false)}>重新打开</Button></div>
        : <img src={src} alt="消息原图" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)}/>}
    </div>
  </dialog>;
}

function MessageImage({
  part,
  message,
  canRetry,
  platformUrl,
  retry,
}: {
  part: ImagePart;
  message: Message;
  canRetry: boolean;
  platformUrl?: string | null;
  retry: () => Promise<void>;
}) {
  const original = chatMediaUrl(part.url);
  const thumbnail = chatMediaUrl(part.thumbnailUrl);
  const [viewing, setViewing] = useState(false);
  const [failedThumb, setFailedThumb] = useState<string>();
  const [loadedThumb, setLoadedThumb] = useState<{src: string; width: number; height: number}>();
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // HTML size hints reserve the same slot before and after decoding. Limit the
  // long side here, so the responsive width can shrink both axes together.
  const decoded = loadedThumb && loadedThumb.src === thumbnail ? loadedThumb : undefined;
  const width = part.width ?? decoded?.width;
  const height = part.height ?? decoded?.height;
  const scale = width && height ? Math.min(1, 320 / Math.max(width, height)) : 1;
  const waitingForSize = (!width || !height) && !decoded;
  async function requestRetry() {
    if (inFlight.current) return;
    inFlight.current = true; setRetrying(true); setError('');
    try { await retry(); setFailedThumb(undefined); }
    catch (e) { setError(errorMessage(e)); }
    finally { inFlight.current = false; setRetrying(false); }
  }
  if (part.status === 'ready' && original) return <>
    <button type="button" ref={trigger} className="msg-image-thumb" aria-label="查看大图" onClick={() => setViewing(true)}>
      {thumbnail && thumbnail !== failedThumb
        ? <>
          {waitingForSize && <span role="status"><ImageIcon size={16} aria-hidden="true"/>正在读取图片…</span>}
          <img alt="" src={thumbnail} width={width ? Math.max(1, Math.round(width * scale)) : undefined}
            height={height ? Math.max(1, Math.round(height * scale)) : undefined} className={waitingForSize ? 'msg-image-measuring' : undefined}
            loading="lazy" decoding="async" referrerPolicy="no-referrer" onLoad={({currentTarget}) => {
              if (!part.width || !part.height) setLoadedThumb({src:thumbnail, width:currentTarget.naturalWidth, height:currentTarget.naturalHeight});
            }} onError={() => setFailedThumb(thumbnail)}/>
        </>
        : <span><ImageIcon size={18} aria-hidden="true"/>查看大图</span>}
    </button>
    {viewing && <ImageViewer src={original} close={() => setViewing(false)} trigger={trigger.current}/>}
  </>;
  const pending = part.status === 'pending' || retrying;
  return <span className="msg-image-status" data-pending-image={pending ? message.id : undefined} data-conversation={message.conversationId}>
    <ImageIcon size={16} aria-hidden="true"/><span role="status">{pending ? '正在读取图片…' : error || '图片暂不可用'}</span>
    {!pending && canRetry && <Button variant="ghost" size="sm" onClick={() => void requestRetry()}>重试图片</Button>}
    {!pending && !canRetry && platformUrl && <a href={platformUrl} target="_blank" rel="noreferrer noopener">在飞书查看</a>}
  </span>;
}

export function MessageParts({message, channel = 'qq', platformUrl = null, paginated, updateHistoricalMessage}: {
  message: Message; channel?: string; platformUrl?: string | null; paginated: boolean; updateHistoricalMessage: (updated: Message) => void;
}) {
  const [requestedFor, setRequestedFor] = useState<Message | null>(null);
  const snapshot = useRef(message);
  useLayoutEffect(() => { snapshot.current = message; }, [message]);
  const path = '/v1/messages/' + encodeURIComponent(message.id);
  const recentImages = useContext(RecentChatImages);
  useLayoutEffect(() => {
    const lastEvent = recentImages?.get(message.id);
    if (lastEvent && Date.now() - lastEvent < 60_000 && message.parts?.some(p => p.type === 'image' && p.status === 'pending')) {
      setRequestedFor(message);
    }
  }, [message, recentImages]);
  const watching = requestedFor === message || (paginated && message.parts?.some(part => part.type === 'image' && part.status === 'pending'));
  const current = useResource<Message>(watching ? path : null, {freshOnly:true});
  const latest = current.data?.id === message.id && current.data.conversationId === message.conversationId ? current.data : null;
  useEffect(() => {
    if (latest && paginated) updateHistoricalMessage(latest);
  }, [latest, paginated, updateHistoricalMessage]);
  useLayoutEffect(() => {
    let timer: number | undefined;
    const changed = (event: Event) => {
      const details = (event as CustomEvent).detail;
      if (details?.messageId !== message.id || details.conversationId !== message.conversationId) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setRequestedFor(snapshot.current);
        current.reload();
      }, 50);
    };
    window.addEventListener('stonehouse-chat-image', changed);
    return () => { window.clearTimeout(timer); window.removeEventListener('stonehouse-chat-image', changed); };
  }, [message.id, message.conversationId, current.reload]);
  if (current.apiError && [401, 403, 404, 410].includes(current.apiError.status)) return <span>此消息暂不可用</span>;
  const content = latest ?? message;
  if (!content.parts?.length) return <span className="msg-bubble">{content.text}</span>;
  const canRetry = channel === 'qq';
  return <>{content.parts.map((part, index) => part.type === 'text' ? (part.text && <span className="msg-bubble" key={index}>{part.text}</span>) :
    <MessageImage key={index} part={part} message={message} canRetry={canRetry} platformUrl={platformUrl} retry={async () => {
      await write('POST', path + '/media/' + part.index + '/retry', undefined, {refresh:false});
      setRequestedFor(message);
      current.reload();
    }}/>)}</>;
}
export const QqMessageParts = MessageParts;

type Attachment = NonNullable<Message['feishuAttachments']>[number];

function FeishuAttachment({attachment, expected, platformUrl}: {attachment: Attachment; expected: string; platformUrl: string | null}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const downloadable = attachment.downloadUrl === expected && !unavailable;
  useEffect(() => () => pending.current?.abort(), []);

  async function download() {
    if (!downloadable || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true); setError('');
    try {
      const response = await fetch(expected, {credentials:'same-origin', cache:'no-store', redirect:'error', signal:controller.signal});
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        window.dispatchEvent(new Event('stonehouse-session-expired'));
        return;
      }
      if ([403,404,410,413].includes(response.status)) {
        setUnavailable(true);
        setError(response.status === 413 ? '附件较大，请在飞书查看' : '此附件暂时无法下载');
        return;
      }
      if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') throw new Error();
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href; link.download = attachment.name || '飞书附件';
      document.body.append(link);
      try { link.click(); } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(href), 0);
      }
    } catch {
      if (!controller.signal.aborted) setError('附件暂时无法下载，请稍后重试');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="msg-attachment">
    {attachment.kind === 'image' ? <ImageIcon aria-hidden="true" size={16}/> : <FileDown aria-hidden="true" size={16}/>}
    <span>{attachment.name}</span>
    {downloadable && <Button variant="ghost" size="sm" busy={busy} aria-label={'下载 ' + attachment.name} onClick={() => void download()}>下载</Button>}
    {error && <small role="status">{error}</small>}
    {(!downloadable || error) && (platformUrl
      ? <a href={platformUrl} target="_blank" rel="noreferrer noopener" aria-label={'在飞书查看 ' + attachment.name}>在飞书查看</a>
      : <small>请在飞书原会话查看</small>)}
  </div>;
}

export function FeishuAttachments({message, platformUrl, skipImages = false}: {message: Message; platformUrl: string | null; skipImages?: boolean}) {
  const items = message.feishuAttachments?.map((attachment, index) => ({ attachment, index }))
    .filter(({ attachment }) => !(skipImages && attachment.kind === 'image')) ?? [];
  if (!items.length) return null;
  return <div className="msg-attachments">{items.map(({ attachment, index }) => {
    const expected = '/v1/messages/' + encodeURIComponent(message.id) + '/feishu-attachments/' + index;
    return <FeishuAttachment key={JSON.stringify([index, attachment.name, attachment.downloadUrl])} attachment={attachment} expected={expected} platformUrl={platformUrl}/>;
  })}</div>;
}
