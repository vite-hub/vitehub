import { defineComponent, h, type PropType } from "vue";

import { WorkspaceTerminal } from "../../../../src/workspace/workspace-terminal.ts";
import { theme } from "../examples.ts";
import type { WorkspacePartFixture } from "../main.ts";

const component = defineComponent({
  props: { params: { required: true, type: Object as PropType<URLSearchParams> } },
  setup(props) {
    theme(props.params);
    return () => h(WorkspaceTerminal, { output: ["\x1b[30;43mWarning\x1b[0m\r\n\x1b[97;41mFAIL\x1b[0m"] });
  },
});

export default { component, ready: ".xterm-rows span" } satisfies WorkspacePartFixture;
