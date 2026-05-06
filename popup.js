const statusEl = document.getElementById("status");

function setStatus(message, isError = false) {
    statusEl.textContent = message;
    statusEl.style.color = isError ? "#b00020" : "#1a1a1a";
}

document.getElementById("startScrape").addEventListener("click", () => {
    const location = document.getElementById("location").value.trim() || "United States";
    const minRepos = Number(document.getElementById("minRepos").value || 20);
    const maxSearchPages = Number(
        document.getElementById("maxSearchPages").value || 15
    );
    const maxUsersFromSearch = Number(
        document.getElementById("maxUsersFromSearch").value || 80
    );

    chrome.runtime.sendMessage({
        type: "startGithubScrape",
        options: {
            location,
            minRepos,
            maxSearchPages,
            maxUsersFromSearch
        }
    }, (response) => {
        if (chrome.runtime.lastError) {
            const errMsg = chrome.runtime.lastError.message || "";
            if (errMsg.includes("Receiving end")) {
                setStatus(
                    "Service worker was asleep. Reload the extension on chrome://extensions, then try again.",
                    true
                );
            } else {
                setStatus(errMsg || "Could not start scrape.", true);
            }
            return;
        }

        if (response?.ok) {
            if (response.mode === "search") {
                setStatus(
                    `Search mode: queued ${response.userCount} users. Starting @${response.username}…`
                );
            } else {
                setStatus(`Scraping started for @${response.username}.`);
            }
        } else {
            setStatus(response?.error || "Failed to start scrape.", true);
        }
    });
});

chrome.runtime.onMessage.addListener((message) => {
    if (message.action === "githubScrapeProgress") {
        const data = message.data || {};
        if (data.phase === "search") {
            setStatus(data.message || "Collecting users from search…");
        } else if (data.phase === "user") {
            const batch =
                data.totalUsers != null
                    ? `User ${data.currentUser || 0}/${data.totalUsers}: `
                    : "";
            const commits =
                data.commitsCaptured != null
                    ? ` • commits ${data.commitsCaptured}`
                    : "";
            setStatus(
                `${batch}@${data.username || ""} ${data.message || ""}${commits}`.trim()
            );
        } else {
            const batch =
                data.batchTotal != null
                    ? `[${data.batchUser}/${data.batchTotal}] `
                    : "";
            const commitsCurrent =
                data.commitsCapturedCurrentUser != null
                    ? ` • commits(user) ${data.commitsCapturedCurrentUser}`
                    : "";
            const commitsBatch =
                data.commitsCapturedBatch != null
                    ? ` • commits(total) ${data.commitsCapturedBatch}`
                    : "";
            setStatus(
                `${batch}@${data.username || ""} repo ${data.currentRepo || 0}/${data.totalRepos || 0}${commitsCurrent}${commitsBatch}`
            );
        }
    }

    if (message.action === "githubScrapeComplete") {
        const data = message.data || {};
        if (data.reason) {
            setStatus(`Finished: ${data.reason}`, true);
        } else if (data.mode === "search-batch") {
            setStatus(
                `Batch done. Users: ${data.totalUsersProcessed || 0}. Commits: ${data.totalCommitsCollected || 0}.`
            );
        } else {
            setStatus(
                `Done for @${data.username}. Repos: ${data.totalReposProcessed || 0}.`
            );
        }
    }
});
