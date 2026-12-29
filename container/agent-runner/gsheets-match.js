/**
 * Task matching rules for gsheets.js (pure functions, no I/O).
 *
 * A task is { id, name, category, priority, dueDate, assignee, status,
 * progress, updatedAt }.
 */

export const DONE_STATUSES = ['完了', '中止', 'done', 'canceled', 'cancelled'];

const TASK_ID = /^T\d{4,}$/i;

// A progress line that only says where the task is tracked now, as the team
// writes it by hand: "T0005", "T0089で実施", "以降、T0089". Task numbers inside
// an ordinary progress note do not match.
const REDIRECT_LINE =
  /^(?:→\s*)?(?:以降[、,：:]?\s*)?(T\d{4,})\s*(?:(?:で|に|へ)(?:実施|対応|統合|移行|記載|継続|管理)|を?参照)?[。.]?\s*$/;

// "2027年シーズン エンジン…" is the yearly successor of "2026年シーズン エンジン…"
const SEASON_NAME = /^(\d{4})年(?:シーズン)?\s*(.+)$/;

const ENTRY_DATE = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/;

function dateValue(text) {
  const m = String(text || '').match(ENTRY_DATE);
  return m ? +m[1] * 10000 + +m[2] * 100 + +m[3] : null;
}

function formatDate(value) {
  const s = String(value);
  return `${s.slice(0, 4)}/${s.slice(4, 6)}/${s.slice(6, 8)}`;
}

function entryDates(progress) {
  return String(progress || '')
    .split('\n')
    .map(dateValue)
    .filter((d) => d !== null);
}

/** The task number this task's progress column points to, or null. */
export function findRedirect(progress) {
  let target = null;
  for (const line of String(progress || '').split('\n')) {
    const m = line.match(REDIRECT_LINE);
    if (m) target = m[1].toUpperCase();
  }
  return target;
}

/** Later-year tasks with the same name, newest first. */
function laterSeasons(tasks, task) {
  const own = task.name.match(SEASON_NAME);
  if (!own) return [];
  return tasks
    .map((t) => ({ task: t, m: t.name.match(SEASON_NAME) }))
    .filter(({ m }) => m && m[2] === own[2] && +m[1] > +own[1])
    .sort((a, b) => +b.m[1] - +a.m[1])
    .map(({ task: t }) => t);
}

// The day work on a task began: its first entry, else the day it was added
function startDate(task) {
  const dates = entryDates(task.progress);
  return dates.length ? Math.min(...dates) : dateValue(task.updatedAt);
}

/**
 * Where a progress note aimed at `task` belongs: follow hand-written task
 * numbers, then move to the latest season already running on the note's date.
 */
export function resolveTarget(tasks, task, note = '') {
  const noteDate = dateValue(note);
  const seen = new Set([task.id]);
  let current = task;
  for (;;) {
    const redirect = findRedirect(current.progress);
    let next = redirect && tasks.find((t) => t.id === redirect);
    if (!next) {
      next = laterSeasons(tasks, current).find(
        (t) => noteDate === null || (startDate(t) ?? 0) <= noteDate,
      );
    }
    if (!next || seen.has(next.id)) return current;
    seen.add(next.id);
    current = next;
  }
}

// Kanji/katakana pairs and latin words. Hiragana and punctuation are skipped
// because particles would make unrelated names look alike.
function terms(name) {
  const result = new Set();
  const runs =
    name
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{Script=Han}\p{Script=Katakana}ー々]+|[a-z0-9]+/gu) || [];
  for (const run of runs) {
    if (/^[a-z0-9]+$/.test(run)) {
      if (run.length > 1) result.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) result.add(run.slice(i, i + 2));
    }
  }
  return result;
}

/** Tasks whose names are close to `name`, closest first. */
export function findSimilar(tasks, name, limit = 6) {
  const wanted = terms(name);
  return tasks
    .map((task) => {
      const own = terms(task.name);
      let shared = 0;
      for (const term of wanted) if (own.has(term)) shared++;
      const score = shared / (Math.min(wanted.size, own.size) || 1);
      return { task, shared, score };
    })
    .filter((c) => c.shared >= 2 && c.score >= 0.3)
    .sort((a, b) => b.score - a.score || b.shared - a.shared)
    .slice(0, limit)
    .map((c) => c.task);
}

/** One line per task, short enough for the whole sheet to fit in one result. */
export function formatTaskLine(tasks, task) {
  const fields = [
    task.id,
    task.status,
    task.category,
    task.priority,
    task.dueDate,
    task.assignee,
    task.name.replace(/\s*\n\s*/g, ' '),
  ];
  const dates = entryDates(task.progress);
  if (dates.length) fields.push(`最終記録 ${formatDate(Math.max(...dates))}`);
  const redirect = findRedirect(task.progress);
  const [season] = laterSeasons(tasks, task);
  if (redirect) fields.push(`→ 記録先は ${redirect}`);
  else if (season) fields.push(`→ 新シーズンは ${season.id}`);
  return fields.join(' | ');
}

/**
 * Find the one task a hint names: a task ID, or a part of a name that only one
 * task contains. Returns { task } or { error } listing the candidates.
 */
export function findTask(tasks, hint) {
  const wanted = String(hint || '').trim();
  if (TASK_ID.test(wanted)) {
    const task = tasks.find((t) => t.id === wanted.toUpperCase());
    return task ? { task } : { error: `タスクが見つかりません: "${wanted}"` };
  }

  let matches = wanted ? tasks.filter((t) => t.name.includes(wanted)) : [];
  const exact = matches.filter((t) => t.name === wanted);
  if (exact.length === 1) matches = exact;
  if (matches.length === 1) return { task: matches[0] };

  const candidates = matches.length ? matches : findSimilar(tasks, wanted);
  const reason = matches.length
    ? `"${wanted}" は複数のタスクに当てはまります`
    : `タスクが見つかりません: "${wanted}"`;
  const list = candidates.map((t) => '  ' + formatTaskLine(tasks, t));
  return {
    error: [`${reason}。タスクID（T0000）で指定してください。`, ...list].join(
      '\n',
    ),
  };
}

/** The ID after the largest one in use. */
export function nextTaskId(tasks) {
  const used = tasks.map((t) => Number(t.id.slice(1)) || 0);
  return `T${String(Math.max(0, ...used) + 1).padStart(4, '0')}`;
}
