import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';

describe('database migrations', () => {
  it('defaults Telegram backfill chats to direct messages', async () => {
    const repoRoot = process.cwd();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nanoclaw-db-test-'));

    try {
      process.chdir(tempDir);
      fs.mkdirSync(path.join(tempDir, 'store'), { recursive: true });

      const dbPath = path.join(tempDir, 'store', 'messages.db');
      const legacyDb = new Database(dbPath);
      legacyDb.exec(`
        CREATE TABLE chats (
          jid TEXT PRIMARY KEY,
          name TEXT,
          last_message_time TEXT
        );
      `);
      legacyDb
        .prepare(
          `INSERT INTO chats (jid, name, last_message_time) VALUES (?, ?, ?)`,
        )
        .run('tg:12345', 'Telegram DM', '2024-01-01T00:00:00.000Z');
      legacyDb
        .prepare(
          `INSERT INTO chats (jid, name, last_message_time) VALUES (?, ?, ?)`,
        )
        .run('tg:-10012345', 'Telegram Group', '2024-01-01T00:00:01.000Z');
      legacyDb
        .prepare(
          `INSERT INTO chats (jid, name, last_message_time) VALUES (?, ?, ?)`,
        )
        .run('room@g.us', 'WhatsApp Group', '2024-01-01T00:00:02.000Z');
      legacyDb.close();

      vi.resetModules();
      const { initDatabase, getAllChats, _closeDatabase } =
        await import('./db.js');

      initDatabase();

      const chats = getAllChats();
      expect(chats.find((chat) => chat.jid === 'tg:12345')).toMatchObject({
        channel: 'telegram',
        is_group: 0,
      });
      expect(chats.find((chat) => chat.jid === 'tg:-10012345')).toMatchObject({
        channel: 'telegram',
        is_group: 0,
      });
      expect(chats.find((chat) => chat.jid === 'room@g.us')).toMatchObject({
        channel: 'whatsapp',
        is_group: 1,
      });

      _closeDatabase();
    } finally {
      process.chdir(repoRoot);
    }
  });

  it('lets only task-bot register several chats in one folder', async () => {
    const repoRoot = process.cwd();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nanoclaw-db-test-'));

    try {
      process.chdir(tempDir);
      fs.mkdirSync(path.join(tempDir, 'store'), { recursive: true });

      const legacyDb = new Database(path.join(tempDir, 'store', 'messages.db'));
      legacyDb.exec(`
        CREATE TABLE registered_groups (
          jid TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          folder TEXT NOT NULL UNIQUE,
          trigger_pattern TEXT NOT NULL,
          added_at TEXT NOT NULL,
          container_config TEXT,
          requires_trigger INTEGER DEFAULT 1
        );
        INSERT INTO registered_groups VALUES
          ('dc:1', 'Task 1', 'task-bot', '@Andy', '2024-01-01T00:00:00.000Z', '{"modelOverride":"m"}', 0),
          ('dc:main', 'Main', 'main', '@Andy', '2024-01-01T00:00:00.000Z', NULL, 0);
      `);
      legacyDb.close();

      vi.resetModules();
      const {
        initDatabase,
        getAllRegisteredGroups,
        setRegisteredGroup,
        _closeDatabase,
      } = await import('./db.js');

      initDatabase();
      // A second start must leave the migrated table as it is
      _closeDatabase();
      initDatabase();

      expect(getAllRegisteredGroups()['dc:1']).toMatchObject({
        folder: 'task-bot',
        containerConfig: { modelOverride: 'm' },
        requiresTrigger: false,
      });

      const added = {
        name: 'New',
        trigger: '@Andy',
        added_at: '2024-01-02T00:00:00.000Z',
      };
      setRegisteredGroup('dc:2', { ...added, folder: 'task-bot' });
      setRegisteredGroup('dc:main2', {
        ...added,
        folder: 'main',
        isMain: true,
      });

      expect(Object.keys(getAllRegisteredGroups()).sort()).toEqual([
        'dc:1',
        'dc:2',
        'dc:main2',
      ]);

      _closeDatabase();
    } finally {
      process.chdir(repoRoot);
    }
  });
});
