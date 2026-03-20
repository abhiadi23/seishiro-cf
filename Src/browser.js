const rebrowserPuppeteer = require('rebrowser-puppeteer');
const puppeteerExtra = require('puppeteer-extra');
const stealthPlugin = require('puppeteer-extra-plugin-stealth');
const { createCursor } = require('ghost-cursor');

// Apply stealth plugin
puppeteerExtra.use(stealthPlugin());

// ── Browser Launch ────────────────────────────────────────────────────────────

async function startBrowser({ headless = false, proxy = null } = {}) {
    const args = [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-blink-features=AutomationControlled',
        '--disable-infobars',
        '--window-size=1366,768',
    ];

    if (proxy) args.push(`--proxy-server=${proxy}`);

    const browser = await puppeteerExtra.launch({
        headless,
        args,
        ignoreHTTPSErrors: true,
        defaultViewport: { width: 1366, height: 768 },
        // Point to rebrowser-puppeteer's bundled executable
        executablePath: rebrowserPuppeteer.executablePath(),
    });

    const page = await browser.newPage();

    // Realistic user-agent
    await page.setUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
        'AppleWebKit/537.36 (KHTML, like Gecko) ' +
        'Chrome/122.0.0.0 Safari/537.36'
    );

    // Set realistic extra HTTP headers
    await page.setExtraHTTPHeaders({
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept':
            'text/html,application/xhtml+xml,application/xhtml+xml,' +
            'application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Connection': 'keep-alive',
        'Upgrade-Insecure-Requests': '1',
    });

    const cursor = createCursor(page, await page.mouse, true); // true = performRandomMoves

    return { browser, page, cursor };
}

// ── Header Capture via Request Interception ───────────────────────────────────

/**
 * Attaches a one-shot request interceptor that captures the headers
 * sent on the very first document navigation request.
 * Returns a promise that resolves with those headers.
 */
function captureRequestHeaders(page) {
    return new Promise((resolve) => {
        page.once('request', (req) => {
            if (req.isNavigationRequest()) {
                resolve(req.headers());
            }
            // Let puppeteer-extra / stealth handle continuation
            req.continue().catch(() => {});
        });
    });
}

// ── Session Data Extractor ────────────────────────────────────────────────────

async function getSessionData(page) {
    const cookies = await page.cookies();

    const userAgent = await page.evaluate(() => navigator.userAgent);

    // Client-side navigator details
    const navigatorInfo = await page.evaluate(() => ({
        language:  navigator.language,
        languages: navigator.languages,
        platform:  navigator.platform,
        vendor:    navigator.vendor,
        hardwareConcurrency: navigator.hardwareConcurrency,
        deviceMemory: navigator.deviceMemory ?? null,
    }));

    // Grab response headers from the main document frame
    let responseHeaders = {};
    try {
        const responses = [];
        page.on('response', (res) => {
            if (res.request().isNavigationRequest()) responses.push(res);
        });
        // If navigation already happened, re-use last captured response via CDP
        const client = await page.target().createCDPSession();
        const { frameTree } = await client.send('Page.getFrameTree');
        const resourceId = frameTree?.frame?.loaderId;
        if (resourceId) {
            // Best-effort: headers already in responses array from listener
        }
        if (responses.length) {
            responseHeaders = responses[responses.length - 1].headers();
        }
        await client.detach();
    } catch (_) { /* non-fatal */ }

    return {
        cookies,
        userAgent,
        navigatorInfo,
        headers: {
            response: responseHeaders,
            navigator: {
                'accept-language': navigatorInfo.language,
                'sec-ch-ua-platform': navigatorInfo.platform,
            },
        },
    };
}

// ── Human-like Interaction Helpers ────────────────────────────────────────────

/** Random delay between min-max ms */
const sleep = (min, max = min) =>
    new Promise((r) =>
        setTimeout(r, min + Math.random() * (max - min))
    );

/** Move cursor to a selector with ghost-cursor, then optionally click */
async function humanClick(cursor, page, selector, { click = true } = {}) {
    await page.waitForSelector(selector, { visible: true, timeout: 10_000 });
    await cursor.move(selector);
    await sleep(80, 220);
    if (click) await cursor.click(selector);
    await sleep(100, 300);
}

// ── Example Usage ─────────────────────────────────────────────────────────────

(async () => {
    const { browser, page, cursor } = await startBrowser({ headless: false });

    // Arm the header-capture listener BEFORE navigation
    const headersPromise = captureRequestHeaders(page);

    // Enable request interception (needed for captureRequestHeaders)
    await page.setRequestInterception(true);

    try {
        await page.goto('https://example.com', {
            waitUntil: 'networkidle2',
            timeout: 30_000,
        });

        const requestHeaders = await headersPromise;
        console.log('Captured request headers:', requestHeaders);

        // Example: human-like cursor movement before extracting session
        await sleep(500, 1200);
        // await humanClick(cursor, page, '#some-button');

        const session = await getSessionData(page);

        // Merge in the real request headers
        session.headers.request = requestHeaders;

        console.log('─── Session Data ───────────────────────────');
        console.log(JSON.stringify(session, null, 2));

    } catch (err) {
        console.error('Error:', err.message);
    } finally {
        // await browser.close();
    }
})();
