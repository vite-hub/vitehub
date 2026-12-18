<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { MotionList } from "@vite-hub/ui";
import { computed, ref, useTemplateRef } from "vue";

import { consoleErrorMessage } from "../client/documents";
import { consoleAspectRatio, consoleCropName, consoleFocalCropPosition, consoleMediaAspects, consoleMediaFileUrl, consoleMediaVariantUrl } from "../client/media-library";
import { useConsoleToast } from "../client/toast";

import type { ConsoleMediaClient, ConsoleMediaFile } from "../client/media-library";
import ConsoleCodeText from "./console-code-text.vue";
import ConsoleEmpty from "./console-empty.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleMenu from "./console-menu.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleSelect from "./console-select.vue";

const props = defineProps<{
  client: ConsoleMediaClient;
  disabled?: boolean;
  file: ConsoleMediaFile;
  served: string | null;
}>();

const emit = defineEmits<{ updated: [file: ConsoleMediaFile] }>();

const toast = useConsoleToast();
const screens = ref({ ...props.file.screens });
const quality = ref(props.file.quality);
const screenName = ref("");
const screenWidth = ref<number>();
const screenKeys = computed(() => Object.keys(screens.value));
const extraName = computed(() => consoleCropName(screenName.value));
const changed = computed(() => quality.value !== props.file.quality
  || screenKeys.value.length !== Object.keys(props.file.screens ?? {}).length
  || screenKeys.value.some(name => screens.value[name] !== props.file.screens?.[name]));
const duplicate = computed(() => new Set(Object.values(screens.value)).size !== screenKeys.value.length);
const addingScreen = ref(false);

function addScreen(): void {
  if (!extraName.value || !screenWidth.value || Object.hasOwn(screens.value, extraName.value)) return;
  screens.value[extraName.value] = screenWidth.value;
  screenName.value = "";
  screenWidth.value = undefined;
  addingScreen.value = false;
}

async function saveScreens(): Promise<void> {
  if (duplicate.value || busy.value || addingScreen.value || !changed.value || props.disabled) return;
  const patch = { screens: { ...screens.value }, quality: quality.value };
  if (await run("screens", () => props.client.update(props.file.pathname, patch), "Couldn't save the versions.")) {
    toast.show({ title: "Screen versions saved" });
  }
}

const crops = computed(() => Object.entries(props.file.crops ?? {}).map(([name, crop]) => ({ name, ...crop, ratio: consoleAspectRatio(crop.aspect) ?? 1 })));
const originalUrl = computed(() => consoleMediaFileUrl(props.file, props.served));
const busy = ref<string>();
const adding = ref(false);
const newName = ref("");
const newAspect = ref("4:5");
const customAspect = ref("");
const aspectItems = [...consoleMediaAspects.map(entry => ({ label: `${entry.aspect} · ${entry.label}`, value: entry.aspect })), { label: "Custom…", value: "custom" }];
const nameValue = computed(() => consoleCropName(newName.value));
const aspectValue = computed(() => (newAspect.value === "custom" ? customAspect.value.trim() : newAspect.value));
const nameTaken = computed(() => Boolean(nameValue.value && props.file.crops?.[nameValue.value]));
const canAdd = computed(() => Boolean(nameValue.value) && !nameTaken.value && Boolean(consoleAspectRatio(aspectValue.value)));
const upload = useTemplateRef<HTMLInputElement>("upload");
const replacementName = ref("");

function chooseReplacement(name: string): void {
  replacementName.value = name;
  upload.value?.click();
}

function variant(crop: (typeof crops.value)[number]): string | undefined {
  if (!originalUrl.value) return undefined;
  return consoleMediaVariantUrl(originalUrl.value, { crop: crop.name, version: `${props.file.updatedAt}`, width: 256 });
}

async function run(name: string, action: () => Promise<ConsoleMediaFile>, failure: string): Promise<boolean> {
  busy.value = name;
  try {
    emit("updated", await action());
    return true;
  }
  catch (error) {
    toast.error(`${failure} ${consoleErrorMessage(error, "Try again.")}`);
    return false;
  }
  finally {
    busy.value = undefined;
  }
}

async function add(): Promise<void> {
  if (!canAdd.value) return;
  const name = nameValue.value;
  const added = await run(name, () => props.client.update(props.file.pathname, { crops: { [name]: { aspect: aspectValue.value } } }), "Couldn't add the crop.");
  if (!added) return;
  newName.value = "";
  adding.value = false;
  toast.show({ title: `Crop ${name} added` });
}

async function replace(name: string, event: Event): Promise<void> {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const done = await run(name, async () => (await props.client.upload(file, { crop: { name, pathname: props.file.pathname } })).file, "Couldn't upload the replacement.");
  if (done) toast.show({ title: `Replacement for ${name} uploaded` });
}

async function removeReplacement(name: string): Promise<void> {
  const done = await run(name, () => props.client.removeCropReplacement(props.file.pathname, name), "Couldn't remove the replacement.");
  if (done) toast.show({ title: `${name} crops the original again` });
}

async function remove(name: string): Promise<void> {
  const done = await run(name, () => props.client.update(props.file.pathname, { crops: { [name]: null } }), "Couldn't delete the crop.");
  if (done) toast.show({ title: `Crop ${name} deleted` });
}
</script>

<template>
  <div class="grid gap-2">
    <input ref="upload" type="file" accept="image/jpeg,image/png,image/webp,image/avif" class="hidden" aria-label="Replacement image" :disabled="disabled || !!busy" @change="replace(replacementName, $event)">
    <form v-if="file.screens" class="grid gap-3" @submit.prevent="saveScreens">
      <p class="text-xs text-muted">Set the maximum viewport width in pixels. The widest version also covers larger screens.</p>
      <fieldset class="grid min-w-0 gap-2" :disabled="disabled || !!busy">
        <div v-for="name in screenKeys" :key="name" class="flex items-center gap-2">
          <img
            v-if="originalUrl"
            :src="file.crops?.[name] ? consoleMediaVariantUrl(originalUrl, { crop: name, version: file.updatedAt, width: 128 }) : originalUrl"
            alt=""
            class="size-9 shrink-0 rounded object-cover"
          >
          <div class="grid min-w-0 flex-1">
            <span class="truncate text-sm capitalize" :title="name">{{ name }}</span>
            <span class="text-xs text-muted">{{ file.crops?.[name]?.replacement ? 'Custom image' : file.optimizedScreens?.includes(name) ? 'WebP' : 'Original' }}</span>
          </div>
          <ConsoleInput v-model="screens[name]" class="w-20" type="number" min="1" max="10000" required :aria-label="`${name} width in pixels`" />
          <ConsoleMenu
            v-if="!disabled"
            :items="[
              [
                { label: 'Choose file…', icon: 'i-lucide-upload', onSelect: () => chooseReplacement(name) },
                ...(file.crops?.[name]?.replacement ? [{ label: 'Use original', icon: 'i-lucide-undo', onSelect: () => removeReplacement(name) }] : []),
              ],
              ...(screenKeys.length > 1 ? [[{ label: 'Remove screen', icon: 'i-lucide-minus', onSelect: () => delete screens[name] }]] : []),
            ]"
          >
            <Button type="button" data-variant="ghost" data-size="xs" data-square :aria-label="`Actions for ${name}`"><Icon name="i-lucide-ellipsis" data-slot="leadingIcon" /></Button>
          </ConsoleMenu>
        </div>
        <p v-if="duplicate" role="alert" class="text-xs text-error">Give each screen a different width.</p>
        <Button v-if="!disabled && screenKeys.length < 8 && !addingScreen" type="button" data-variant="ghost" data-size="xs" class="w-fit" @click="addingScreen = true"><Icon name="i-lucide-plus" data-slot="leadingIcon" /><span data-slot="label">Add screen</span></Button>
        <div v-if="addingScreen" class="flex items-center gap-1">
          <ConsoleInput v-model="screenName" class="min-w-0 flex-1" placeholder="Wide" aria-label="Screen name" autofocus />
          <ConsoleInput v-model="screenWidth" class="w-20" type="number" min="1" max="10000" placeholder="px" aria-label="Screen width in pixels" />
          <Button type="button" data-size="xs" data-variant="outline" :disabled="!extraName || Object.hasOwn(screens, extraName) || !screenWidth || screenWidth < 1 || screenWidth > 10000" @click="addScreen"><span data-slot="label">Add</span></Button>
          <Button type="button" data-variant="ghost" data-size="xs" data-square aria-label="Cancel new screen" @click="addingScreen = false"><Icon name="i-lucide-x" data-slot="leadingIcon" /></Button>
        </div>
        <label v-if="file.quality" class="flex items-center justify-between text-xs text-muted">
          WebP quality (1–100)
          <ConsoleInput v-model="quality" type="number" min="1" max="100" required class="w-20" />
        </label>
        <p v-else-if="file.optimizedScreens" class="text-xs text-muted">
          {{ file.optimizedScreens.length ? 'Lossless WebP uses a fixed quality.' : 'The image processor cannot resize these files. Each screen uses its source file.' }}
        </p>
        <ConsoleTooltip v-else text="Set blob.images.onUpload to true with an image transformer to prepare WebP files. The original stays in Blob.">
          <span tabindex="0" class="flex w-fit items-center gap-1 text-xs text-muted"><Icon name="i-lucide-info" class="size-3.5" />Automatic optimization is off</span>
        </ConsoleTooltip>
        <Button v-if="changed" type="submit" class="justify-self-end" data-variant="solid" data-size="xs" :disabled="duplicate || addingScreen"><span data-slot="label">{{ busy ? 'Saving…' : 'Save versions' }}</span></Button>
      </fieldset>
    </form>
    <ConsoleEmpty v-if="!file.screens && !crops.length && !adding" variant="naked" size="xs" icon="i-lucide-crop" title="No crops yet">
      <template #description><ConsoleCodeText text="Add one for each layout that needs its own framing, such as `mobile` at 4:5." /></template>
    </ConsoleEmpty>
    <MotionList v-if="crops.length" class="divide-y divide-default rounded-lg border border-default">
      <template #render="{ props, children }">
        <ul v-bind="props"><component :is="children" /></ul>
      </template>
      <li v-for="crop in crops" :key="crop.name" class="flex items-center gap-3 p-2">
        <div class="h-14 max-w-20 shrink-0 overflow-hidden rounded-md bg-elevated" :style="{ aspectRatio: String(crop.ratio), background: file.color }">
          <img
            v-if="variant(crop)"
            :src="variant(crop)"
            alt=""
            class="size-full object-cover"
            :style="crop.replacement ? undefined : { objectPosition: consoleFocalCropPosition(crop.focal ?? file.focal, file, crop.ratio) }"
          >
        </div>
        <div class="grid min-w-0 flex-1 gap-0.5">
          <p class="flex min-w-0 items-baseline gap-2">
            <span class="truncate font-mono text-xs text-highlighted">{{ crop.name }}</span>
            <span class="text-xs text-dimmed tabular-nums">{{ crop.aspect }}</span>
          </p>
          <p class="truncate text-xs text-muted">
            <template v-if="crop.replacement">
              Replacement<template v-if="crop.replacement.width"> · {{ crop.replacement.width }}×{{ crop.replacement.height }}</template>
            </template>
            <template v-else>From the focal point</template>
          </p>
        </div>
        <ConsoleMenu
          :disabled="disabled"
          :content="{ align: 'end' }"
          :items="[
            [
              { label: crop.replacement ? 'Upload another replacement' : 'Upload replacement', icon: 'i-lucide-upload', onSelect: () => chooseReplacement(crop.name) },
              ...(crop.replacement ? [{ label: 'Use the focal point', icon: 'i-lucide-crosshair', onSelect: () => removeReplacement(crop.name) }] : []),
            ],
            [{ label: 'Delete crop', icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => remove(crop.name) }],
          ]"
        >
          <Button
            :aria-label="`Actions for crop ${crop.name}`"
            data-variant="ghost"
            data-size="xs"
            data-square
            :disabled="disabled || (busy === crop.name)"
            :aria-busy="(busy === crop.name) || undefined"
          >
            <Icon v-if="busy === crop.name" name="i-lucide-loader-circle" data-slot="spinner" />
            <Icon v-else name="i-lucide-ellipsis" data-slot="leadingIcon" />
          </Button>
        </ConsoleMenu>
      </li>
    </MotionList>

    <form v-if="adding" class="grid gap-2 rounded-lg border border-default p-2" @submit.prevent="add">
      <div class="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
        <ConsoleInput v-model="newName" class="font-mono" placeholder="mobile" aria-label="Crop name" autofocus />
        <ConsoleSelect v-model="newAspect" class="w-36" :items="aspectItems" aria-label="Aspect ratio" />
      </div>
      <ConsoleInput v-if="newAspect === 'custom'" v-model="customAspect" class="font-mono" placeholder="3:2" aria-label="Custom aspect ratio" />
      <p v-if="nameTaken" class="text-xs text-error">A crop named {{ nameValue }} exists.</p>
      <p v-else-if="newName && nameValue !== newName" class="text-xs text-dimmed">Saved as <span class="font-mono">{{ nameValue }}</span>.</p>
      <div class="flex justify-end gap-2">
        <Button data-variant="ghost" data-size="xs" @click="adding = false"><span data-slot="label">Cancel</span></Button>
        <Button data-variant="solid" data-size="xs" type="submit" :disabled="!canAdd || (busy === nameValue)" :aria-busy="(busy === nameValue) || undefined"><Icon v-if="busy === nameValue" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Add crop</span></Button>
      </div>
    </form>
    <Button v-else-if="!disabled" class="w-fit" data-variant="outline" data-size="xs" @click="adding = true"><Icon name="i-lucide-plus" data-slot="leadingIcon" /><span data-slot="label">Add crop</span></Button>
  </div>
</template>
