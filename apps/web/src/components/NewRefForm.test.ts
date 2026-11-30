import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteRef } from '../api';
import NewRefForm from './NewRefForm.vue';

function stubFetch(status: number, body: unknown) {
  const fetch = vi.fn(
    async () => new Response(body === null ? null : JSON.stringify(body), { status }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function call(fetch: ReturnType<typeof stubFetch>) {
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  return { url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : null };
}

describe('NewRefForm', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('creates a branch from the given start, defaulting to the default branch', async () => {
    const fetch = stubFetch(201, { branch: { name: 'topic', sha: 'a'.repeat(40) } });
    const wrapper = mount(NewRefForm, { props: { repo: 'demo', kind: 'branch', from: 'main' } });
    expect((wrapper.find('input[name="from"]').element as HTMLInputElement).value).toBe('main');
    expect(wrapper.find('textarea').exists()).toBe(false);

    await wrapper.find('input[name="name"]').setValue('topic');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(call(fetch)).toEqual({
      url: '/api/repos/demo/branches',
      method: 'POST',
      body: { name: 'topic', from: 'main' },
    });
    expect(wrapper.emitted('created')?.[0]).toEqual(['topic']);
  });

  it('creates an annotated tag when there is a message', async () => {
    const fetch = stubFetch(201, { tag: { name: 'v2', sha: 'a'.repeat(40), annotated: true } });
    const wrapper = mount(NewRefForm, { props: { repo: 'demo', kind: 'tag', from: 'main' } });
    await wrapper.find('input[name="name"]').setValue('v2');
    await wrapper.find('input[name="from"]').setValue('feature/x');
    await wrapper.find('textarea').setValue('Release two');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(call(fetch).body).toEqual({ name: 'v2', target: 'feature/x', message: 'Release two' });
  });

  it('shows why the server refused', async () => {
    stubFetch(409, { error: { code: 'conflict', message: 'A branch called "x" already exists' } });
    const wrapper = mount(NewRefForm, { props: { repo: 'demo', kind: 'branch', from: null } });
    await wrapper.find('input[name="name"]').setValue('x');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(wrapper.find('[role="alert"]').text()).toContain('already exists');
    expect(wrapper.emitted('created')).toBeUndefined();
  });
});

describe('deleteRef', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the name and the sha the page showed', async () => {
    const fetch = stubFetch(204, null);
    await deleteRef('demo', 'branch', 'feature/x', 'b'.repeat(40));
    expect(call(fetch)).toEqual({
      url: `/api/repos/demo/branches?name=feature%2Fx&sha=${'b'.repeat(40)}`,
      method: 'DELETE',
      body: null,
    });
  });
});
