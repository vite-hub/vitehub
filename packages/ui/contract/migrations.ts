export type UISurfaceKind = "prop" | "event" | "slot" | "component" | "entry"
export type UIMigrationKind = UISurfaceKind | "removed"

export interface UIMigration {
  component: string
  from: string
  fromKind: UISurfaceKind
  to: string | null
  kind: UIMigrationKind
  note: string
}

export const uiMigrations: readonly UIMigration[] = [
  { component: "CopyButton", from: "icon", fromKind: "prop", to: "icon", kind: "slot", note: "Put the icon component in the `#icon` slot." },
  { component: "CopyButton", from: "ariaLabel", fromKind: "prop", to: "aria-label", kind: "prop", note: "Set `aria-label` as an attribute. It falls through to the button." },
  { component: "CopyButton", from: "variant", fromKind: "prop", to: "variant", kind: "prop", note: "Use `outline` in place of `soft` or `subtle`, and `ghost` in place of `link`." },
  { component: "CopyButton", from: "size", fromKind: "prop", to: "size", kind: "prop", note: "Use `md` in place of `lg` or `xl`." },
  { component: "PromptInput", from: "attachments", fromKind: "prop", to: null, kind: "removed", note: "Leave out `PromptInputAttach` in the composition to turn off files." },
  { component: "PromptInput", from: "attachVariant", fromKind: "prop", to: "variant", kind: "prop", note: "Set `variant` on `PromptInputAttach`." },
  { component: "PromptInput", from: "multiple", fromKind: "prop", to: "single", kind: "prop", note: "`:multiple=\"false\"` becomes `single`." },
  { component: "PromptInput", from: "filesDisabled", fromKind: "prop", to: null, kind: "removed", note: "Set `disabled` on `PromptInputAttach`." },
  { component: "PromptInput", from: "reload", fromKind: "event", to: "retry", kind: "event", note: "Listen to `@retry`." },

  { component: "DropField", from: "files", fromKind: "event", to: "select", kind: "event", note: "Listen to `@select`. The payload is `{ files }`." },
  { component: "HoldToDelete", from: "state", fromKind: "event", to: "change", kind: "event", note: "Listen to `@change`. The payload is `{ status }`." },
  { component: "RelativeTime", from: "tooltip", fromKind: "prop", to: "plain", kind: "prop", note: "`:tooltip=\"false\"` becomes `plain`." },
  { component: "DeviceFrame", from: "toolbar", fromKind: "prop", to: "bare", kind: "prop", note: "`:toolbar=\"false\"` becomes `bare`." },
  { component: "AvatarStack", from: "size", fromKind: "prop", to: "size", kind: "prop", note: "`size=\"default\"` becomes `size=\"md\"`." },
  { component: "AvatarStack", from: "variant", fromKind: "prop", to: "variant", kind: "prop", note: "`variant=\"default\"` becomes `variant=\"solid\"`." },
  { component: "FilterSearch", from: "size", fromKind: "prop", to: "size", kind: "prop", note: "`size=\"xl\"` becomes `size=\"lg\"`." },
  { component: "ChoicesInputClear", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "ChoicesInputField", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "Marker", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "Marker", from: "variant", fromKind: "prop", to: "variant", kind: "prop", note: "`\"default\"` becomes `\"ghost\"`, `\"border\"` becomes `\"outline\"`, and `\"separator\"` becomes a `MarkerSeparator` part." },
  { component: "MorphText", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "RollNumber", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "MotionList", from: "tag", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "AttachmentAction", from: "leading", fromKind: "slot", to: "default", kind: "slot", note: "Put the icon in the default slot. It replaces the X icon." },
  { component: "AttachmentAction", from: "trailing", fromKind: "slot", to: "default", kind: "slot", note: "Put the content in the default slot." },
  { component: "AttachmentAction", from: "*", fromKind: "slot", to: "default", kind: "slot", note: "The part is a plain button and no longer forwards Nuxt UI button slots. Use the default slot." },
  { component: "ChoicesInputField", from: "*", fromKind: "slot", to: "render", kind: "slot", note: "The part no longer forwards Nuxt UI input slots. Use the `#render` slot of ui-sdk to render your own input." },
  { component: "DeviceFrame", from: "toolbar-start", fromKind: "slot", to: "toolbar", kind: "slot", note: "Put a `DeviceFrameToolbar` in the `#toolbar` slot and use its `#start` slot." },
  { component: "DeviceFrame", from: "toolbar-end", fromKind: "slot", to: "toolbar", kind: "slot", note: "Put a `DeviceFrameToolbar` in the `#toolbar` slot and use its `#end` slot." },
  { component: "PromptInput", from: "files", fromKind: "slot", to: "default", kind: "slot", note: "Compose the parts in the default slot. `PromptInputAttachments` shows the files." },
  { component: "PromptInput", from: "actions", fromKind: "slot", to: "default", kind: "slot", note: "Compose the parts in the default slot. Put your actions in `PromptInputToolbar` in place of `PromptInputAttach`." },
  { component: "PromptInput", from: "footer-leading", fromKind: "slot", to: "default", kind: "slot", note: "Compose the parts in the default slot. Put the content in `PromptInputToolbar` before `PromptInputSubmit`." },
  { component: "PromptInput", from: "submit", fromKind: "slot", to: "default", kind: "slot", note: "Compose the parts in the default slot. Use `PromptInputSubmit` or your own button in `PromptInputToolbar`." },

  { component: "CodeBlock", from: "size", fromKind: "prop", to: "size", kind: "prop", note: "`size=\"default\"` becomes `size=\"md\"`." },
  { component: "CodeBlock", from: "variant", fromKind: "prop", to: "tone", kind: "prop", note: "`variant=\"destructive\"` becomes `tone=\"error\"`. Remove `variant=\"default\"`." },
  { component: "CodeBlockLine", from: "variant", fromKind: "prop", to: "kind", kind: "prop", note: "Use `kind` with the same value. Remove `variant=\"default\"`." },
  { component: "MarkdownEditor", from: "uploadError", fromKind: "event", to: "error", kind: "event", note: "Listen to `@error`. The payload is `{ error, file }`." },

  { component: "Bubble", from: "variant", fromKind: "prop", to: "variant", kind: "prop", note: "`\"default\"` becomes `\"solid\"`, `\"secondary\"` and `\"muted\"` become `\"soft\"`, and `\"tinted\"` becomes `variant=\"soft\" tone=\"info\"`." },
  { component: "BubbleContent", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "Attachment", from: "state", fromKind: "prop", to: "status", kind: "prop", note: "Use `status` with the same value." },
  { component: "Attachment", from: "size", fromKind: "prop", to: "size", kind: "prop", note: "`size=\"default\"` becomes `size=\"md\"`." },
  { component: "AttachmentMedia", from: "variant", fromKind: "prop", to: "kind", kind: "prop", note: "Use `kind` with the same value." },
  { component: "AttachmentTrigger", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "MessageScroller", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "MessageScroller", from: "autoScroll", fromKind: "prop", to: "manualScroll", kind: "prop", note: "`:auto-scroll=\"false\"` becomes `manual-scroll`." },
  { component: "MessageScrollerButton", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "MessageScrollerContent", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "MessageScrollerContent", from: "preserveScrollOnPrepend", fromKind: "prop", to: "jumpOnPrepend", kind: "prop", note: "`:preserve-scroll-on-prepend=\"false\"` becomes `jump-on-prepend`." },
  { component: "MessageScrollerItem", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },
  { component: "MessageScrollerViewport", from: "as", fromKind: "prop", to: "render", kind: "slot", note: "Use the `#render` slot of ui-sdk." },

  { component: "CommentSend", from: "CommentSend", fromKind: "component", to: null, kind: "removed", note: "Comments no longer has Send. Use Copy prompt on each open thread." },
  { component: "CommentComposer", from: "variant", fromKind: "prop", to: "mode", kind: "prop", note: "Use `mode` with the same value." },
  { component: "CommentComposer", from: "attachments", fromKind: "prop", to: null, kind: "removed", note: "Leave out the files part in the composition to turn off files." },
  { component: "CommentComposer", from: "autofocus", fromKind: "prop", to: "manualFocus", kind: "prop", note: "`:autofocus=\"false\"` becomes `manual-focus`." },
  { component: "CommentComposer", from: "guard", fromKind: "prop", to: "unguarded", kind: "prop", note: "`:guard=\"false\"` becomes `unguarded`." },
  { component: "CommentPanel", from: "variant", fromKind: "prop", to: "placement", kind: "prop", note: "Use `placement` with the same value." },
  { component: "CommentThread", from: "attachments", fromKind: "prop", to: null, kind: "removed", note: "Leave out the files part in the composition to turn off files." },
  { component: "CommentThread", from: "dismissible", fromKind: "prop", to: "persistent", kind: "prop", note: "`:dismissible=\"false\"` becomes `persistent`." },
  { component: "CommentPin", from: "n", fromKind: "prop", to: "number", kind: "prop", note: "Use `number` with the same value." },

  { component: "ChatSession", from: "*", fromKind: "slot", to: "default", kind: "slot", note: "No change in your code. `ChatSession` still passes every slot except `#header` and `#footer` to `Chat`, and the contract now lists them by name." },

  { component: "AgentSession", from: "defaultDetailsOpen", fromKind: "prop", to: "defaultDetailsClosed", kind: "prop", note: "`:default-details-open=\"false\"` becomes `default-details-closed`." },
  { component: "AgentSessionDetailsRow", from: "icon", fromKind: "prop", to: "icon", kind: "slot", note: "Put the icon component in the `#icon` slot." },
  { component: "AgentSessionDetailsRow", from: "tone", fromKind: "prop", to: "tone", kind: "prop", note: "`tone=\"default\"` and `tone=\"muted\"` become `tone=\"neutral\"`." },
  { component: "Workspace", from: "share", fromKind: "prop", to: "private", kind: "prop", note: "`:share=\"false\"` becomes `private`." },
  { component: "WorkspaceBootStatus", from: "online", fromKind: "prop", to: "offline", kind: "prop", note: "`:online=\"false\"` becomes `offline`." },
  { component: "WorkspaceBootStatus", from: "retry-install", fromKind: "event", to: "retry", kind: "event", note: "Listen to `@retry`. The payload `{ step }` names the step." },
  { component: "WorkspaceBootStatus", from: "show-output", fromKind: "event", to: "show", kind: "event", note: "Listen to `@show`." },
  { component: "ConnectPanel", from: "empty", fromKind: "prop", to: "emptyLabel", kind: "prop", note: "Use `empty-label` with the same text." },
  { component: "ConnectPanel", from: "oauth", fromKind: "event", to: "authorize", kind: "event", note: "Listen to `@authorize`." },
  { component: "ConnectPanel", from: "copy-command", fromKind: "event", to: "copy", kind: "event", note: "Listen to `@copy`." },
  { component: "ConnectPanel", from: "remove-all", fromKind: "event", to: "clear", kind: "event", note: "Listen to `@clear`." },
  { component: "ConnectProviderRow", from: "oauth", fromKind: "event", to: "authorize", kind: "event", note: "Listen to `@authorize`." },
  { component: "ConnectProviderRow", from: "copy-command", fromKind: "event", to: "copy", kind: "event", note: "Listen to `@copy`." },
  { component: "BrowserSupportNotice", from: "copied", fromKind: "event", to: "copy", kind: "event", note: "Listen to `@copy`. The payload is `{ url }`." },

  { component: "createViteHubUI", from: "components", fromKind: "prop", to: null, kind: "removed", note: "The parts always render the ui-sdk components and ignore Nuxt UI components. Remove `components`." },
  { component: "createViteHubUI", from: "components.UIcon", fromKind: "prop", to: "iconComponent", kind: "prop", note: "Pass your icon component as `iconComponent`. It gets the icon name in its `name` prop. Without it, the parts draw their Lucide icons." },
  { component: "ViteHubUIComponents", from: "ViteHubUIComponents", fromKind: "component", to: null, kind: "removed", note: "The type of the removed `components` option. Remove it." },
  { component: "ViteHubUIComponentName", from: "ViteHubUIComponentName", fromKind: "component", to: null, kind: "removed", note: "The type of the removed `components` option. Remove it." },
  { component: "uiSdkComponents", from: "uiSdkComponents", fromKind: "component", to: null, kind: "removed", note: "The parts use the ui-sdk components by default. Remove `components: uiSdkComponents`." },
  { component: "vitehubTheme", from: "vitehubTheme", fromKind: "component", to: null, kind: "removed", note: "The parts do not read the Nuxt UI app config. Keep your own `ui` in `app.config.ts`, and load the kit styles for the parts." },
  { component: "theme.css", from: "./theme.css", fromKind: "entry", to: "@vite-hub/kit/styles/tokens.css", kind: "entry", note: "Load `@vite-hub/kit/styles/tokens.css` and `@vite-hub/kit/styles/default.css`. Next to Nuxt UI, load `default.scoped.css` and put the parts in a `ui-sdk` element." },
]
