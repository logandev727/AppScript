function parseNumber(text) {
    if (!text) return 0;
    return parseInt(String(text).replace(/,/g, "").trim(), 10) || 0;
}

function absoluteGithubUrl(path) {
    if (!path) return null;
    return path.startsWith("http") ? path : `https://github.com${path}`;
}

function scrapeRepositoriesPage() {
    const pathSegments = window.location.pathname.split("/").filter(Boolean);
    const username = pathSegments[0] || "";
    const location = document.querySelector('[itemprop="homeLocation"]')?.textContent?.trim() || "";

    const repoCountText =
        document.querySelector('a[href$="?tab=repositories"] span.Counter')?.textContent ||
        document.querySelector('a[data-tab-item="repositories"] span.Counter')?.textContent ||
        "";
    const repoCount = parseNumber(repoCountText);

    const repoLinks = Array.from(
        document.querySelectorAll('h3 a[itemprop="name codeRepository"], li[itemprop="owns"] a[itemprop="name codeRepository"]')
    )
        .map((el) => absoluteGithubUrl(el.getAttribute("href")))
        .filter(Boolean)
        .filter((value, index, self) => self.indexOf(value) === index);

    const nextPagePath = document.querySelector("a.next_page:not(.disabled)")?.getAttribute("href") || null;
    const nextPageUrl = absoluteGithubUrl(nextPagePath);

    chrome.runtime.sendMessage({
        action: "githubReposPageScraped",
        data: {
            username,
            location,
            repoCount,
            repoLinks,
            nextPageUrl
        }
    });
}

function scrapeCommitsPage() {
    const unique = new Set();
    const commits = [];

    const commitLinks = Array.from(document.querySelectorAll('a[href*="/commit/"]'))
        .map((el) => el.getAttribute("href"))
        .filter((href) => typeof href === "string" && href.includes("/commit/"))
        .filter((href) => !href.endsWith(".patch") && !href.endsWith(".diff"));

    commitLinks.forEach((href) => {
        const commitUrl = absoluteGithubUrl(href);
        if (!commitUrl || unique.has(commitUrl)) return;
        unique.add(commitUrl);

        const sha = (href.split("/commit/")[1] || "").split(/[?#]/)[0];
        const container = Array.from(document.querySelectorAll('li, article, div')).find(
            (node) => node.querySelector(`a[href="${href}"]`)
        );
        const title = container?.querySelector('a.Link--primary, p[class*="commit"]')?.textContent?.trim() || "";
        const author = container?.querySelector('a.commit-author, span.commit-author, a.Link--secondary')?.textContent?.trim() || "";
        const date =
            container?.querySelector("relative-time")?.getAttribute("datetime") ||
            container?.querySelector("relative-time")?.textContent?.trim() ||
            "";

        commits.push({
            sha,
            commitUrl,
            patchUrl: `${commitUrl}.patch`,
            title,
            author,
            date
        });
    });

    const segments = window.location.pathname.split("/").filter(Boolean);
    const repoUrl = segments.length >= 2 ? `https://github.com/${segments[0]}/${segments[1]}` : window.location.href;

    chrome.runtime.sendMessage({
        action: "githubRepoCommitsScraped",
        data: { repoUrl, commits }
    });
}

function runGithubScraperOnPage() {
    if (window.location.hostname !== "github.com") return;

    const key = `gh-scraper-ran:${window.location.href}`;
    if (sessionStorage.getItem(key) === "1") return;

    const url = new URL(window.location.href);
    const pathSegments = url.pathname.split("/").filter(Boolean);
    const onRepoTab = url.searchParams.get("tab") === "repositories";
    const onCommitsPage = pathSegments.length >= 3 && pathSegments[2] === "commits";

    if (onRepoTab || onCommitsPage) {
        sessionStorage.setItem(key, "1");
        setTimeout(() => {
            if (onRepoTab) scrapeRepositoriesPage();
            if (onCommitsPage) scrapeCommitsPage();
        }, 1200);
    }
}

window.addEventListener("load", runGithubScraperOnPage);
