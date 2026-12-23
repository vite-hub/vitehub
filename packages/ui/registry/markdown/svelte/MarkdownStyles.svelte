<script lang="ts">
  import { criticCss, typesetCss } from "comark-ui";
</script>

<svelte:element this={"style"} data-comark-typeset="">{@html typesetCss + criticCss}</svelte:element>
