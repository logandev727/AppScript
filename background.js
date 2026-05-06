const DEFAULT_MAX_REPOS = 100;
const DEFAULT_MAX_COMMITS_PER_REPO = 100;
const DEFAULT_MAX_COMMIT_PAGES_PER_REPO = 30;
const DEFAULT_MAX_SEARCH_PAGES = 15;
const DEFAULT_MAX_USERS_FROM_SEARCH = 80;

const scrapeState = {
    active: false,
    username: "",
    requiredLocation: "united states",
    minRepos: 20,
    maxRepos: DEFAULT_MAX_REPOS,
    maxCommitsPerRepo: DEFAULT_MAX_COMMITS_PER_REPO,
    repos: [],
    repoIndex: 0,
    results: [],
    currentRepoCommits: [],
    currentRepoCommitShas: [],
    currentRepoCommitPages: 0
};

const queueState = {
    mode: "single",
    pendingUsers: [],
    userIndex: 0,
    options: null,
    aggregatedItems: [],
    maxSearchPages: DEFAULT_MAX_SEARCH_PAGES,
    maxUsersFromSearch: DEFAULT_MAX_USERS_FROM_SEARCH
};

function resetQueueState() {
    queueState.mode = "single";
    queueState.pendingUsers = [];
    queueState.userIndex = 0;
    queueState.options = null;
    queueState.aggregatedItems = [];
}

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
    scrapeState.currentRepoCommits = [];
    scrapeState.currentRepoCommitShas = [];
    scrapeState.currentRepoCommitPages = 0;
}

function openUrlInNewTab(url) {
    chrome.tabs.create({ url });
}

function createTab(url) {
    return new Promise((resolve, reject) => {
        chrome.tabs.create({ url }, (tab) => {
            if (chrome.runtime.lastError || !tab?.id) {
                reject(
                    new Error(
                        chrome.runtime.lastError?.message ||
                            "Failed to open GitHub tab."
                    )
                );
                return;
            }
            resolve(tab);
        });
    });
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
        if (parts[0] === "search") return "";
        return parts[0] || "";
    } catch (error) {
        return "";
    }
}

function isGithubUserSearchUrl(urlString) {
    if (!urlString) return false;
    try {
        const url = new URL(urlString);
        if (url.hostname !== "github.com") return false;
        if (!url.pathname.startsWith("/search")) return false;
        const type = (url.searchParams.get("type") || "").toLowerCase();
        return type === "users";
    } catch (e) {
        return false;
    }
}

function getActiveTab() {
    return new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            resolve(tabs?.[0] || null);
        });
    });
}

function isGithubUrl(urlString) {
    if (!urlString) return false;
    try {
        const url = new URL(urlString);
        return url.hostname === "github.com";
    } catch (e) {
        return false;
    }
}

function getBestGithubTabInWindow() {
    return new Promise((resolve) => {
        chrome.tabs.query({ currentWindow: true }, (tabs) => {
            const githubTabs = (tabs || []).filter((tab) => isGithubUrl(tab.url));
            if (githubTabs.length === 0) {
                resolve(null);
                return;
            }
            const activeGithub = githubTabs.find((tab) => tab.active);
            resolve(activeGithub || githubTabs[0]);
        });
    });
}

function collectUserSearchPageFromTab(tabId) {
    return new Promise((resolve) => {
        chrome.tabs.sendMessage(
            tabId,
            { action: "collectUserSearchPage" },
            (response) => {
                if (chrome.runtime.lastError) {
                    resolve({
                        users: [],
                        nextPageUrl: null,
                        error: chrome.runtime.lastError.message
                    });
                } else {
                    resolve(
                        response || { users: [], nextPageUrl: null }
                    );
                }
            }
        );
    });
}

function waitForTabComplete(tabId, timeoutMs = 45000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            chrome.tabs.onUpdated.removeListener(listener);
            reject(new Error("Timed out waiting for search page to load."));
        }, timeoutMs);

        const listener = (updatedTabId, info) => {
            if (updatedTabId !== tabId || info.status !== "complete") return;
            clearTimeout(timer);
            chrome.tabs.onUpdated.removeListener(listener);
            setTimeout(resolve, 1200);
        };

        chrome.tabs.onUpdated.addListener(listener);
    });
}

async function collectAllSearchUsers(tabId, options) {
    const maxPages = Math.min(
        Number(options.maxSearchPages) || DEFAULT_MAX_SEARCH_PAGES,
        100
    );
    const maxUsers = Math.min(
        Number(options.maxUsersFromSearch) || DEFAULT_MAX_USERS_FROM_SEARCH,
        2000
    );

    const collected = [];
    const seen = new Set();

    for (let page = 0; page < maxPages; page++) {
        const res = await collectUserSearchPageFromTab(tabId);
        if (res.error && page === 0) {
            return {
                users: [],
                error:
                    res.error +
                    " Try refreshing the GitHub tab, then start again."
            };
        }

        for (const u of res.users || []) {
            if (!seen.has(u)) {
                seen.add(u);
                collected.push(u);
                if (collected.length >= maxUsers) return { users: collected };
            }
        }

        if (!res.nextPageUrl || collected.length >= maxUsers) break;

        const nextUrl = res.nextPageUrl;
        try {
            await new Promise((resolve, reject) => {
                chrome.tabs.update(tabId, { url: nextUrl }, () => {
                    if (chrome.runtime.lastError) {
                        reject(new Error(chrome.runtime.lastError.message));
                    } else {
                        resolve();
                    }
                });
            });
            await waitForTabComplete(tabId);
        } catch (e) {
            console.warn(e);
            break;
        }
    }

    return { users: collected };
}

function collectUsersFromCurrentSearchPage(tabId) {
    return new Promise((resolve) => {
        chrome.scripting.executeScript(
            {
                target: { tabId },
                func: () => {
                    const blocklist = new Set([
                        "search",
                        "explore",
                        "topics",
                        "collections",
                        "trending",
                        "settings",
                        "notifications",
                        "login",
                        "signup",
                        "sessions",
                        "orgs",
                        "organizations",
                        "pricing",
                        "enterprise",
                        "features",
                        "marketplace",
                        "apps"
                    ]);

                    const normalizeLogin = (href) => {
                        if (!href || typeof href !== "string") return null;
                        try {
                            const pathOnly = href.split("?")[0].split("#")[0];
                            const relative = pathOnly.startsWith("http")
                                ? new URL(pathOnly).pathname
                                : pathOnly;
                            const segments = relative.split("/").filter(Boolean);
                            if (segments.length !== 1) return null;
                            const login = segments[0];
                            if (blocklist.has(login.toLowerCase())) return null;
                            if (login.toLowerCase() === "github") return null;
                            return login;
                        } catch (e) {
                            return null;
                        }
                    };

                    const users = new Set();
                    const resultCards = document.querySelectorAll(".Result-module__Result__Up5vk");
                    resultCards.forEach((card) => {
                        const anchor = card.querySelector('a[href^="/"]');
                        const login = normalizeLogin(
                            anchor?.getAttribute("href") || ""
                        );
                        if (login) users.add(login);
                    });

                    if (users.size === 0) {
                        const fallbackSelector = [
                            '.search-title a[href^="/"]',
                            '[data-testid="results-list"] h3 a[href^="/"]',
                            'a[data-hovercard-type="user"][href]',
                            'a[data-hovercard-type="organization"][href]'
                        ].join(", ");
                        document.querySelectorAll(fallbackSelector).forEach((anchor) => {
                            const login = normalizeLogin(
                                anchor.getAttribute("href") || ""
                            );
                            if (login) users.add(login);
                        });
                    }

                    return { users: [...users] };
                }
            },
            (results) => {
                if (chrome.runtime.lastError) {
                    resolve({
                        users: [],
                        error:
                            chrome.runtime.lastError.message +
                            " Try refreshing the search page, then click Start again."
                    });
                    return;
                }
                const payload = results?.[0]?.result;
                resolve(payload || { users: [] });
            }
        );
    });
}

function profileMatchesFilter(location, repoCount) {
    const normalizedLocation = String(location || "").toLowerCase();
    return (
        normalizedLocation.includes(scrapeState.requiredLocation) &&
        Number(repoCount || 0) >= scrapeState.minRepos
    );
}

function buildUserSearchUrl(location, minRepos, page = 1) {
    const query = `location:\"${location}\" repos:>=${minRepos}`;
    return `https://github.com/search?q=${encodeURIComponent(query)}&type=users&p=${page}`;
}

function getCurrentUserCommitCount() {
    const finishedReposCount = scrapeState.results.reduce(
        (sum, repo) => sum + (repo.commits?.length || 0),
        0
    );
    return finishedReposCount + (scrapeState.currentRepoCommits?.length || 0);
}

function getBatchCommitCount() {
    return queueState.aggregatedItems.length + getCurrentUserCommitCount();
}

async function startScrape(options) {
    const normalizedOptions = options || {};
    const location = String(normalizedOptions.location || "United States");
    const minRepos = Number(normalizedOptions.minRepos || 20);
    const activeTab = await getActiveTab();
    const useExistingSearchTab =
        Boolean(activeTab?.id) && isGithubUserSearchUrl(activeTab?.url || "");

    notifyPopup({
        action: "githubScrapeProgress",
        data: {
            phase: "search",
            message: "Reading users from current search page…"
        }
    });

    let searchTabId = activeTab?.id;
    if (!useExistingSearchTab) {
        const searchUrl = buildUserSearchUrl(location, minRepos, 1);
        const searchTab = await createTab(searchUrl);
        searchTabId = searchTab.id;
        await waitForTabComplete(searchTabId);
    }

    const pageUsers = await collectUsersFromCurrentSearchPage(searchTabId);
    if (pageUsers.error) {
        return { ok: false, error: pageUsers.error };
    }
    const users = pageUsers.users || [];
    notifyPopup({
        action: "githubScrapeProgress",
        data: {
            phase: "search",
            message: `Found ${users.length} users on this page.`
        }
    });

    if (users.length === 0) {
        return {
            ok: false,
            error: "No users found on this search page."
        };
    }

    resetQueueState();
    queueState.mode = "search";
    queueState.pendingUsers = users;
    queueState.userIndex = 0;
    queueState.options = { ...normalizedOptions };
    queueState.maxSearchPages =
        Number(normalizedOptions.maxSearchPages) || DEFAULT_MAX_SEARCH_PAGES;
    queueState.maxUsersFromSearch =
        Number(normalizedOptions.maxUsersFromSearch) ||
        DEFAULT_MAX_USERS_FROM_SEARCH;

    resetScrapeState(queueState.options, users[0]);
    openUrlInNewTab(`https://github.com/${users[0]}?tab=repositories&page=1`);

    notifyPopup({
        action: "githubScrapeProgress",
        data: {
            phase: "user",
            currentUser: 1,
            totalUsers: users.length,
            username: users[0],
            commitsCaptured: getBatchCommitCount()
        }
    });

    return {
        ok: true,
        mode: "search",
        userCount: users.length,
        username: users[0]
    };
}

function processNextRepo() {
    if (scrapeState.repoIndex >= scrapeState.repos.length) {
        finalizeScrape();
        return;
    }

    const repoUrl = scrapeState.repos[scrapeState.repoIndex];
    scrapeState.currentRepoCommits = [];
    scrapeState.currentRepoCommitShas = [];
    scrapeState.currentRepoCommitPages = 0;
    notifyPopup({
        action: "githubScrapeProgress",
        data: {
            phase: "repos",
            currentRepo: scrapeState.repoIndex + 1,
            totalRepos: scrapeState.repos.length,
            repoUrl,
            username: scrapeState.username,
            commitsCapturedCurrentUser: getCurrentUserCommitCount(),
            commitsCapturedBatch: getBatchCommitCount(),
            batchUser:
                queueState.mode === "search"
                    ? queueState.userIndex + 1
                    : undefined,
            batchTotal:
                queueState.mode === "search"
                    ? queueState.pendingUsers.length
                    : undefined
        }
    });
    openUrlInNewTab(`${repoUrl}/commits`);
}

function appendRepoCommits(commits) {
    for (const commit of commits || []) {
        const sha = String(commit.sha || "").trim();
        if (!sha || scrapeState.currentRepoCommitShas.includes(sha)) continue;
        scrapeState.currentRepoCommitShas.push(sha);
        scrapeState.currentRepoCommits.push(commit);
    }
}

function finalizeScrape(reason) {
    const isFilterFail =
        typeof reason === "string" && reason.includes("did not match");

    const flattened = isFilterFail
        ? []
        : scrapeState.results.flatMap((repo) =>
              (repo.commits || []).map((commit) => ({
                  githubUsername: scrapeState.username,
                  repoUrl: repo.repoUrl,
                  commitSha: commit.sha,
                  commitUrl: commit.commitUrl,
                  patchUrl: commit.patchUrl,
                  authorName: commit.author,
                  authorUsername: commit.authorUsername || "",
                  date: commit.date,
                  title: commit.title
              }))
          );

    if (queueState.mode === "search") {
        if (!isFilterFail) {
            queueState.aggregatedItems.push(...flattened);
        }

        const doneIndex = queueState.userIndex;
        const total = queueState.pendingUsers.length;
        const lastUser = scrapeState.username;

        if (isFilterFail) {
            notifyPopup({
                action: "githubScrapeProgress",
                data: {
                    phase: "user",
                    message: `Skipped @${lastUser}: ${reason}`,
                    currentUser: doneIndex + 1,
                    totalUsers: total
                }
            });
        }

        const nextIndex = queueState.userIndex + 1;
        queueState.userIndex = nextIndex;

        if (nextIndex < queueState.pendingUsers.length) {
            const nextLogin = queueState.pendingUsers[nextIndex];
            resetScrapeState(queueState.options, nextLogin);
            openUrlInNewTab(
                `https://github.com/${nextLogin}?tab=repositories&page=1`
            );
            notifyPopup({
                action: "githubScrapeProgress",
                data: {
                    phase: "user",
                    currentUser: nextIndex + 1,
                    totalUsers: total,
                    username: nextLogin,
                    commitsCaptured: queueState.aggregatedItems.length
                }
            });
            return;
        }

        const payload = {
            mode: "search-batch",
            generatedAt: new Date().toISOString(),
            searchOptions: queueState.options,
            totalUsersInQueue: queueState.pendingUsers.length,
            totalCommitsCollected: queueState.aggregatedItems.length,
            repoFirstCommits: scrapeState.results
                .filter((repo) => repo.firstCommit)
                .map((repo) => ({
                    repoUrl: repo.repoUrl,
                    firstCommit: repo.firstCommit
                })),
            items: queueState.aggregatedItems
        };

        chrome.storage.local.set({ githubCommitMetadata: payload }, () => {
            downloadJsonFile(
                payload,
                `github-commits-search-batch-${Date.now()}.json`
            );
        });

        notifyPopup({
            action: "githubScrapeComplete",
            data: {
                mode: "search-batch",
                totalUsersProcessed: queueState.pendingUsers.length,
                totalCommitsCollected: queueState.aggregatedItems.length,
                reason: ""
            }
        });

        scrapeState.active = false;
        resetQueueState();
        return;
    }

    const payload = {
        username: scrapeState.username,
        generatedAt: new Date().toISOString(),
        totalReposProcessed: scrapeState.results.length,
        totalCommitsCollected: flattened.length,
        repoFirstCommits: scrapeState.results
            .filter((repo) => repo.firstCommit)
            .map((repo) => ({
                repoUrl: repo.repoUrl,
                firstCommit: repo.firstCommit
            })),
        items: flattened,
        skipReason: reason || ""
    };

    chrome.storage.local.set({ githubCommitMetadata: payload }, () => {
        downloadJsonFile(
            payload,
            `github-commits-${scrapeState.username}.json`
        );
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
                    error: err?.message
                        ? String(err.message)
                        : "Scrape failed to start."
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
            if (!scrapeState.repos.includes(repoLink))
                scrapeState.repos.push(repoLink);
        }

        if (
            data.nextPageUrl &&
            scrapeState.repos.length < scrapeState.maxRepos
        ) {
            openUrlInNewTab(data.nextPageUrl);
        } else {
            processNextRepo();
        }
    }

    if (message.action === "githubRepoCommitsScraped") {
        const data = message.data || {};
        appendRepoCommits(data.commits || []);
        scrapeState.currentRepoCommitPages += 1;

        const hasNextPage = Boolean(data.nextCommitsPageUrl);
        const canContinuePaging =
            scrapeState.currentRepoCommitPages < DEFAULT_MAX_COMMIT_PAGES_PER_REPO &&
            scrapeState.currentRepoCommits.length < scrapeState.maxCommitsPerRepo;

        if (hasNextPage && canContinuePaging) {
            notifyPopup({
                action: "githubScrapeProgress",
                data: {
                    phase: "repos",
                    currentRepo: scrapeState.repoIndex + 1,
                    totalRepos: scrapeState.repos.length,
                    username: scrapeState.username,
                    message: `Commit page ${scrapeState.currentRepoCommitPages}...`,
                    commitsCapturedCurrentUser: getCurrentUserCommitCount(),
                    commitsCapturedBatch: getBatchCommitCount()
                }
            });
            openUrlInNewTab(data.nextCommitsPageUrl);
            return;
        }

        const limited = scrapeState.currentRepoCommits.slice(
            0,
            scrapeState.maxCommitsPerRepo
        );
        scrapeState.results.push({
            repoUrl: data.repoUrl,
            commits: limited,
            firstCommit: limited.length > 0 ? limited[limited.length - 1] : null
        });
        scrapeState.repoIndex += 1;
        processNextRepo();
    }
});
