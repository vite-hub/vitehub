export function untilQuiet(page, ms = 900) {
  return page.evaluate(wait => new Promise((resolve) => {
    let timer
    const finish = () => {
      observer.disconnect()
      resolve()
    }
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(finish, wait)
    }
    const observer = new MutationObserver(arm)
    observer.observe(document.body, { attributes: true, characterData: true, childList: true, subtree: true })
    arm()
  }), ms)
}
