// Service worker — handles Gemini API calls for product recommendations
// API key is loaded from config.js (gitignored)

importScripts("config.js");

chrome.runtime.onInstalled.addListener(() => {
  console.log("Sourceboard v0.2 installed");
});

// Listen for messages from the popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "analyzeBoard") {
    analyzeBoard(request.pins, request.budget)
      .then(sendResponse)
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true; // keep channel open for async
  }
});

/**
 * Analyze board pins with Gemini and return product recommendations.
 * @param {Array} pins - Pin data with imageUrl, description
 * @param {Object} budget - { min, max } in dollars
 */
async function analyzeBoard(pins, budget) {
  const apiKey = typeof CONFIG !== "undefined" && CONFIG.GEMINI_API_KEY;
  if (!apiKey || apiKey === "PASTE_YOUR_KEY_HERE") {
    return {
      success: false,
      error: "Missing API key. Add your Gemini key to config.js.",
    };
  }
  // Pick up to 6 representative pins to send as images
  const pinsWithImages = pins.filter(
    (p) => p.imageUrl && p.imageUrl.startsWith("http")
  );
  const selectedPins = pinsWithImages.slice(0, 6);

  // Fetch images and convert to base64
  const imageData = [];
  for (const pin of selectedPins) {
    try {
      const response = await fetch(pin.imageUrl);
      if (!response.ok) continue;
      const blob = await response.blob();
      const base64 = await blobToBase64(blob);
      imageData.push({
        base64,
        mimeType: blob.type || "image/jpeg",
        description: pin.description || "",
      });
    } catch (e) {
      console.warn("Failed to fetch pin image:", pin.imageUrl, e);
    }
  }

  if (imageData.length === 0) {
    return {
      success: false,
      error: "Couldn't load any pin images. Try scanning the board again.",
    };
  }

  // Also gather all pin descriptions for context
  const allDescriptions = pins
    .map((p) => p.description)
    .filter(Boolean)
    .slice(0, 30);

  // Build the Gemini request
  const prompt = buildPrompt(budget, allDescriptions);
  const contents = buildGeminiRequest(prompt, imageData);

  // Call Gemini API
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${apiKey}`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents,
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 2048,
          responseMimeType: "application/json",
        },
      }),
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      if (response.status === 400 && errData.error?.message?.includes("API key")) {
        return { success: false, error: "Invalid API key. Check your Gemini key and try again." };
      }
      if (response.status === 429) {
        return { success: false, error: "Rate limit reached. Wait a minute and try again." };
      }
      return {
        success: false,
        error: errData.error?.message || `API error (${response.status})`,
      };
    }

    const data = await response.json();
    const text =
      data.candidates?.[0]?.content?.parts?.[0]?.text || "";

    if (!text) {
      return { success: false, error: "No response from AI. Try again." };
    }

    // Parse the JSON response
    try {
      const result = JSON.parse(text);
      return { success: true, result };
    } catch {
      // If JSON parsing fails, try to extract JSON from the text
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const result = JSON.parse(jsonMatch[0]);
        return { success: true, result };
      }
      return { success: false, error: "Couldn't parse AI response. Try again." };
    }
  } catch (err) {
    return { success: false, error: `Network error: ${err.message}` };
  }
}

/**
 * Build the prompt for Gemini.
 */
function buildPrompt(budget, descriptions) {
  const descContext =
    descriptions.length > 0
      ? `\n\nPin descriptions from the board:\n${descriptions.map((d) => `- ${d}`).join("\n")}`
      : "";

  return `You are a shopping assistant. I'm showing you images from a Pinterest board. Analyze the overall aesthetic, style, and vibe of this board, then suggest specific real products someone could buy to bring this vision to life.

Budget range: $${budget.min} - $${budget.max} per item${descContext}

Respond with JSON in this exact format:
{
  "aesthetic": "2-3 sentence description of the board's overall aesthetic and style",
  "products": [
    {
      "name": "Specific product name",
      "category": "e.g. Furniture, Decor, Lighting, Textiles, Art",
      "price_estimate": "$XX",
      "description": "Why this fits the board's aesthetic, 1 sentence",
      "search_query": "exact search terms to find this product online"
    }
  ]
}

Rules:
- Suggest 6-8 products that together create the board's look
- Use REAL product types and realistic prices within the budget
- Each product should be something you can actually buy
- Cover different categories (don't suggest all furniture or all decor)
- The search_query should be specific enough to find the actual product on Google Shopping
- Keep prices within the $${budget.min}-$${budget.max} range per item`;
}

/**
 * Build the Gemini API request with inline images.
 */
function buildGeminiRequest(prompt, imageData) {
  const parts = [];

  // Add images
  for (const img of imageData) {
    parts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64,
      },
    });
  }

  // Add the text prompt
  parts.push({ text: prompt });

  return [{ parts }];
}

/**
 * Convert a Blob to a base64 string (without the data: prefix).
 */
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      // Remove the "data:image/jpeg;base64," prefix
      const base64 = reader.result.split(",")[1];
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
