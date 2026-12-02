/** 串行任务队列：失败不阻塞后续任务；任务执行期间并发恒为 1。 */
export const createSerialQueue = () => {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(job: () => Promise<T>): Promise<T> => {
    const result = tail.then(job)
    tail = result.catch(() => {})
    return result
  }
}
