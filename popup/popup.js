// Popup script — handles UI, scanning, and AI product sourcing

document.addEventListener("DOMContentLoaded", () => {
  const scanBtn = document.getElementById("scanBtn");
  const statusMessage = document.getElementById("statusMessage");
  const initialState = document.getElementById("initialState");
  const resultsState = document.getElementById("resultsState");
  const analyzingState = document.getElementById("analyzingState");
  const productsState = document.getElementById("productsState");
  const boardTitle = document.getElementById("boardTitle");
  const pinCount = document.getElementById("pinCount");
  const pinGrid = document.getElementById("pinGrid");
  const sectionsContainer = document.getElementById("sectionsContainer");

  // Budget elements
  const budgetMin = document.getElementById("budgetMin");
  const budgetMax = document.getElementById("budgetMax");
  const sourceBtn = document.getElementById("sourceBtn");
  const sourceError = document.getElementById("sourceError");

  // Product elements
  const startOverBtn = document.getElementById("startOverBtn");

  let currentScanData = null;

  // --- Event listeners ---

  scanBtn.addEventListener("click", startScan);
  sourceBtn.addEventListener("click", startSourcing);

  startOverBtn.addEventListener("click", () => {
    showState("initial");
    scanBtn.disabled = false;
    scanBtn.textContent = "Scan This Board";
    statusMessage.className = "status";
    statusMessage.innerHTML =
      "<p>Navigate to a Pinterest board, then hit scan to pull all your pins.</p>";
  });

  // --- On load: check for existing scan data ---
  chrome.storage.local.get(["lastScan"], (stored) => {
    if (stored.lastScan) {
      currentScanData = stored.lastScan;
      showResults(stored.lastScan);
    }
  });

  // --- Scanning ---

  async function startScan() {
    scanBtn.disabled = true;
    scanBtn.innerHTML = '<span class="spinner"></span>Scanning...';
    statusMessage.innerHTML =
      "<p>Scrolling through your board to load all pins...</p>";

    try {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });

      if (!tab.url || !tab.url.includes("pinterest.com")) {
        showError("Open a Pinterest board first, then click scan.");
        return;
      }

      const response = await chrome.tabs.sendMessage(tab.id, {
        action: "scrapeBoard",
      });

      if (!response || !response.success) {
        showError(
          response?.error ||
            "Couldn't read this page. Make sure you're on a board."
        );
        return;
      }

      currentScanData = response;
      showResults(response);
    } catch (err) {
      console.error("Scan failed:", err);
      showError(
        "Something went wrong. Try refreshing the Pinterest page and scanning again."
      );
    }
  }

  // --- Show scan results + budget UI ---

  function showResults(data) {
    boardTitle.textContent = data.boardTitle;
    pinCount.textContent = `${data.pinCount} pins`;

    // Show thumbnail grid
    pinGrid.innerHTML = "";
    const pinsWithImages = data.pins.filter(
      (p) => p.imageUrl && p.imageUrl.startsWith("http")
    );
    const previewPins = pinsWithImages.slice(0, 15);
    let visibleCount = 0;
    for (const pin of previewPins) {
      const div = document.createElement("div");
      div.className = "pin-thumb";
      visibleCount++;
      if (visibleCount > 9) div.style.display = "none";

      const img = document.createElement("img");
      img.src = pin.imageUrl;
      img.alt = pin.description || "Pin";
      img.loading = "lazy";
      img.onerror = () => {
        const fallback = pin.imageUrl.replace(/\/\d+x\//, "/474x/");
        if (img.src !== fallback) {
          img.src = fallback;
        } else {
          div.remove();
          promoteNextHidden();
        }
      };
      img.onload = () => {
        if (img.naturalWidth < 10 || img.naturalHeight < 10) {
          div.remove();
          promoteNextHidden();
        }
      };
      div.appendChild(img);
      pinGrid.appendChild(div);
    }

    function promoteNextHidden() {
      const hidden = pinGrid.querySelector('.pin-thumb[style*="display: none"]');
      if (hidden) hidden.style.display = "";
    }

    // Show sections
    sectionsContainer.innerHTML = "";
    if (data.hasSections && data.sections.length > 0) {
      const sectionLabel = document.createElement("div");
      sectionLabel.className = "section-label";
      sectionLabel.textContent = `${data.sections.length} section${data.sections.length > 1 ? "s" : ""} found`;
      sectionsContainer.appendChild(sectionLabel);

      const sectionList = document.createElement("div");
      sectionList.className = "section-list";
      for (const section of data.sections) {
        const chip = document.createElement("a");
        chip.className = "section-chip";
        chip.textContent = section.name;
        chip.href = section.url;
        chip.target = "_blank";
        chip.title = `Open "${section.name}" section in Pinterest`;
        sectionList.appendChild(chip);
      }
      sectionsContainer.appendChild(sectionList);

      const sectionNote = document.createElement("p");
      sectionNote.className = "section-note";
      sectionNote.textContent =
        "Open a section and scan again to include those pins.";
      sectionsContainer.appendChild(sectionNote);
    }

    // Store scan data
    chrome.storage.local.set({ lastScan: data });

    // Switch to results view
    showState("results");

    console.log(`Scanned ${data.pinCount} pins from "${data.boardTitle}"`);
  }

  // --- Product sourcing ---

  async function startSourcing() {
    const min = parseInt(budgetMin.value) || 10;
    const max = parseInt(budgetMax.value) || 200;

    if (min > max) {
      showSourceError("Min budget can't be higher than max.");
      return;
    }

    if (!currentScanData || !currentScanData.pins?.length) {
      showSourceError("No scan data. Scan a board first.");
      return;
    }

    // Show analyzing state
    document.getElementById("analyzingTitle").textContent =
      currentScanData.boardTitle;
    document.getElementById("analyzingCount").textContent =
      `${currentScanData.pinCount} pins`;
    showState("analyzing");

    // Send to background worker
    const response = await chrome.runtime.sendMessage({
      action: "analyzeBoard",
      pins: currentScanData.pins,
      budget: { min, max },
    });

    if (!response || !response.success) {
      // Go back to results and show error
      showState("results");
      showSourceError(response?.error || "Something went wrong. Try again.");
      return;
    }

    showProducts(response.result, min, max);
  }

  function showProducts(result, min, max) {
    document.getElementById("productsTitle").textContent =
      currentScanData.boardTitle;
    document.getElementById("productsCount").textContent =
      `${currentScanData.pinCount} pins`;

    // Aesthetic summary
    document.getElementById("aestheticText").textContent =
      result.aesthetic || "A curated collection of inspiration.";

    // Products
    const products = result.products || [];
    document.getElementById("productsLabel").textContent =
      `${products.length} products sourced ($${min}-$${max})`;

    const list = document.getElementById("productsList");
    list.innerHTML = "";

    for (const product of products) {
      const card = document.createElement("div");
      card.className = "product-card";

      const searchUrl = `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(product.search_query || product.name)}`;

      card.innerHTML = `
        <div class="product-category">${escapeHtml(product.category || "")}</div>
        <div class="product-top">
          <span class="product-name">${escapeHtml(product.name)}</span>
          <span class="product-price">${escapeHtml(product.price_estimate || "")}</span>
        </div>
        <div class="product-desc">${escapeHtml(product.description || "")}</div>
        <a href="${searchUrl}" target="_blank" class="product-link">Find this product &rarr;</a>
      `;

      list.appendChild(card);
    }

    showState("products");
  }

  // --- Helpers ---

  function showState(state) {
    initialState.style.display = state === "initial" ? "block" : "none";
    resultsState.style.display = state === "results" ? "block" : "none";
    analyzingState.style.display = state === "analyzing" ? "block" : "none";
    productsState.style.display = state === "products" ? "block" : "none";
  }

  function showError(message) {
    statusMessage.className = "status error";
    statusMessage.innerHTML = `<p>${message}</p>`;
    scanBtn.disabled = false;
    scanBtn.textContent = "Try Again";
  }

  function showSourceError(message) {
    sourceError.textContent = message;
    sourceError.style.display = "block";
    setTimeout(() => {
      sourceError.style.display = "none";
    }, 5000);
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }
});
