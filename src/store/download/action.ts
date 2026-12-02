import state, { setSnapshot, updateTaskSnapshot } from './state'

export default {
  /**
   * 覆盖全部下载任务
   */
  setList(list: LX.Download.ListItem[]) {
    setSnapshot(list)
  },
  /**
   * 添加下载任务
   * @param tasks 任务
   * @param locationType 添加位置
   */
  addTasks(tasks: LX.Download.ListItem[], locationType: LX.AddMusicLocationType) {
    if (!tasks.length) return
    const incomingIds = new Set(tasks.map(task => task.id))
    const remaining = state.list.filter(task => !incomingIds.has(task.id))
    setSnapshot(locationType == 'top' ? [...tasks, ...remaining] : [...remaining, ...tasks])
  },
  /**
   * 移除下载任务
   */
  removeTasks(ids: string[]) {
    const idSet = new Set(ids)
    state.list = state.list.filter(task => !idSet.has(task.id))
    setSnapshot(state.list)
  },
  /**
   * 更新单个任务（进度、状态等）
   * core 中是原地修改任务对象，这里刷新快照即可
   */
  updateTask(task: LX.Download.ListItem) {
    updateTaskSnapshot(task)
  },
  /**
   * 清空已完成任务
   */
  clearCompleted() {
    state.list = state.list.filter(task => task.status != 'completed' || task.processing)
    setSnapshot(state.list)
  },
  /**
   * 仅通知刷新（任务对象已在原地被修改时使用）
   */
  refresh() {
    setSnapshot(state.list)
  },
}
