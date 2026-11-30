<script setup lang="ts">
import { computed, ref } from 'vue';
import { cloneUrl } from '../lib/paths';

const props = defineProps<{ repo: string }>();

const url = computed(() => cloneUrl(window.location.origin, props.repo));
const input = ref<HTMLInputElement | null>(null);
const copied = ref(false);

/** The clipboard API needs a secure context; otherwise the URL is selected to copy by hand. */
async function copy() {
  input.value?.select();
  try {
    await navigator.clipboard.writeText(url.value);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1500);
  } catch {
    copied.value = false;
  }
}
</script>

<template>
  <details class="clone-menu">
    <summary class="button">Clone</summary>
    <div class="clone-menu__panel panel">
      <label class="muted" for="clone-url">Clone over HTTP</label>
      <div class="clone-menu__row">
        <input
          id="clone-url"
          ref="input"
          class="input"
          :value="url"
          readonly
          spellcheck="false"
          @focus="input?.select()"
        />
        <button class="button" type="button" @click="copy">
          {{ copied ? 'Copied' : 'Copy' }}
        </button>
      </div>
    </div>
  </details>
</template>
