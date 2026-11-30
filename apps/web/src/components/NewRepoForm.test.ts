import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NewRepoForm from './NewRepoForm.vue';

function answer(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

describe('NewRepoForm', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts the name and description as JSON and reports the new repository', async () => {
    const repo = { name: 'fresh', description: 'Notes', bare: true, defaultBranch: 'main' };
    const fetch = answer(201, { repo: { ...repo, lastCommit: null } });
    vi.stubGlobal('fetch', fetch);

    const wrapper = mount(NewRepoForm);
    await wrapper.find('input[name="name"]').setValue(' fresh ');
    await wrapper.find('input[name="description"]').setValue('Notes');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/repos');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init.body))).toEqual({ name: 'fresh', description: 'Notes' });
    expect(wrapper.emitted('created')?.[0]?.[0]).toMatchObject(repo);
  });

  it('shows why the server refused', async () => {
    vi.stubGlobal(
      'fetch',
      answer(409, {
        error: { code: 'conflict', message: 'A repository called "x" already exists' },
      }),
    );
    const wrapper = mount(NewRepoForm);
    await wrapper.find('input[name="name"]').setValue('x');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(wrapper.find('[role="alert"]').text()).toContain('already exists');
    expect(wrapper.emitted('created')).toBeUndefined();
  });

  it('cannot be submitted without a name', () => {
    const wrapper = mount(NewRepoForm);
    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined();
  });
});
