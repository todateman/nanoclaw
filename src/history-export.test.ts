import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./config.js', () => ({ TIMEZONE: 'Asia/Tokyo' }));
vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('./router.js', () => ({
  findChannel: (channels: any[]) => channels[0],
}));

import { exportChannelHistory, historyWindowStart } from './history-export.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('historyWindowStart', () => {
  const now = Date.parse('2026-12-30T00:00:00.000Z');
  const daysAgo = (n: number) => new Date(now - n * DAY_MS);

  it('covers 7 days by default', () => {
    expect(historyWindowStart(undefined, now)).toEqual(daysAgo(7));
    expect(historyWindowStart(daysAgo(1).toISOString(), now)).toEqual(
      daysAgo(7),
    );
  });

  it('reaches back to an older successful run, up to 35 days', () => {
    expect(historyWindowStart(daysAgo(21).toISOString(), now)).toEqual(
      daysAgo(21),
    );
    expect(historyWindowStart(daysAgo(90).toISOString(), now)).toEqual(
      daysAgo(35),
    );
  });
});

describe('exportChannelHistory', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const read = (name: string) => fs.readFileSync(path.join(dir, name), 'utf-8');

  it('writes messages with local time and replaces stale files', async () => {
    fs.writeFileSync(path.join(dir, 'history-old.md'), 'stale');
    const channel = {
      fetchHistory: vi.fn(async () => ({
        channelName: '回路',
        truncated: false,
        messages: [
          {
            timestamp: '2026-12-26T15:30:00.000Z',
            sender_name: 'honey',
            content: '一行目\n二行目',
          },
        ],
      })),
    };

    await exportChannelHistory({
      jids: ['dc:123'],
      channels: [channel as any],
      since: new Date('2026-12-23T00:00:00.000Z'),
      dir,
    });

    expect(fs.readdirSync(dir)).toEqual(['history-dc-123.md']);
    expect(read('history-dc-123.md')).toContain(
      '[2026/12/27 00:30] honey: 一行目\n    二行目',
    );
  });

  it('records a fetch failure instead of leaving the channel out', async () => {
    const channel = {
      fetchHistory: vi.fn().mockRejectedValue(new Error('Missing Access')),
    };

    await exportChannelHistory({
      jids: ['dc:123'],
      channels: [channel as any],
      since: new Date(),
      dir,
    });

    expect(read('history-dc-123.md')).toContain('取得失敗');
  });
});
