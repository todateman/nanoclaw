import { describe, expect, it } from 'vitest';

// Plain JS shipped in the agent image; loaded at run time so tsc skips it
const modulePath = '../container/agent-runner/gsheets-match.js';
const {
  findRedirect,
  findSimilar,
  findTask,
  formatTaskLine,
  nextTaskId,
  resolveTarget,
} = await import(modulePath);

const task = (id: string, name: string, progress = '', status = '進行中') => ({
  id,
  name,
  progress,
  status,
  category: 'メカ',
  priority: '中',
  dueDate: '',
  assignee: 'honey',
  updatedAt: '',
});

const tasks = [
  task('T0008', '2026年シーズン エンジンのメンテナンス', '2026/06/27：OH'),
  task('T0044', 'カウル前半分の作り直し・視界確保（茂木以降）'),
  task('T0051', 'DC12V安定化回路', '2026/08/16：検討\n以降、T0089'),
  task('T0076', '雨天視界改善（スクリーン改造・撥水加工）', 'T0044'),
  task('T0088', '2027年シーズン エンジンのメンテナンス', '2026/12/06：OH'),
  task('T0089', 'スターター駆動回路の新規設計・製作'),
];
const byId = (id: string) => tasks.find((t) => t.id === id)!;

describe('findRedirect', () => {
  it('reads the hand-written forms', () => {
    expect(findRedirect('T0005')).toBe('T0005');
    expect(findRedirect('2025/12/26：検討\nT0089で実施')).toBe('T0089');
    expect(findRedirect('以降、T0089\n2026/12/29：到着')).toBe('T0089');
  });

  it('ignores task numbers inside ordinary notes', () => {
    expect(findRedirect('2026/12/01：T0005の排気管を流用')).toBeNull();
    expect(findRedirect('  - T0005')).toBeNull();
  });
});

describe('resolveTarget', () => {
  it('follows the task number written in the progress column', () => {
    expect(resolveTarget(tasks, byId('T0051'), '2026/12/29：到着').id).toBe(
      'T0089',
    );
    expect(resolveTarget(tasks, byId('T0076')).id).toBe('T0044');
  });

  it('moves a note to the season running on its date', () => {
    const old = byId('T0008');
    expect(resolveTarget(tasks, old, '2026/12/27：調整').id).toBe('T0088');
    expect(resolveTarget(tasks, old, '2026/09/19：白煙').id).toBe('T0008');
  });

  it('stops on a redirect loop', () => {
    const loop = [task('T0001', 'a', 'T0002'), task('T0002', 'b', 'T0001')];
    expect(resolveTarget(loop, loop[0]).id).toBe('T0002');
  });
});

describe('findTask', () => {
  it('takes an ID or an unambiguous part of a name', () => {
    expect(findTask(tasks, 't0044').task.id).toBe('T0044');
    expect(findTask(tasks, 'DC12V').task.id).toBe('T0051');
  });

  it('refuses a name that fits several tasks instead of taking the oldest', () => {
    const { task: found, error } = findTask(tasks, 'エンジンのメンテナンス');
    expect(found).toBeUndefined();
    expect(error).toContain('T0008');
    expect(error).toContain('T0088');
  });
});

describe('findSimilar', () => {
  it('finds the existing task for a reworded new one', () => {
    const ids = findSimilar(tasks, 'アッパーカウル改造による視界確保').map(
      (t: { id: string }) => t.id,
    );
    expect(ids[0]).toBe('T0044');
  });

  it('lets an unrelated task through', () => {
    expect(findSimilar(tasks, '保温用LLC配管接続の耐久性改善')).toEqual([]);
  });
});

describe('list output', () => {
  it('marks where to record', () => {
    expect(formatTaskLine(tasks, byId('T0051'))).toContain('記録先は T0089');
    expect(formatTaskLine(tasks, byId('T0008'))).toContain(
      '新シーズンは T0088',
    );
  });

  it('numbers a new task after the largest ID', () => {
    expect(nextTaskId(tasks)).toBe('T0090');
  });
});
