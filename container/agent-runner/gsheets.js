#!/usr/bin/env node
/**
 * Google Sheets helper for NanoClaw task-bot
 *
 * Usage:
 *   SPREADSHEET_ID=<id> node /app/gsheets.js get-tasks | get-all-tasks
 *   SPREADSHEET_ID=<id> node /app/gsheets.js get-task T0001 [T0002 ...]
 *   SPREADSHEET_ID=<id> node /app/gsheets.js update-progress T0001 "YYYY/MM/DD：内容" [status]
 *   SPREADSHEET_ID=<id> node /app/gsheets.js update-status T0001 "完了"
 *   SPREADSHEET_ID=<id> node /app/gsheets.js add-task "タスク名" "カテゴリ" "優先度" "期限" "担当者" [--force]
 *
 * Credentials: /workspace/extra/gsheets/credentials.json (service account JSON)
 */

import { google } from 'googleapis';
import { readFileSync, existsSync } from 'fs';
import {
  DONE_STATUSES,
  findRedirect,
  findSimilar,
  findTask,
  formatTaskLine,
  nextTaskId,
  resolveTarget,
} from './gsheets-match.js';

// Column indices (0-based, matching the reference bot schema)
const COL_ID = 0;
const COL_TASK_NAME = 1;
const COL_CATEGORY = 2;
const COL_PRIORITY = 3;
const COL_DUE_DATE = 4;
const COL_ASSIGNEE = 5;
const COL_STATUS = 6;
const COL_PROGRESS = 7;
const COL_UPDATED_AT = 8;

// Config
const SPREADSHEET_ID = process.env.SPREADSHEET_ID;
const SHEET_NAME = process.env.SHEET_NAME || 'タスク一覧';
const CREDENTIALS_PATH = '/workspace/extra/gsheets/credentials.json';
const SPREADSHEET_ID_FILE = '/workspace/group/.spreadsheet_id';

/**
 * Normalize text typed on the command line / in JSON so that escaped newline
 * sequences become real line breaks in the cell. Bash does not expand "\\n"
 * inside double quotes, so the literal two characters arrive as-is and would
 * otherwise be written to the sheet verbatim (shown as "¥n" in ja locales).
 */
function normalizeText(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(/\\r\\n|\\n|\\r/g, '\n')
    .replace(/¥n/g, '\n')
    .replace(/\r\n?/g, '\n');
}

// A progress entry starts with "YYYY/MM/DD：" at the beginning of a line
const DATED_LINE = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s*[：:]\s*(.*)$/;

/**
 * Append a progress note, writing each date only once: an entry with the same
 * date as the latest one becomes a "  - " bullet beneath it.
 */
function appendProgress(existing, note) {
  const dateKey = (m) => `${+m[1]}/${+m[2]}/${+m[3]}`;
  const lines = existing ? existing.split('\n') : [];
  let currentDate = null;
  for (const line of lines) {
    const m = line.match(DATED_LINE);
    if (m) currentDate = dateKey(m);
  }

  let folding = false;
  for (const line of note.split('\n')) {
    const m = line.match(DATED_LINE);
    if (m) {
      folding = dateKey(m) === currentDate;
      currentDate = dateKey(m);
      lines.push(folding ? `  - ${m[4]}` : line);
    } else if (folding && line) {
      // Keep the entry's detail lines nested under its new bullet
      lines.push((/^\s/.test(line) ? '  ' : '    ') + line);
    } else {
      lines.push(line);
    }
  }
  return lines.join('\n');
}

function resolveSpreadsheetId() {
  if (SPREADSHEET_ID) return SPREADSHEET_ID;
  if (existsSync(SPREADSHEET_ID_FILE)) {
    return readFileSync(SPREADSHEET_ID_FILE, 'utf-8').trim();
  }
  console.error(
    'エラー: SPREADSHEET_ID が設定されていません。' +
      '.env で SPREADSHEET_ID を設定するか、' +
      '/workspace/group/.spreadsheet_id ファイルを作成してください。',
  );
  process.exit(1);
}

function getAuth() {
  if (!existsSync(CREDENTIALS_PATH)) {
    console.error(
      'エラー: Google認証情報が見つかりません。\n' +
        `ホスト側に ~/.config/nanoclaw/gsheets/credentials.json を配置し、\n` +
        `mount-allowlist.json に ~/.config/nanoclaw/gsheets を追加してください。`,
    );
    process.exit(1);
  }
  const credentials = JSON.parse(readFileSync(CREDENTIALS_PATH, 'utf-8'));
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
}

async function getSheets() {
  const auth = getAuth();
  return google.sheets({ version: 'v4', auth });
}

async function getAllRows(spreadsheetId) {
  const sheets = await getSheets();
  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SHEET_NAME}!A2:I`,
  });
  return response.data.values || [];
}

function parseRows(rows) {
  return rows
    .map((row, idx) => ({
      rowIndex: idx + 2,
      id: row[COL_ID] || '',
      name: row[COL_TASK_NAME] || '',
      category: row[COL_CATEGORY] || '',
      priority: row[COL_PRIORITY] || '中',
      dueDate: row[COL_DUE_DATE] || '',
      assignee: row[COL_ASSIGNEE] || '',
      status: row[COL_STATUS] || '未着手',
      progress: row[COL_PROGRESS] || '',
      updatedAt: row[COL_UPDATED_AT] || '',
    }))
    .filter((t) => t.name);
}

async function loadTasks(spreadsheetId) {
  return parseRows(await getAllRows(spreadsheetId));
}

async function listTasks({ includeAll }) {
  const tasks = await loadTasks(resolveSpreadsheetId());
  const shown = tasks.filter(
    (t) => includeAll || !DONE_STATUSES.includes(t.status),
  );
  console.log(
    `全${shown.length}件（ID | ステータス | 分類 | 優先度 | 期限 | 担当 | タスク名）。進捗の本文は get-task <ID> で確認する`,
  );
  for (const task of shown) console.log(formatTaskLine(tasks, task));
}

async function getTask(hints) {
  const tasks = await loadTasks(resolveSpreadsheetId());
  const found = hints.map((hint) => {
    const { task, error } = findTask(tasks, hint);
    if (error) return { error };
    const target = resolveTarget(tasks, task);
    const { rowIndex, ...fields } = task;
    return target === task ? fields : { ...fields, recordTo: target.id };
  });
  console.log(JSON.stringify(found, null, 2));
}

function timestamp() {
  const tz = process.env.TZ || 'Asia/Tokyo';
  return new Date().toLocaleString('ja-JP', { timeZone: tz });
}

/**
 * Turn one requested update into a write, updating the cached task so later
 * updates in the same batch see it. Returns { data, message } or { error }.
 */
function planUpdate(tasks, { taskHint, progress, status }, now) {
  const { task, error } = findTask(tasks, taskHint);
  if (error) return { error };

  const note = progress ? normalizeText(progress) : '';
  let newStatus = status ? normalizeText(status) : '';
  let target = task;
  const notices = [];

  if (note) {
    target = resolveTarget(tasks, task, note);
    if (target !== task) {
      notices.push(
        `↪ ${task.id} の記録先は ${target.id} のため、${target.id} に追記しました`,
      );
      if (newStatus) {
        notices.push(
          `  ステータスは変更していません。必要なら update-status ${target.id} で指定してください`,
        );
        newStatus = '';
      }
    }
  } else if (findRedirect(task.progress)) {
    notices.push(
      `  ${task.id} は ${findRedirect(task.progress)} に統合されたタスクです`,
    );
  }

  if (note) target.progress = appendProgress(target.progress, note);
  if (newStatus) target.status = newStatus;

  const row = target.rowIndex;
  let data = null;
  if (newStatus) {
    // null leaves the progress column (H) untouched; '' would erase it
    data = {
      range: `${SHEET_NAME}!G${row}:I${row}`,
      values: [[newStatus, note ? target.progress : null, now]],
    };
  } else if (note) {
    data = {
      range: `${SHEET_NAME}!H${row}:I${row}`,
      values: [[target.progress, now]],
    };
  }

  const statusMsg = newStatus ? ` (ステータス: ${newStatus})` : '';
  notices.unshift(`✅ ${target.id} "${target.name}" を更新しました${statusMsg}`);
  return { data, message: notices.join('\n') };
}

async function applyUpdates(updates) {
  const spreadsheetId = resolveSpreadsheetId();
  const tasks = await loadTasks(spreadsheetId);
  const now = timestamp();
  const plans = updates.map((update) => planUpdate(tasks, update, now));
  const data = plans.map((p) => p.data).filter(Boolean);

  if (data.length > 0) {
    const sheets = await getSheets();
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: { valueInputOption: 'USER_ENTERED', data },
    });
  }

  for (const plan of plans) console.log(plan.message ?? `⚠️ ${plan.error}`);
  if (plans.some((p) => p.error)) process.exitCode = 1;
  return data.length;
}

async function batchUpdate(updatesJson) {
  let updates;
  try {
    updates = JSON.parse(updatesJson);
  } catch {
    console.error('エラー: JSON解析に失敗しました');
    process.exit(1);
  }

  if (!Array.isArray(updates) || updates.length === 0) {
    console.error('エラー: 空の更新配列です');
    process.exit(1);
  }

  const count = await applyUpdates(updates);
  console.log(`\n合計: ${count}件 更新`);
}

async function addTask(name, category, priority, dueDate, assignee, force) {
  name = normalizeText(name);
  category = normalizeText(category);
  const spreadsheetId = resolveSpreadsheetId();
  const tasks = await loadTasks(spreadsheetId);

  const similar = force ? [] : findSimilar(tasks, name);
  if (similar.length > 0) {
    console.error(
      [
        `追加していません。"${name}" と似たタスクがあります:`,
        ...similar.map((t) => '  ' + formatTaskLine(tasks, t)),
        'get-task で内容を確認し、同じ作業なら update-progress でそのタスクに追記してください。',
        '明らかに別の作業の場合だけ、同じ add-task に --force を付けて追加してください。',
      ].join('\n'),
    );
    process.exitCode = 1;
    return;
  }

  const newId = nextTaskId(tasks);
  const now = timestamp();

  const sheets = await getSheets();
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${SHEET_NAME}!A:I`,
    valueInputOption: 'USER_ENTERED',
    requestBody: {
      values: [
        [
          newId,
          name,
          category || '',
          priority || '中',
          dueDate || '',
          assignee || '',
          '未着手',
          '',
          now,
        ],
      ],
    },
  });

  console.log(`✅ タスク "${name}" (ID: ${newId}) を追加しました`);
}

// CLI dispatch
const [, , command, ...args] = process.argv;

try {
  if (command === 'get-tasks') {
    await listTasks({ includeAll: false });
  } else if (command === 'get-all-tasks') {
    await listTasks({ includeAll: true });
  } else if (command === 'get-task') {
    if (args.length === 0) {
      console.error('Usage: gsheets.js get-task <task-id> [task-id ...]');
      process.exit(1);
    }
    await getTask(args);
  } else if (command === 'update-status') {
    const [taskHint, newStatus] = args;
    if (!taskHint || !newStatus) {
      console.error('Usage: gsheets.js update-status <task-id> <status>');
      process.exit(1);
    }
    await applyUpdates([{ taskHint, status: newStatus }]);
  } else if (command === 'update-progress') {
    const [taskHint, progressNote, newStatus] = args;
    if (!taskHint || !progressNote) {
      console.error(
        'Usage: gsheets.js update-progress <task-id> <progress-note> [new-status]',
      );
      process.exit(1);
    }
    await applyUpdates([
      { taskHint, progress: progressNote, status: newStatus },
    ]);
  } else if (command === 'batch-update') {
    const [updatesJson] = args;
    if (!updatesJson) {
      console.error(
        'Usage: gsheets.js batch-update \'[{"taskHint":"...","progress":"...","status":"..."}]\'',
      );
      process.exit(1);
    }
    await batchUpdate(updatesJson);
  } else if (command === 'add-task') {
    const force = args.includes('--force');
    const [name, category, priority, dueDate, assignee] = args.filter(
      (a) => a !== '--force',
    );
    if (!name) {
      console.error(
        'Usage: gsheets.js add-task <name> [category] [priority] [due-date] [assignee] [--force]',
      );
      process.exit(1);
    }
    await addTask(name, category, priority, dueDate, assignee, force);
  } else {
    console.error(
      '\u30b3\u30de\u30f3\u30c9: get-tasks | get-all-tasks | get-task | update-status | update-progress | batch-update | add-task',
    );
    process.exit(1);
  }
} catch (err) {
  console.error('\u30a8\u30e9\u30fc:', err.message);
  process.exit(1);
}
