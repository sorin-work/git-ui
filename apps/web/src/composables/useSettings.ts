import { shallowRef } from 'vue';
import { getSettings, type Settings } from '../api';

const settings = shallowRef<Settings>({ writeAccess: false });
let loading: Promise<void> | null = null;

/**
 * The server's settings, asked once per page load. Until the answer comes
 * (or when it fails) writing counts as off, so no write button shows that
 * the server would refuse.
 */
export function useSettings() {
  loading ??= getSettings().then(
    (value) => {
      settings.value = value;
    },
    () => {},
  );
  return settings;
}
