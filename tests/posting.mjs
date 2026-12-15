// node --experimental-default-type=module --test tests/posting.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

let fire, post, tabs, removed, calls, status, origin;
const event = { addListener() {} };
const tab = { id: 7, status: 'complete', url: 'https://vrchat.com/home' };
const fetchData = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('Unexpected service worker fetch'); };
globalThis.chrome = {
    runtime: { onInstalled: event, onStartup: event, onMessage: event, getURL: x => x },
    alarms: { onAlarm: { addListener(fn) { fire = fn; } } },
    notifications: { create() {} },
    storage: { local: {
        get(keys, cb) { cb({ posts: [structuredClone(post)] }); },
        set(data, cb) { post = data.posts[0]; cb(); },
    } },
    tabs: {
        query: async () => tabs,
        create: async options => { assert.equal(options.active, false); return tab; },
        get: async () => tab,
        remove: async id => removed.push(id),
    },
    scripting: {
        async executeScript({ target, world, func, args }) {
            assert.equal(world, 'ISOLATED');
            assert.equal(target.tabId, tab.id);
            const run = vm.runInNewContext('(' + func.toString() + ')', {
                location: { origin }, FormData, AbortSignal,
                async fetch(url, options) {
                    if (url.startsWith('data:image/')) return fetchData(url);
                    calls.push({ url, ...options });
                    return Response.json(status === 200 ? { id: 'file_1' } :
                        { error: { message: 'permission denied' } }, { status });
                },
            });
            return [{ result: await run(...args) }];
        },
    },
};
await import('../public/background/background.js');

test.beforeEach(() => {
    post = { id: 'a', status: 'pending', groupId: 'grp_1', title: 'テスト', text: '本文', sendNotification: true };
    tabs = [tab];
    calls = [];
    removed = [];
    status = 200;
    origin = 'https://vrchat.com';
});

test('scheduled post uses existing page and preserves notification flag', async () => {
    await fire({ name: post.id });
    assert.equal(post.status, 'completed');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://vrchat.com/api/1/groups/grp_1/posts');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].mode, 'same-origin');
    assert.equal(calls[0].credentials, 'same-origin');
    assert.deepEqual(JSON.parse(calls[0].body), { title: 'テスト', text: '本文', sendNotification: true });
    assert.deepEqual(removed, []);
});

test('temporary tab handles upload and post then closes', async () => {
    tabs = [];
    post.imageDataUrl = 'data:image/png;base64,YWJj';
    await fire({ name: post.id });
    assert.equal(post.status, 'completed');
    assert.equal(calls[0].url, 'https://vrchat.com/api/1/file/image');
    assert.equal(await calls[0].body.get('file').text(), 'abc');
    assert.equal(JSON.parse(calls[1].body).imageId, 'file_1');
    assert.deepEqual(removed, [tab.id]);
});

test('API rejection is recorded and temporary tab closes', async () => {
    tabs = [];
    status = 403;
    await fire({ name: post.id });
    assert.equal(post.status, 'failed');
    assert.equal(post.error, 'permission denied');
    assert.deepEqual(removed, [tab.id]);
});

test('navigation away prevents sending', async () => {
    origin = 'https://example.org';
    await fire({ name: post.id });
    assert.equal(post.status, 'failed');
    assert.equal(calls.length, 0);
});
