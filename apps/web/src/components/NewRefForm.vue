<script setup lang="ts">
import { ref } from 'vue';
import { createBranch, createTag } from '../api';

const props = defineProps<{ repo: string; kind: 'branch' | 'tag'; from: string | null }>();
const emit = defineEmits<{ created: [name: string]; cancel: [] }>();

const name = ref('');
const start = ref(props.from ?? '');
const message = ref('');
const error = ref<string | null>(null);
const saving = ref(false);

async function submit() {
  error.value = null;
  saving.value = true;
  const input = { name: name.value.trim() };
  const at = start.value.trim() || undefined;
  try {
    if (props.kind === 'branch') {
      await createBranch(props.repo, { ...input, from: at });
    } else {
      await createTag(props.repo, { ...input, target: at, message: message.value || undefined });
    }
    emit('created', input.name);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <form class="panel new-ref" @submit.prevent="submit">
    <h2>New {{ kind }}</h2>
    <div v-if="error" class="alert alert--error" role="alert">{{ error }}</div>
    <div class="new-ref__fields">
      <label class="field">
        <span>Name</span>
        <input
          v-model="name"
          class="input"
          name="name"
          required
          maxlength="255"
          autocomplete="off"
          spellcheck="false"
          :placeholder="kind === 'branch' ? 'feature/login' : 'v1.0.0'"
        />
      </label>
      <label class="field">
        <span>From</span>
        <input
          v-model="start"
          class="input"
          name="from"
          maxlength="255"
          autocomplete="off"
          spellcheck="false"
          placeholder="branch, tag or commit"
        />
      </label>
    </div>
    <label v-if="kind === 'tag'" class="field">
      <span>Message <span class="muted">(makes an annotated tag)</span></span>
      <textarea v-model="message" class="input textarea" name="message" rows="3"></textarea>
    </label>
    <div class="new-ref__actions">
      <button class="button button--primary" type="submit" :disabled="saving || !name.trim()">
        {{ saving ? 'Creating…' : `Create ${kind}` }}
      </button>
      <button class="button" type="button" @click="emit('cancel')">Cancel</button>
    </div>
  </form>
</template>
