// Service worker — handles extension lifecycle and will manage AI API calls in v0.2

chrome.runtime.onInstalled.addListener(() => {
  console.log("Sourceboard installed");
});

// Future: this is where AI API calls will go
// The popup will send scraped pin data here,
// and this worker will call the vision API and return product matches
