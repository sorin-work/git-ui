<script setup lang="ts">
import { ref } from 'vue';
import { RouterLink } from 'vue-router';
import { deleteRef, listBranches, listTags, type Tag } from '../api';
import NewRefForm from '../components/NewRefForm.vue';
import { useAsync } from '../composables/useAsync';
import { useRepo } from '../composables/useRepo';
import { useSettings } from '../composables/useSettings';
import { commitUrl, tagRef, treeUrl } from '../lib/paths';
import { formatDate } from '../lib/time';

const { name: repo, info, reload: reloadRepo } = useRepo();
const settings = useSettings();
const tags = useAsync(
  () => listTags(repo.value),
  () => repo.value,
);
// A tag that shares its name with a branch is linked as refs/tags/<name>.
const branches = useAsync(
  async () => (await listBranches(repo.value)).branches.map((b) => b.name),
  () => repo.value,
);

const creating = ref(false);
const actionError = ref<string | null>(null);

async function changed() {
  creating.value = false;
  await Promise.all([tags.reload(), reloadRepo()]);
}

async function remove(tag: Tag) {
  if (!window.confirm(`Delete the tag “${tag.name}”?`)) return;
  actionError.value = null;
  try {
    await deleteRef(repo.value, 'tag', tag.name, tag.sha);
    await changed();
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err);
  }
}
</script>

<template>
  <div class="tags-view">
    <div v-if="settings.writeAccess && !creating" class="ref-toolbar">
      <button class="button button--primary" type="button" @click="creating = true">New tag</button>
    </div>
    <NewRefForm
      v-if="creating"
      :repo="repo"
      kind="tag"
      :from="info?.defaultBranch ?? null"
      @created="changed"
      @cancel="creating = false"
    />

    <div v-if="actionError" class="alert alert--error" role="alert">{{ actionError }}</div>
    <div v-if="tags.error.value" class="alert alert--error">{{ tags.error.value.message }}</div>

    <div v-if="tags.data.value && tags.data.value.length === 0" class="panel empty">
      <h2>No tags yet</h2>
      <p class="muted">Tags mark releases and other important points in history.</p>
    </div>

    <ul v-if="tags.data.value?.length" class="panel ref-list">
      <li v-for="tag in tags.data.value" :key="tag.name" class="ref-row">
        <div class="ref-row__main">
          <RouterLink
            :to="treeUrl(repo, tagRef(tag.name, branches.data.value ?? []))"
            class="ref-row__name"
            >{{ tag.name }}</RouterLink
          >
          <span v-if="tag.annotated" class="badge">annotated</span>
          <div class="ref-row__meta muted">
            {{ tag.subject }} ·
            <time :datetime="tag.date">{{ formatDate(tag.date) }}</time>
          </div>
        </div>
        <RouterLink :to="commitUrl(repo, tag.sha)" class="sha">{{
          tag.sha.slice(0, 7)
        }}</RouterLink>
        <button
          v-if="settings.writeAccess"
          class="button button--small button--danger"
          type="button"
          :aria-label="`Delete tag ${tag.name}`"
          @click="remove(tag)"
        >
          Delete
        </button>
      </li>
    </ul>
  </div>
</template>
