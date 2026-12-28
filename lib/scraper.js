// Content script — runs on Pinterest pages
// Extracts all pin data from the current board, including sections

(function () {
  "use strict";

  // Listen for messages from the popup
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "scrapeBoard") {
      scrapeCurrentBoard().then(sendResponse);
      return true; // keep the message channel open for async response
    }
    if (request.action === "scrapeSection") {
      scrapeSectionByUrl(request.url).then(sendResponse);
      return true;
    }
  });

  /**
   * Scrape all pins from the current Pinterest board, including sections.
   */
  async function scrapeCurrentBoard() {
    const path = window.location.pathname;

    // Match board pages: /username/boardname/ and section pages: /username/boardname/sectionname/
    const isBoardPage =
      /^\/[^/]+\/[^/]+\/?$/.test(path) && !path.includes("/pin/");
    const isSectionPage =
      /^\/[^/]+\/[^/]+\/[^/]+\/?$/.test(path) &&
      !path.includes("/pin/") &&
      !path.includes("/settings");

    if (!isBoardPage && !isSectionPage) {
      return {
        success: false,
        error:
          "Not on a Pinterest board page. Navigate to a board and try again.",
      };
    }

    // Get the board title
    const boardTitle = getBoardTitle();

    // Detect sections on the board
    const sections = detectSections();

    // Auto-scroll and collect pins as we go (Pinterest virtualizes the list,
    // so pins leave the DOM when they scroll out of view)
    const mainPins = await scrollAndCollectPins();

    // Build the result
    const result = {
      success: true,
      boardTitle,
      sections: [],
      pins: mainPins,
      pinCount: mainPins.length,
      scrapedAt: new Date().toISOString(),
    };

    // If there are sections, report them so the popup knows
    if (sections.length > 0) {
      result.sections = sections;
      result.hasSections = true;
    }

    return result;
  }

  /**
   * Navigate to a section URL, scrape its pins, and return them.
   * Called by the popup for each section the user wants to include.
   */
  async function scrapeSectionByUrl(url) {
    // Navigate to the section
    window.location.href = url;

    // Wait for the page to load
    await waitForNavigation();
    await sleep(1500); // extra buffer for Pinterest's client-side rendering

    // Scroll to load all pins
    await autoScroll();

    // Extract pins
    const pins = extractPins();
    const sectionTitle = getBoardTitle(); // h1 shows section name when on a section page

    return {
      success: true,
      sectionTitle,
      pins,
      pinCount: pins.length,
    };
  }

  /**
   * Detect board sections by looking for section links on the page.
   * Pinterest renders sections as clickable cards/links on the board page.
   */
  function detectSections() {
    const sections = [];
    const seen = new Set();

    // Get the current board's base path (e.g., /username/boardname)
    const basePath = window.location.pathname.replace(/\/$/, "");

    // Sections are links that go one level deeper than the board
    const allLinks = document.querySelectorAll("a[href]");
    for (const link of allLinks) {
      const href = link.getAttribute("href");
      if (!href) continue;

      // Section links look like /username/boardname/sectionname/
      // They should start with the board's base path and have one more segment
      if (
        href.startsWith(basePath + "/") &&
        !href.includes("/pin/") &&
        !href.includes("/settings") &&
        !href.includes("/edit") &&
        !href.includes("/invites") &&
        !href.includes("/more_ideas")
      ) {
        const sectionPath = href.replace(basePath + "/", "").replace(/\/$/, "");
        // Should be a single path segment (no additional slashes)
        if (sectionPath && !sectionPath.includes("/") && !seen.has(sectionPath)) {
          seen.add(sectionPath);

          // Try to get the section title from the link text
          const title =
            link.textContent.trim() ||
            sectionPath.replace(/-/g, " ");

          sections.push({
            name: title,
            slug: sectionPath,
            url: `https://www.pinterest.com${basePath}/${sectionPath}/`,
          });
        }
      }
    }

    return sections;
  }

  /**
   * Get the board/section title from the page
   */
  function getBoardTitle() {
    const h1 = document.querySelector("h1");
    return h1 ? h1.textContent.trim() : "Untitled Board";
  }

  /**
   * Scroll to the bottom of the page to trigger lazy-loading of all pins.
   */
  /**
   * Scroll through the page and collect pins as we go.
   * Pinterest virtualizes its grid — pins leave the DOM when scrolled out of
   * view — so we harvest them on every scroll step and deduplicate by pin ID.
   */
  async function scrollAndCollectPins() {
    const collected = new Map(); // pinId → pin data

    // First, harvest what's already visible
    harvestPins(collected);

    // Scroll incrementally (one viewport at a time) so every pin
    // actually enters the viewport and gets rendered by Pinterest
    const viewportHeight = window.innerHeight;
    let scrollPos = 0;
    let noNewCount = 0;
    let maxSteps = 200;

    while (maxSteps-- > 0) {
      scrollPos += Math.floor(viewportHeight * 0.7);
      window.scrollTo(0, scrollPos);
      await sleep(600);

      const before = collected.size;
      harvestPins(collected);

      // Did we pass the bottom of the page?
      const atBottom = scrollPos >= document.body.scrollHeight - viewportHeight;

      if (collected.size > before) {
        noNewCount = 0;
      } else if (atBottom) {
        noNewCount++;
        // Wait a bit and try again — Pinterest may still be loading
        if (noNewCount >= 4) break;
        await sleep(1000);
      }
    }

    // One final harvest
    harvestPins(collected);

    window.scrollTo(0, 0);
    return Array.from(collected.values());
  }

  /**
   * Scan the current DOM for pin links and add any new ones to the map.
   * Checks both direct pin links and their parent containers for images,
   * since Pinterest uses varying markup for different pin types.
   */
  function harvestPins(collected) {
    const pinLinks = document.querySelectorAll('a[href*="/pin/"]');
    for (const link of pinLinks) {
      const href = link.getAttribute("href");
      const match = href.match(/\/pin\/(\d+)/);
      if (!match) continue;

      const pinId = match[1];
      if (collected.has(pinId)) continue;

      // Walk up to the nearest pin container — Pinterest wraps each pin
      // in a div; the image may be a sibling of the link, not inside it.
      const container = link.closest('[data-test-id="pin"]')
        || link.closest('[data-test-id="pinWrapper"]')
        || link.parentElement?.parentElement
        || link.parentElement;

      // Look for an <img> in the link first, then the container
      let img = link.querySelector("img");
      if (!img && container) img = container.querySelector("img");

      let imageUrl = "";
      let description = "";

      if (img) {
        imageUrl = getBestImageUrl(img);
        description = img.alt || "";
      } else {
        // Video pins use <video> with a poster attribute
        const video = container?.querySelector("video[poster]")
          || link.querySelector("video[poster]");
        if (video) {
          imageUrl = video.poster;
          description = "";
        }
      }

      if (!imageUrl) continue;

      collected.set(pinId, {
        pinId,
        imageUrl,
        description,
        pinUrl: `https://www.pinterest.com/pin/${pinId}/`,
      });
    }
  }

  /**
   * Extract pin data from the loaded DOM.
   */
  function extractPins() {
    const pins = [];
    const seen = new Set();

    const pinLinks = document.querySelectorAll('a[href*="/pin/"]');

    for (const link of pinLinks) {
      const href = link.getAttribute("href");
      const pinIdMatch = href.match(/\/pin\/(\d+)/);
      if (!pinIdMatch) continue;

      const pinId = pinIdMatch[1];
      if (seen.has(pinId)) continue;
      seen.add(pinId);

      const img = link.querySelector("img");
      if (!img) continue;

      // Use srcset for best available image, fall back to src
      const imageUrl = getBestImageUrl(img);
      const description = img.alt || "";

      pins.push({
        pinId,
        imageUrl,
        description,
        pinUrl: `https://www.pinterest.com/pin/${pinId}/`,
      });
    }

    return pins;
  }

  /**
   * Get the best available image URL from an img element.
   * Uses srcset if available, otherwise falls back to src.
   * Avoids /originals/ which sometimes 403s.
   */
  function getBestImageUrl(img) {
    // Try srcset first — pick the highest resolution available
    if (img.srcset) {
      const candidates = img.srcset.split(",").map((entry) => {
        const parts = entry.trim().split(/\s+/);
        const url = parts[0];
        const width = parseInt(parts[1]) || 0;
        return { url, width };
      });

      // Sort by width descending
      candidates.sort((a, b) => b.width - a.width);
      if (candidates.length > 0 && candidates[0].url) {
        return candidates[0].url;
      }
    }

    // Fall back to src, but try to get a larger version
    const src = img.src || img.dataset.src || "";

    // Upgrade to 736x (large but reliable) instead of originals (which can 403)
    return src.replace(/\/\d+x\//, "/736x/");
  }

  /**
   * Wait for a navigation event (page load after location change)
   */
  function waitForNavigation() {
    return new Promise((resolve) => {
      window.addEventListener("load", resolve, { once: true });
      // Safety timeout in case load already fired
      setTimeout(resolve, 5000);
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
})();
