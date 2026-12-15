const temporaryTabs = new Set();

export async function withPostingTab(send) {
    const tabs = await chrome.tabs.query({ url: 'https://vrchat.com/*', status: 'complete' });
    const existing = tabs.find(tab => !tab.incognito && !tab.discarded && !tab.frozen
        && !temporaryTabs.has(tab.id) && tab.url?.startsWith('https://vrchat.com/'));
    if (existing) return send(existing.id);

    const { id } = await chrome.tabs.create({ url: 'https://vrchat.com/home', active: false });
    temporaryTabs.add(id);
    try {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            const tab = await chrome.tabs.get(id);
            if (tab.status === 'complete' && tab.url?.startsWith('https://vrchat.com/')) {
                if (tab.incognito) throw new Error('通常の Chrome ウィンドウで VRChat を開いてください');
                return await send(id);
            }
            await new Promise(resolve => setTimeout(resolve, 250));
        }
        throw new Error('VRChat の読み込みがタイムアウトしました');
    } finally {
        try {
            const tab = await chrome.tabs.get(id);
            if (!tab.active && (tab.pendingUrl || tab.url)?.startsWith('https://vrchat.com/')) {
                await chrome.tabs.remove(id);
            }
        } catch {
            // The user may have closed the tab during the request.
        }
        temporaryTabs.delete(id);
    }
}

// Chrome serializes this function into the page's isolated content-script world.
// Only serializable data crosses the boundary. Build multipart bodies here.
async function sendInPage(url, payload) {
    if (location.origin !== 'https://vrchat.com') return { error: 'VRChat のページが移動しました' };
    try {
        const options = { method: 'POST', mode: 'same-origin', credentials: 'same-origin',
            redirect: 'error', signal: AbortSignal.timeout(25000) };
        if (typeof payload === 'string') {
            options.headers = { 'Content-Type': 'application/json' };
            options.body = payload;
        } else {
            const blob = await (await fetch(payload.dataUrl)).blob();
            options.body = new FormData();
            options.body.append('file', blob, payload.filename);
            options.body.append('tag', payload.tag);
        }
        const response = await fetch(url, options);
        return { status: response.status, text: await response.text() };
    } catch (error) {
        return { error: error.message };
    }
}

export async function postFromTab(tabId, url, body) {
    const [frame] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'ISOLATED',
        func: sendInPage,
        args: [url, body],
    });
    const result = frame?.result;
    if (!result?.status) throw new Error(result?.error || 'VRChat の応答を確認できませんでした');
    return new Response(result.text || null, { status: result.status });
}
