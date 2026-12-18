export const documentStubs = {
  RouterLink: true,
  ConsoleTooltip: { inheritAttrs: false, template: "<slot />" },
  ConsoleRelativeTime: { props: ["prefix"], template: "<span />" },
  ConsolePageHeader: { template: "<div class='mobile-header'><slot name='right' /></div>" },
  Workbench: { name: "Workbench", props: ["surfaces", "panelOpen", "surface"], template: `<div data-slot="workbench"><slot /><slot v-if="panelOpen" name="surface-browser" /><slot v-if="surfaces.some(item => item.id === 'social')" name="surface-social" /><slot name="surface-outline" /><slot name="surface-history" /></div>` },
  DocumentHeader: { template: "<header data-slot='document-header'><slot name='eyebrow' /><slot name='title' /><slot /><slot name='more' /><slot name='actions' /></header>" },
  DocumentHeaderRow: { template: "<div data-slot='document-header-row'><slot name='icon' /><slot /></div>" },
  ConsoleDocumentPill: { template: "<div data-slot='console-document-pill' />" },
}
