const DEFAULT_MAX_REPOS = 100;
const DEFAULT_MAX_COMMITS_PER_REPO = 100;

const scrapeState = {
    active: false,
    username: "",
    requiredLocation: "united states",
    minRepos: 20,
    maxRepos: DEFAULT_MAX_REPOS,
    maxCommitsPerRepo: DEFAULT_MAX_COMMITS_PER_REPO,
    repos: [],
    repoIndex: 0,
    results: []
};

function resetScrapeState(options, username) {
    scrapeState.active = true;
    scrapeState.username = username;
    scrapeState.requiredLocation = String(options.location || "United States").toLowerCase();
    scrapeState.minRepos = Number(options.minRepos || 20);
    scrapeState.maxRepos = DEFAULT_MAX_REPOS;
    scrapeState.maxCommitsPerRepo = DEFAULT_MAX_COMMITS_PER_REPO;
    scrapeState.repos = [];
    scrapeState.repoIndex = 0;
    scrapeState.results = [];
}

function openUrlInNewTab(url) {
    chrome.tabs.create({ url });
}

function notifyPopup(payload) {
    chrome.runtime.sendMessage(payload, () => {
        void chrome.runtime.lastError;
    });
}

function downloadJsonFile(payload, filename) {
    const json = JSON.stringify(payload, null, 2);
    const dataUrl =
        "data:application/json;charset=utf-8," + encodeURIComponent(json);
    chrome.downloads.download({ url: dataUrl, filename, saveAs: true }, () => {
        if (chrome.runtime.lastError) {
            console.error("Download failed:", chrome.runtime.lastError.message);
        }
    });
}

function parseUsernameFromGithubUrl(urlString) {
    if (!urlString) return "";
    try {
        const url = new URL(urlString);
        if (url.hostname !== "github.com") return "";
        const parts = url.pathname.split("/").filter(Boolean);
        return parts[0] || "";
    } catch (error) {
        return "";
    }
}

function getActiveTab() {
    return new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            resolve(tabs?.[0] || null);
        });
    });
}

async function resolveUsernameForScrape() {
    const activeTab = await getActiveTab();
    return parseUsernameFromGithubUrl(activeTab?.url || "");
}

function profileMatchesFilter(location, repoCount) {
    const normalizedLocation = String(location || "").toLowerCase();
    return normalizedLocation.includes(scrapeState.requiredLocation) && Number(repoCount || 0) >= scrapeState.minRepos;
}

async function startScrape(options) {
    const username = await resolveUsernameForScrape();
    if (!username) {
        return {
            ok: false,
            error: "Open a GitHub profile page first (example: https://github.com/torvalds)."
        };
    }

    resetScrapeState(options || {}, username);
    openUrlInNewTab(`https://github.com/${scrapeState.username}?tab=repositories&page=1`);
    return { ok: true, username: scrapeState.username };
}

function processNextRepo() {
    if (scrapeState.repoIndex >= scrapeState.repos.length) {
        finalizeScrape();
        return;
    }

    const repoUrl = scrapeState.repos[scrapeState.repoIndex];
    notifyPopup({
        action: "githubScrapeProgress",
        data: {
            currentRepo: scrapeState.repoIndex + 1,
            totalRepos: scrapeState.repos.length,
            repoUrl
        }
    });
    openUrlInNewTab(`${repoUrl}/commits`);
}

function finalizeScrape(reason) {
    const flattened = scrapeState.results.flatMap((repo) =>
        (repo.commits || []).map((commit) => ({
            githubUsername: scrapeState.username,
            repoUrl: repo.repoUrl,
            commitSha: commit.sha,
            commitUrl: commit.commitUrl,
            patchUrl: commit.patchUrl,
            authorName: commit.author,
            date: commit.date,
            title: commit.title
        }))
    );

    const payload = {
        username: scrapeState.username,
        generatedAt: new Date().toISOString(),
        totalReposProcessed: scrapeState.results.length,
        totalCommitsCollected: flattened.length,
        items: flattened
    };

    chrome.storage.local.set({ githubCommitMetadata: payload }, () => {
        downloadJsonFile(payload, `github-commits-${scrapeState.username}.json`);
    });

    notifyPopup({
        action: "githubScrapeComplete",
        data: {
            username: scrapeState.username,
            totalReposProcessed: scrapeState.results.length,
            totalCommitsCollected: flattened.length,
            reason: reason || ""
        }
    });

    scrapeState.active = false;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "startGithubScrape") {
        startScrape(message.options || {})
            .then((result) => sendResponse(result))
            .catch((err) => {
                console.error(err);
                sendResponse({
                    ok: false,
                    error: err?.message ? String(err.message) : "Scrape failed to start."
                });
            });
        return true;
    }

    if (!scrapeState.active) return;

    if (message.action === "githubReposPageScraped") {
        const data = message.data || {};
        if (data.username !== scrapeState.username) return;

        if (!profileMatchesFilter(data.location, data.repoCount)) {
            finalizeScrape("Profile did not match location/min repo filters.");
            return;
        }

        for (const repoLink of data.repoLinks || []) {
            if (scrapeState.repos.length >= scrapeState.maxRepos) break;
            if (!scrapeState.repos.includes(repoLink)) scrapeState.repos.push(repoLink);
        }

        if (data.nextPageUrl && scrapeState.repos.length < scrapeState.maxRepos) {
            openUrlInNewTab(data.nextPageUrl);
        } else {
            processNextRepo();
        }
    }

    if (message.action === "githubRepoCommitsScraped") {
        const data = message.data || {};
        scrapeState.results.push({
            repoUrl: data.repoUrl,
            commits: (data.commits || []).slice(0, scrapeState.maxCommitsPerRepo)
        });
        scrapeState.repoIndex += 1;
        processNextRepo();
    }
});
