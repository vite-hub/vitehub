import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

export default quiet([
  {
    name: "the example selects its pin and offers both text actions",
    run: async page => {
      const pin = page.locator('[data-slot="comment-pin"]')
      await pin.click()
      assert.equal(await pin.getAttribute("data-active"), "true")
      await pin.click()
      for (const action of ["comment", "suggest"]) {
        await page.locator(`[data-action="${action}"]`).click()
        assert.equal(await page.locator('[data-slot="example-comments-last"]').textContent(), action === "comment" ? "Comment" : "Suggest")
      }
    },
  },
])
