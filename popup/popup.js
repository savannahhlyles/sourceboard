// Popup script — handles UI and communicates with the content script

document.addEventListener("DOMContentLoaded", () => {
  const scanBtn = document.getElementById("scanBtn");
  const statusMessage = document.getElementById("statusMessage");
  const initialState = document.getElementById("initialState");
  const resultsState = document.getElementById("resultsState");
  const boardTitle = document.getElementById("boardTitle");
  const pinCount = document.getElementById("pinCount");
  const pinGrid = document.getElementById("pinGrid");
  const sectionsContainer = document.getElementById("sectionsContainer");

  // Both scan buttons do the same thing
  scanBtn.addEventListener("click", startScan);

  async function startScan() {
    scanBtn.disabled = true;
    scanBtn.innerHTML = '<span class="spinner"></span>Scanning...';
    statusMessage.innerHTML = `
      <p>Scrolling through your board to load all pins...</p>
    `;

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

      showResults(response);
    } catch (err) {
      console.error("Scan failed:", err);
      showError(
        "Something went wrong. Try refreshing the Pinterest page and scanning again."
      );
    }
  }

  function showResults(data) {
    boardTitle.textContent = data.boardTitle;
    pinCount.textContent = `${data.pinCount} pins`;

    // Show thumbnail grid (first 9 pins that have images) with error handling
    pinGrid.innerHTML = "";
    const pinsWithImages = data.pins.filter(
      (p) => p.imageUrl && p.imageUrl.startsWith("http")
    );
    // Show exactly 9 thumbnails. We hide extras initially and
    // promote them if an earlier one fails to load.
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

    // Show sections if the board has them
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

    // Store the full scan data for later use (AI step)
    chrome.storage.local.set({ lastScan: data });

    // Switch to results view
    initialState.style.display = "none";
    resultsState.style.display = "block";

    console.log(`Scanned ${data.pinCount} pins from "${data.boardTitle}"`);
    console.log("Pin data:", data.pins);
    if (data.sections?.length) {
      console.log("Sections found:", data.sections);
    }
  }

  function showError(message) {
    statusMessage.className = "status error";
    statusMessage.innerHTML = `<p>${message}</p>`;
    scanBtn.disabled = false;
    scanBtn.textContent = "Try Again";
  }
});
