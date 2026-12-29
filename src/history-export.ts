import fs from 'fs';
import path from 'path';

import { TIMEZONE } from './config.js';
import { logger } from './logger.js';
import { findChannel } from './router.js';
import { Channel, ChannelHistory } from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_WINDOW_DAYS = 7;
const MAX_WINDOW_DAYS = 35;

/**
 * Start of the history window: at least the last 7 days, reaching back to the
 * previous successful run if that is older (e.g. the PC was off for weeks).
 */
export function historyWindowStart(
  lastSuccess: string | undefined,
  now = Date.now(),
): Date {
  const weekAgo = now - MIN_WINDOW_DAYS * DAY_MS;
  const last = lastSuccess ? Date.parse(lastSuccess) : NaN;
  const start = Number.isNaN(last) ? weekAgo : Math.min(weekAgo, last);
  return new Date(Math.max(start, now - MAX_WINDOW_DAYS * DAY_MS));
}

function formatTime(date: Date): string {
  return date.toLocaleString('ja-JP', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function renderHistory(history: ChannelHistory, period: string): string {
  const lines = [`# #${history.channelName}`, period, ''];
  if (history.truncated) {
    lines.push('⚠️ 取得上限: 期間内の投稿が多く、新しい投稿が欠けています', '');
  }
  if (history.messages.length === 0) {
    lines.push('（期間内の投稿なし）');
  }
  for (const m of history.messages) {
    const content = m.content.replace(/\n/g, '\n    ');
    lines.push(
      `[${formatTime(new Date(m.timestamp))}] ${m.sender_name}: ${content}`,
    );
  }
  return lines.join('\n') + '\n';
}

/**
 * Write each channel's messages since `since` to `dir/history-<id>.md`,
 * fetched from the platform so that nothing posted during downtime is missing.
 * A channel that cannot be fetched gets a file saying so.
 */
export async function exportChannelHistory(options: {
  jids: string[];
  channels: Channel[];
  since: Date;
  dir: string;
}): Promise<void> {
  const { jids, channels, since, dir } = options;
  fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(dir)) {
    if (/^history-.*\.md$/.test(file)) fs.rmSync(path.join(dir, file));
  }

  const period = `取得期間: ${formatTime(since)} 〜 ${formatTime(new Date())}（${TIMEZONE}）`;

  for (const jid of jids) {
    const id = jid.replace(/[^0-9A-Za-z]/g, '-');
    let body: string;
    try {
      const channel = findChannel(channels, jid);
      if (!channel?.fetchHistory) {
        throw new Error('No channel can fetch history for this JID');
      }
      const history = await channel.fetchHistory(jid, since);
      body = renderHistory(history, period);
      logger.info(
        { jid, count: history.messages.length, truncated: history.truncated },
        'Channel history exported',
      );
    } catch (err) {
      logger.warn({ jid, err }, 'Channel history export failed');
      body = `# ${jid}\n${period}\n\n⚠️ 取得失敗: このチャンネルの履歴を取得できませんでした\n`;
    }
    fs.writeFileSync(path.join(dir, `history-${id}.md`), body, 'utf-8');
  }
}
