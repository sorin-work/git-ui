<script setup lang="ts">
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { deleteRef, listBranches, type Branch } from '../api';
import NewRefForm from '../components/NewRefForm.vue';
import { useAsync } from '../composables/useAsync';
import { useRepo } from '../composables/useRepo';
import { useSettings } from '../composables/useSettings';
import { commitUrl, treeUrl } from '../lib/paths';
import { relativeTime } from '../lib/time';

const { name: repo, reload: reloadRepo } = useRepo();
const settings = useSettings();
const result = useAsync(
  () => listBranches(repo.value),
  () => repo.value,
);
const filter = ref('');

const branches = computed(() => {
  const needle = filter.value.trim().toLowerCase();
  return (result.data.value?.branches ?? []).filter(
    (b) => !needle || b.name.toLowerCase().includes(needle),
  );
});

const creating = ref(false);
const actionError = ref<string | null>(null);

async function changed() {
  creating.value = false;
  await Promise.all([result.reload(), reloadRepo()]);
}

async function remove(branch: Branch) {
  if (
    !window.confirm(
      `Delete the branch “${branch.name}”? Its commits stay reachable only from other branches and tags.`,
    )
  )
    return;
  actionError.value = null;
  try {
    await deleteRef(repo.value, 'branch', branch.name, branch.sha);
    await changed();
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err);
  }
}

/** Width of the ahead/behind bars relative to the most diverged branch. */
const scale = computed(() => Math.max(1, ...branches.value.flatMap((b) => [b.ahead, b.behind])));
</script>

<template>
  <div class="branches-view">
    <div class="ref-toolbar">
      <input
        v-model="filter"
        class="input search-input"
        type="search"
        placeholder="Filter branches…"
        aria-label="Filter branches"
      />
      <button
        v-if="settings.writeAccess && !creating"
        class="button button--primary"
        type="button"
        @click="creating = true"
      >
        New branch
      </button>
    </div>

    <NewRefForm
      v-if="creating"
      :repo="repo"
      kind="branch"
      :from="result.data.value?.defaultBranch ?? null"
      @created="changed"
      @cancel="creating = false"
    />

    <div v-if="actionError" class="alert alert--error" role="alert">{{ actionError }}</div>
    <div v-if="result.error.value" class="alert alert--error">{{ result.error.value.message }}</div>

    <ul v-if="branches.length" class="panel ref-list">
      <li v-for="branch in branches" :key="branch.name" class="ref-row">
        <div class="ref-row__main">
          <RouterLink :to="treeUrl(repo, branch.name)" class="ref-row__name">{{
            branch.name
          }}</RouterLink>
          <span v-if="branch.isDefault" class="badge badge--branch">default</span>
          <div class="ref-row__meta muted">
            <RouterLink :to="commitUrl(repo, branch.sha)">{{ branch.subject }}</RouterLink>
            · {{ branch.author }} ·
            <time :datetime="branch.date">{{ relativeTime(branch.date) }}</time>
          </div>
        </div>
        <div
          v-if="!branch.isDefault && result.data.value?.defaultBranch"
          class="divergence"
          :title="`${branch.behind} behind, ${branch.ahead} ahead of ${result.data.value.defaultBranch}`"
        >
          <span class="divergence__count">{{ branch.behind }}</span>
          <span class="divergence__bar divergence__bar--behind">
            <span :style="{ width: `${(branch.behind / scale) * 100}%` }"></span>
          </span>
          <span class="divergence__bar divergence__bar--ahead">
            <span :style="{ width: `${(branch.ahead / scale) * 100}%` }"></span>
          </span>
          <span class="divergence__count">{{ branch.ahead }}</span>
        </div>
        <RouterLink
          v-if="!branch.isDefault && result.data.value?.defaultBranch"
          :to="{
            name: 'compare',
            params: { repo },
            query: { base: result.data.value.defaultBranch, head: branch.name },
          }"
          class="button button--small"
        >
          Compare
        </RouterLink>
        <button
          v-if="settings.writeAccess && !branch.isDefault"
          class="button button--small button--danger"
          type="button"
          :aria-label="`Delete branch ${branch.name}`"
          @click="remove(branch)"
        >
          Delete
        </button>
      </li>
    </ul>
    <p v-else-if="result.data.value" class="muted">No branches match.</p>
  </div>
</template>
