function parseNumber(text) {
    if (!text) return 0;
    return parseInt(String(text).replace(/,/g, "").trim(), 10) || 0;
}

const GITHUB_LOGIN_BLOCKLIST = new Set([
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

function normalizeLoginFromPath(href) {
    if (!href || typeof href !== "string") return null;
    try {
        const pathOnly = href.split("?")[0].split("#")[0];
        const relative = pathOnly.startsWith("http")
            ? new URL(pathOnly).pathname
            : pathOnly;
        const segments = relative.split("/").filter(Boolean);
        if (segments.length !== 1) return null;
        const login = segments[0];
        if (GITHUB_LOGIN_BLOCKLIST.has(login.toLowerCase())) return null;
        return login;
    } catch (e) {
        return null;
    }
}

function collectUserSearchUsersAndNext() {
    const users = new Set();
    const resultCards = document.querySelectorAll(".Result-module__Result__Up5vk");
    resultCards.forEach((card) => {
        const anchor = card.querySelector('a[href^="/"]');
        const login = normalizeLoginFromPath(anchor?.getAttribute("href") || "");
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
            const login = normalizeLoginFromPath(anchor.getAttribute("href") || "");
            if (login) users.add(login);
        });
    }

    let nextPageUrl = null;
    const nextRel = document.querySelector('a[rel="next"]');
    if (nextRel?.href) nextPageUrl = nextRel.href;
    else {
        const legacy = document.querySelector("a.next_page:not(.disabled)");
        const href = legacy?.getAttribute("href");
        if (href) nextPageUrl = href.startsWith("http") ? href : `https://github.com${href}`;
    }

    return { users: [...users], nextPageUrl };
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

    const allRepoLinks = Array.from(
        document.querySelectorAll('h3 a[itemprop="name codeRepository"], li[itemprop="owns"] a[itemprop="name codeRepository"]')
    )
        .map((el) => absoluteGithubUrl(el.getAttribute("href")))
        .filter(Boolean)
        .filter((value, index, self) => self.indexOf(value) === index);
    const repoLinks = allRepoLinks.length > 0 ? [allRepoLinks[0]] : [];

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

function ensureRepositoriesTabThenScrape() {
    const url = new URL(window.location.href);
    const pathSegments = url.pathname.split("/").filter(Boolean);

    if (url.searchParams.get("tab") === "repositories") {
        scrapeRepositoriesPage();
        return;
    }

    // Prefer the repos tab trigger if profile page is opened without ?tab=repositories.
    const reposTabAnchor =
        document.querySelector('a[data-tab-item="repositories"]') ||
        document.querySelector('a[data-content="Repositories"]') ||
        document.querySelector('li.fgColor-default a[href*="?tab=repositories"]') ||
        document.querySelector('a[href*="?tab=repositories"]');

    if (reposTabAnchor && pathSegments.length === 1) {
        reposTabAnchor.click();
        setTimeout(scrapeRepositoriesPage, 1500);
        return;
    }

    // Fallback: force repositories tab URL on user/org root profile.
    if (pathSegments.length === 1) {
        window.location.href = `${window.location.origin}/${pathSegments[0]}?tab=repositories`;
        return;
    }

    scrapeRepositoriesPage();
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
        const authorAnchor = container?.querySelector('a.commit-author[href], a.Link--secondary[href], a[href^="/"][data-hovercard-type="user"]');
        const author = authorAnchor?.textContent?.trim()
            || container?.querySelector('span.commit-author')?.textContent?.trim()
            || "";
        const authorProfilePath = authorAnchor?.getAttribute("href") || "";
        const authorUsername = authorProfilePath.split("/").filter(Boolean)[0] || author || "";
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
            authorUsername,
            date
        });
    });

    const segments = window.location.pathname.split("/").filter(Boolean);
    const repoUrl = segments.length >= 2 ? `https://github.com/${segments[0]}/${segments[1]}` : window.location.href;
    const olderAnchor =
        document.querySelector('a[rel="next"][href]') ||
        Array.from(document.querySelectorAll('a[href]')).find((a) =>
            /older/i.test((a.textContent || "").trim())
        );
    const nextCommitsPageUrl = olderAnchor
        ? absoluteGithubUrl(olderAnchor.getAttribute("href"))
        : null;

    chrome.runtime.sendMessage({
        action: "githubRepoCommitsScraped",
        data: { repoUrl, commits, nextCommitsPageUrl }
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
    const onProfileRoot =
        pathSegments.length === 1 &&
        !url.pathname.startsWith("/search") &&
        !url.pathname.startsWith("/orgs");

    if (onRepoTab || onCommitsPage || onProfileRoot) {
        sessionStorage.setItem(key, "1");
        setTimeout(() => {
            if (onRepoTab || onProfileRoot) ensureRepositoriesTabThenScrape();
            if (onCommitsPage) scrapeCommitsPage();
        }, 1200);
    }
}

window.addEventListener("load", runGithubScraperOnPage);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.action === "collectUserSearchPage") {
        sendResponse(collectUserSearchUsersAndNext());
    }
});
