import { useState } from 'react';

// Private chat images only travel through authenticated same-origin media endpoints.
export function chatMediaUrl(url?: string | null) {
  if (!url) return undefined;
  if (/^\/v1\/chat\/media\/[a-zA-Z0-9_-]+(?:\?size=thumb)?$/.test(url)) return url;
  if (/^\/v1\/messages\/[a-zA-Z0-9_%-]+\/feishu-attachments\/[0-9]{1,2}\/preview(?:\?size=thumb)?$/.test(url)) return url;
  return undefined;
}

export function ChatAvatarImage({url, fallback}: {url?: string | null; fallback: string}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const src = chatMediaUrl(url);
  if (!src || src === failedUrl) return <>{fallback}</>;
  return <img className="chat-avatar-image" src={src} alt="" loading="lazy" decoding="async" fetchPriority="low"
    referrerPolicy="no-referrer" onError={() => setFailedUrl(src)} />;
}
