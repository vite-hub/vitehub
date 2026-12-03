import { digest } from "../../utils/digest"

export const retries = { limit: 3, delay: "40 seconds", backoff: "constant" } as const
export const timeout = "25 seconds"

export default digest
