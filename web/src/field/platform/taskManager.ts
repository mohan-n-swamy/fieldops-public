// Task registry for browser/PWA foreground location loop (mirrors expo-task-manager shape).
type Executor = (body: { data: unknown; error: null; executionInfo: { eventId: string; taskName: string } }) => void | Promise<void>;

const tasks = new Map<string, Executor>();

export const defineTask = (name: string, fn: Executor): void => { tasks.set(name, fn); };
export const isAvailableAsync = async (): Promise<boolean> => true;
export const run = (name: string, data: unknown): void | Promise<void> =>
  tasks.get(name)?.({ data, error: null, executionInfo: { eventId: String(Date.now()), taskName: name } });
