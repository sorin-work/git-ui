<script setup lang="ts">
import { computed } from 'vue';
import { useSettings } from '../composables/useSettings';
import { cloneUrl } from '../lib/paths';

const props = defineProps<{ repo: string; branch: string | null }>();

const settings = useSettings();
const url = computed(() => cloneUrl(window.location.origin, props.repo));
const branch = computed(() => props.branch ?? 'main');
</script>

<template>
  <div class="panel empty empty-repo">
    <h2>This repository is empty</h2>
    <template v-if="settings.writeAccess">
      <p class="muted">Push an existing project to it:</p>
      <pre><code>git remote add origin {{ url }}
git push -u origin {{ branch }}</code></pre>
      <p class="muted">Or start from a clone:</p>
      <pre><code>git clone {{ url }}</code></pre>
    </template>
    <p v-else class="muted">
      Push a first commit to see files here. Pushing over HTTP needs the server to run with
      <code>WRITE_ACCESS=true</code>.
    </p>
  </div>
</template>
