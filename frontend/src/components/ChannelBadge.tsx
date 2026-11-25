import React from 'react';
import { ChatAvatarImage } from './ChatMediaImage';
import type { MessageChannel } from '../types/models';

export const CHANNEL_LABEL: Record<MessageChannel, string> = {
  wechat: '微信',
  feishu: '飞书',
  qq: 'QQ',
};

/**
 * Unified Feishu wing mark & WeChat speech-bubble mark with accessible labels
 */
export const ChannelDotIcon: React.FC<{ channel: MessageChannel; size?: number }> = ({
  channel,
  size = 16,
}) => {
  const label = CHANNEL_LABEL[channel];
  if (channel === 'wechat') {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" role="img" aria-label={label}>
        <circle cx="10" cy="10" r="10" fill="#2BAE67" />
        <ellipse cx="8.2" cy="9.1" rx="4.2" ry="3.4" fill="#FFFFFF" />
        <ellipse cx="12.5" cy="11.4" rx="3.4" ry="2.7" fill="#E6FAEE" />
        <circle cx="6.9" cy="8.9" r="0.7" fill="#2BAE67" />
        <circle cx="9.4" cy="8.9" r="0.7" fill="#2BAE67" />
      </svg>
    );
  }
  if (channel === 'feishu') {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" role="img" aria-label={label}>
        <circle cx="10" cy="10" r="10" fill="#3370FF" />
        <path d="M5.2 6.2C7.4 6.6 10.6 7.8 14.4 9.6C12.2 10.6 10.2 12.1 8.5 14.3C8.8 11.4 7.7 8.4 5.2 6.2Z" fill="#FFFFFF" />
        <path d="M8.5 14.3C10.5 13.7 12.6 12.2 14.4 9.6C11.9 10.4 10 11.8 8.5 14.3Z" fill="#7DEFE1" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" role="img" aria-label={label}>
      <circle cx="10" cy="10" r="10" fill="#1F9CEB" />
      <text x="10" y="13.5" textAnchor="middle" fill="#FFFFFF" fontSize="9.5" fontWeight="700">
        Q
      </text>
    </svg>
  );
};

export const ChannelInlineIcon: React.FC<{ channel: MessageChannel }> = ({ channel }) => {
  const label = CHANNEL_LABEL[channel];
  if (channel === 'wechat') {
    return (
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" role="img" aria-label={label}>
        <ellipse cx="8" cy="8.8" rx="5.5" ry="4.5" stroke="#2BAE67" strokeWidth="1.6" />
        <ellipse cx="13" cy="12" rx="4.3" ry="3.5" fill="#FAF9F5" stroke="#2BAE67" strokeWidth="1.5" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" role="img" aria-label={label}>
      <path d="M3.2 5.2C6.4 5.8 10.6 7.4 16.2 9.8C13.2 11.2 10.5 13.2 8.2 16C8.6 12.2 7.0 8.2 3.2 5.2Z" fill="#3370FF" />
      <path d="M8.2 16C11 15.1 13.8 13.2 16.2 9.8C12.8 10.8 10.2 12.6 8.2 16Z" fill="#2AD1C9" />
    </svg>
  );
};

export const AvatarWithChannel: React.FC<{
  char: string;
  avatarUrl?: string | null;
  color: string;
  textColor?: string;
  channel?: MessageChannel;
  size?: number;
}> = ({ char, avatarUrl, color, textColor = '#FFFFFF', channel, size = 44 }) => {
  return (
    <div className="avatar-wrap" style={{ width: size, height: size }}>
      <div
        className="avatar-square"
        style={{
          backgroundColor: color,
          color: textColor,
          fontSize: Math.round(size * 0.42),
        }}
      >
        <ChatAvatarImage url={avatarUrl} fallback={char}/>
      </div>
      {channel && (
        <div
          style={{
            position: 'absolute',
            right: -3,
            bottom: -3,
            width: 19,
            height: 19,
            borderRadius: '50%',
            background: 'var(--bg-main)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ChannelDotIcon channel={channel} size={16} />
        </div>
      )}
    </div>
  );
};
