export interface SprintTaskSummary {
  id: string;
  status: string;
  estimateHours?: number | null;
}

export interface SprintRolloverPlan {
  completedIds: string[];
  rolloverIds: string[];
  remainingHours: number;
  completionRate: number;
}

const COMPLETED = new Set(["done", "closed"]);

export function planSprintRollover(tasks: readonly SprintTaskSummary[]): SprintRolloverPlan {
  const completedIds: string[] = [];
  const rolloverIds: string[] = [];
  let remainingHours = 0;

  for (const task of tasks) {
    if (COMPLETED.has(task.status)) {
      completedIds.push(task.id);
    } else {
      rolloverIds.push(task.id);
      remainingHours += Math.max(0, task.estimateHours ?? 0);
    }
  }

  const total = tasks.length;
  const completionRate = total === 0 ? 100 : Math.round((completedIds.length / total) * 100);
  return { completedIds, rolloverIds, remainingHours, completionRate };
}
