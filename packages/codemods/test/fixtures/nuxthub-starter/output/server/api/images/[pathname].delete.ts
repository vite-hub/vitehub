import { blob } from 'vite-hub/blob'

export default eventHandler(async (event) => {
  const { pathname } = event.context.params || {}

  const [error, result] = await blob.delete(pathname)
  if (error) throw error
  return result
})
