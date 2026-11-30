<script setup lang="ts">
import { ref } from 'vue';
import { createRepo, type RepoSummary } from '../api';

const emit = defineEmits<{ created: [repo: RepoSummary]; cancel: [] }>();

const name = ref('');
const description = ref('');
const error = ref<string | null>(null);
const saving = ref(false);

async function submit() {
  error.value = null;
  saving.value = true;
  try {
    const repo = await createRepo({
      name: name.value.trim(),
      description: description.value.trim() || undefined,
    });
    emit('created', repo);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <form class="panel new-repo" @submit.prevent="submit">
    <h2>New repository</h2>
    <div v-if="error" class="alert alert--error" role="alert">{{ error }}</div>
    <label class="field">
      <span>Name</span>
      <input
        v-model="name"
        class="input"
        name="name"
        required
        maxlength="100"
        pattern="[A-Za-z0-9_\-][A-Za-z0-9._\-]*"
        autocomplete="off"
        spellcheck="false"
        placeholder="my-project"
      />
      <small class="muted">Letters, digits, “.”, “_” and “-”. Created as a bare repository.</small>
    </label>
    <label class="field">
      <span>Description <span class="muted">(optional)</span></span>
      <input v-model="description" class="input" name="description" maxlength="500" />
    </label>
    <div class="new-repo__actions">
      <button class="button button--primary" type="submit" :disabled="saving || !name.trim()">
        {{ saving ? 'Creating…' : 'Create repository' }}
      </button>
      <button class="button" type="button" @click="emit('cancel')">Cancel</button>
    </div>
  </form>
</template>
