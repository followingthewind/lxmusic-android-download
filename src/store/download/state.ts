export interface InitState {
  list: LX.Download.ListItem[]
}

const state: InitState = { list: [] }
type Listener = () => void
const listeners = new Set<Listener>()
const structureListeners = new Set<Listener>()
const countListeners = new Set<Listener>()
const taskListeners = new Map<string, Set<Listener>>()
const tasks = new Map<string, LX.Download.ListItem>()
let taskSnapshots = new Map<string, LX.Download.ListItem>()
let ids: string[] = Object.freeze([]) as unknown as string[]
let counts: Readonly<{ total: number, completed: number, active: number }> = Object.freeze({ total: 0, completed: 0, active: 0 })
let version = 0
let snapshot: LX.Download.ListItem[] | undefined
let pending = false
let structureDirty = false
let countDirty = false
let dirtyIds = new Set<string>()

const listen = (set: Set<Listener>, listener: Listener) => {
  set.add(listener)
  return () => { set.delete(listener) }
}
export const subscribe = (listener: Listener) => listen(listeners, listener)
export const subscribeStructure = (listener: Listener) => listen(structureListeners, listener)
export const subscribeCount = (listener: Listener) => listen(countListeners, listener)
export const subscribeTask = (id: string, listener: Listener) => {
  let set = taskListeners.get(id)
  if (!set) taskListeners.set(id, set = new Set())
  const unsubscribe = listen(set, listener)
  return () => {
    unsubscribe()
    if (!set.size && taskListeners.get(id) === set) taskListeners.delete(id)
  }
}

// Swap the pending batch before invoking callbacks so reentrant writes get a new batch.
const scheduleNotify = () => {
  if (pending) return
  pending = true
  void Promise.resolve().then(() => {
    pending = false
    const changed = dirtyIds
    const notifyStructure = structureDirty
    const notifyCount = countDirty
    dirtyIds = new Set()
    structureDirty = countDirty = false
    for (const listener of listeners) listener()
    if (notifyStructure) for (const listener of structureListeners) listener()
    if (notifyCount) for (const listener of countListeners) listener()
    for (const id of changed) {
      const set = taskListeners.get(id)
      if (set) for (const listener of set) listener()
    }
  })
}
export const getVersion = () => version
export const bumpVersion = () => {
  version++
  snapshot = undefined
  scheduleNotify()
}
export const getStructureSnapshot = () => ids
export const getCountSnapshot = () => counts
export const getTaskSnapshot = (id: string) => taskSnapshots.get(id)
// Legacy consumers explicitly requesting the full list pay for materialization once per version.
export const getSnapshot = () => {
  if (!snapshot) snapshot = Object.freeze(ids.map(id => taskSnapshots.get(id)!)) as unknown as LX.Download.ListItem[]
  return snapshot
}

// Tasks contain plain persisted data. Clone nested metadata too: core mutates it in place.
const immutableCopy = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return Object.freeze(value.map(item => immutableCopy(item))) as unknown as T
  const copy: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) copy[key] = immutableCopy(item)
  return Object.freeze(copy) as T
}
const isCompleted = (task: LX.Download.ListItem) => task.status == 'completed' && !task.processing
const setCounts = (total: number, completed: number) => {
  if (counts.total == total && counts.completed == completed) return
  counts = Object.freeze({ total, completed, active: total - completed })
  countDirty = true
}

export const updateTaskSnapshot = (task: LX.Download.ListItem) => {
  // Identity, not merely ID, rejects late callbacks from removed/replaced tasks in O(1).
  if (tasks.get(task.id) !== task) return
  const previous = taskSnapshots.get(task.id)!
  const next = immutableCopy(task)
  taskSnapshots.set(task.id, next)
  setCounts(counts.total, counts.completed + Number(isCompleted(next)) - Number(isCompleted(previous)))
  dirtyIds.add(task.id)
  bumpVersion()
}

export const setSnapshot = (list: LX.Download.ListItem[], changedTask?: LX.Download.ListItem) => {
  if (changedTask) {
    updateTaskSnapshot(changedTask)
    return
  }
  // Structural changes / explicit refresh may scan the list. Enforce one live identity per ID.
  const nextTasks = new Map<string, LX.Download.ListItem>()
  for (const task of list) nextTasks.set(task.id, task)
  const nextIds = Array.from(nextTasks.keys())
  const nextSnapshots = new Map<string, LX.Download.ListItem>()
  let completed = 0
  for (const [id, task] of nextTasks) {
    const next = immutableCopy(task)
    nextSnapshots.set(id, next)
    dirtyIds.add(id)
    if (isCompleted(next)) completed++
  }
  for (const id of tasks.keys()) if (!nextTasks.has(id)) dirtyIds.add(id)
  if (ids.length != nextIds.length || ids.some((id, index) => id != nextIds[index])) {
    ids = Object.freeze(nextIds) as unknown as string[]
    structureDirty = true
  }
  tasks.clear()
  for (const [id, task] of nextTasks) tasks.set(id, task)
  state.list = Array.from(nextTasks.values())
  taskSnapshots = nextSnapshots
  setCounts(nextTasks.size, completed)
  bumpVersion()
}

export default state
