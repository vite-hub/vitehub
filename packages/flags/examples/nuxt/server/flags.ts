import { defineFlags } from "vite-hub/flags"

export default defineFlags({
  newEditor: {
    description: "The new editor.",
    default: false,
    public: true,
    userChoice: true,
  },
})
