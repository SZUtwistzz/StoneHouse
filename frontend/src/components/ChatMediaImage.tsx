import { useState } from 'react';

// Private chat images only travel through the authenticated media endpoint.
export function chatMediaUrl(url?: string | null) {
  return url && /^\/v1\/chat\/media\/[a-zA-Z0-9_-]+(?:\?size=thumb)?$/.test(url) ? url : undefined;
}

export function ChatAvatarImage({url, fallback}: {url?: string | null; fallback: string}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const src = chatMediaUrl(url);
  if (!src || src === failedUrl) return <>{fallback}</>;
  return <img className="chat-avatar-image" src={src} alt="" loading="lazy" decoding="async" fetchPriority="low"
    referrerPolicy="no-referrer" onError={() => setFailedUrl(src)} />;
}
