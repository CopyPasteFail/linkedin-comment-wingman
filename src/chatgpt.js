/* global module */

// This script runs in the isolated ChatGPT popup window

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function getVisibilityDiagnostics(documentLike = document) {
    return {
        visibilityState: documentLike?.visibilityState || "unknown",
        hasFocus: typeof documentLike?.hasFocus === "function" ? documentLike.hasFocus() : false,
        hidden: Boolean(documentLike?.hidden)
    };
}

function logVisibility(stage, documentLike = document) {
    console.log("Wingman ChatGPT visibility:", {
        stage,
        ...getVisibilityDiagnostics(documentLike)
    });
}

function createFallbackChatGptExtraction() {
    const statusMarkers = [
        "Pending",
        "Searching",
        "Analyzing",
        "Finished searching",
        "Memory updated",
        "Thought for",
        "seconds"
    ];
    const promptArtifactKeywords = [
        "# Role",
        "# Core objective",
        "# Output format",
        "# Quality standard",
        "HERE IS THE LINKEDIN POST",
        "ONLY return the options.",
        "Formatting rules:",
        "...and so on up to option 8"
    ];
    const turnSelectors = [
        '[data-testid^="conversation-turn-"]',
        '[data-message-author-role]',
        '.agent-turn',
        '.turn-assistant',
        'article[data-testid^="conversation-turn-"]',
        'article[data-message-author-role]'
    ];

    function stripStatusMarkers(text) {
        let cleanedText = (text || "").trim();

        statusMarkers.forEach((marker) => {
            const startPattern = new RegExp(`^${marker}[\\s\\n\\r.:]*`, "i");
            const endPattern = new RegExp(`[\\s\\n\\r.:]*${marker}$`, "i");
            cleanedText = cleanedText.replace(startPattern, "").replace(endPattern, "").trim();
        });

        return cleanedText;
    }

    function isLikelyPromptTemplate(text) {
        const cleanedText = stripStatusMarkers(text);
        const keywordHits = promptArtifactKeywords
            .filter((keyword) => cleanedText.includes(keyword))
            .length;

        return keywordHits >= 2 ||
            (cleanedText.includes("# Role") && cleanedText.includes("option 1")) ||
            cleanedText.includes("Return exactly this structure:");
    }

    function looksLikeUsefulAssistantText(text) {
        const cleanedText = stripStatusMarkers(text);
        const normalizedText = cleanedText.trim().toLowerCase();

        if (cleanedText.length < 30) {
            return false;
        }

        if (isLikelyPromptTemplate(cleanedText)) {
            return false;
        }

        return !isUiChromeText(normalizedText);
    }

    function shouldAcceptPrimaryExtractionCandidate({ text, isAssistantTurn }) {
        return Boolean(isAssistantTurn) && looksLikeUsefulAssistantText(text);
    }

    function shouldAcceptAssistantFallback(text) {
        return looksLikeUsefulAssistantText(text);
    }

    function isAssistantTurn(turn) {
        if (!turn) {
            return false;
        }

        const role = turn.getAttribute?.("data-message-author-role") || "";

        return role === "assistant" ||
            turn.classList?.contains("agent-turn") ||
            turn.classList?.contains("turn-assistant") ||
            Boolean(turn.querySelector?.('[data-message-author-role="assistant"]'));
    }

    function isLikelyConversationTurnElement(element) {
        if (!element) {
            return false;
        }

        const className = String(element.className || "");
        if (/composer/i.test(className) || element.closest?.("form")) {
            return false;
        }

        const testId = element.getAttribute?.("data-testid") || "";
        const role = element.getAttribute?.("data-message-author-role") || "";

        return Boolean(role) ||
            testId.startsWith("conversation-turn-") ||
            element.classList?.contains("agent-turn") ||
            element.classList?.contains("turn-assistant");
    }

    function collectTurns(documentLike) {
        const turns = new Set();

        turnSelectors.forEach((selector) => {
            documentLike.querySelectorAll(selector).forEach((element) => {
                if (isLikelyConversationTurnElement(element)) {
                    turns.add(element);
                }
            });
        });

        return Array.from(turns);
    }

    function findLastAssistantTurn(documentLike) {
        const turns = collectTurns(documentLike);

        for (let index = turns.length - 1; index >= 0; index -= 1) {
            if (isAssistantTurn(turns[index])) {
                return turns[index];
            }
        }

        return null;
    }

    function getUniqueNodeTexts(nodeList) {
        const uniqueTexts = new Set();

        Array.from(nodeList || []).forEach((node) => {
            const text = stripStatusMarkers(node?.innerText || node?.textContent || "");
            if (text && !isLikelyPromptTemplate(text)) {
                uniqueTexts.add(text);
            }
        });

        return Array.from(uniqueTexts);
    }

    function formatOptionBlocks(blocks) {
        return blocks.map((blockText, index) => [
            `option ${index + 1}`,
            "```text",
            blockText,
            "```"
        ].join("\n")).join("\n\n");
    }

    function isOptionLabel(text) {
        return /^option\s+\d+$/i.test(text.trim());
    }

    function isUiChromeText(text) {
        const normalizedText = text.trim().toLowerCase();
        return normalizedText === "copy" ||
            normalizedText === "share" ||
            normalizedText === "chatgpt can make mistakes. check important info." ||
            normalizedText === "thinking";
    }

    function getRenderedTextBlocks(turn) {
        const selectAll = (selector) => Array.from(turn?.querySelectorAll?.(selector) || []);
        const renderedTexts = getUniqueNodeTexts([
            ...selectAll('[dir="auto"]'),
            ...selectAll(".whitespace-pre-wrap"),
            ...selectAll("p"),
            ...selectAll("li"),
            ...selectAll('[data-message-author-role="assistant"] [dir="auto"]')
        ]);

        return renderedTexts.filter((text) => (
            !isOptionLabel(text) &&
            !isUiChromeText(text) &&
            text.length > 20
        ));
    }

    function extractMeaningfulTextFromTurn(turn) {
        if (!turn) {
            return "";
        }

        const documentLike = turn.ownerDocument || globalThis.document;
        const nodeFilter = globalThis.NodeFilter;
        const createTreeWalker = documentLike?.createTreeWalker;

        if (!createTreeWalker || !nodeFilter) {
            return "";
        }

        const chunks = [];
        const walker = createTreeWalker.call(documentLike, turn, nodeFilter.SHOW_TEXT);
        let node = walker.nextNode();

        while (node) {
            const text = stripStatusMarkers(node.nodeValue || "").trim();
            const parent = node.parentElement;
            const isHidden = parent?.getAttribute?.("aria-hidden") === "true" ||
                parent?.hidden ||
                parent?.closest?.("[hidden], [aria-hidden=\"true\"]");
            const isChrome = parent?.closest?.("button, svg, nav, form, textarea, script, style");

            if (
                text &&
                parent &&
                !isHidden &&
                !isChrome &&
                !isUiChromeText(text) &&
                !isLikelyPromptTemplate(text)
            ) {
                chunks.push(text);
            }

            node = walker.nextNode();
        }

        const mergedText = chunks.join("\n").replace(/\n{3,}/g, "\n\n").trim();
        return looksLikeUsefulAssistantText(mergedText) ? mergedText : "";
    }

    function extractAssistantTurnText(turn) {
        const selectAll = (selector) => Array.from(turn?.querySelectorAll?.(selector) || []);
        const codeBlockTexts = getUniqueNodeTexts([
            ...selectAll("pre code"),
            ...selectAll("pre"),
            ...selectAll('[data-testid*="code"]'),
            ...selectAll("code")
        ]);

        if (codeBlockTexts.length > 0) {
            return formatOptionBlocks(codeBlockTexts);
        }

        const renderedTextBlocks = getRenderedTextBlocks(turn);
        if (renderedTextBlocks.length > 0) {
            return formatOptionBlocks(renderedTextBlocks);
        }

        const treeWalkerText = extractMeaningfulTextFromTurn(turn);
        if (treeWalkerText) {
            return treeWalkerText;
        }

        const rawTurnText = stripStatusMarkers(turn?.innerText || turn?.textContent || "");
        if (shouldAcceptAssistantFallback(rawTurnText)) {
            return rawTurnText;
        }

        return "";
    }

    function extractDocumentResponseText(documentLike) {
        const pageText = stripStatusMarkers(
            documentLike?.body?.innerText ||
            documentLike?.body?.textContent ||
            ""
        );

        return looksLikeUsefulAssistantText(pageText) ? pageText : "";
    }

    return {
        collectTurns,
        extractDocumentResponseText,
        extractAssistantTurnText,
        extractMeaningfulTextFromTurn,
        findLastAssistantTurn,
        isAssistantTurn,
        stripStatusMarkers,
        isLikelyPromptTemplate,
        looksLikeUsefulAssistantText,
        shouldAcceptPrimaryExtractionCandidate,
        shouldAcceptAssistantFallback
    };
}

const chatGptExtraction = globalThis.WingmanChatGptExtraction || createFallbackChatGptExtraction();

async function checkTasks() {
    chrome.runtime.sendMessage({ action: 'chatgpt_ready' }, async (response) => {
        if (response && response.action === 'process_prompt') {
            console.log("Wingman ChatGPT: Received prompt, starting automation...");
            await automateChat(response.prompt);
        }
    });
}

/**
 * Helper to find all "turns" (message blocks) in the chat.
 * ChatGPT frequently changes between <article>, [data-testid], and [data-message-author-role].
 */
function getTurns() {
    return chatGptExtraction.collectTurns(document);
}

async function waitForStableAssistantContent({
    documentLike = document,
    extraction = chatGptExtraction,
    previousAssistantTurn = null,
    minimumTurnCount = 0,
    sleepFn = sleep,
    nowFn = () => Date.now(),
    timeoutMs = 8000,
    hiddenExtraTimeoutMs = 12000,
    pollIntervalMs = 500,
    stableSamplesRequired = 3
} = {}) {
    const startedAt = nowFn();
    let stableSamples = 0;
    let lastText = "";
    let lastTurn = null;
    let attempts = 0;

    while (true) {
        attempts += 1;

        const visibility = getVisibilityDiagnostics(documentLike);
        const turns = typeof extraction.collectTurns === "function"
            ? extraction.collectTurns(documentLike)
            : [];
        const latestAssistantTurn = typeof extraction.findLastAssistantTurn === "function"
            ? extraction.findLastAssistantTurn(documentLike)
            : null;
        const hasNewAssistantTurn = Boolean(latestAssistantTurn) && (
            !previousAssistantTurn || latestAssistantTurn !== previousAssistantTurn
        );
        const hasEnoughTurns = turns.length >= minimumTurnCount;
        const text = hasNewAssistantTurn && hasEnoughTurns
            ? (extraction.extractAssistantTurnText(latestAssistantTurn) || "").trim()
            : "";

        if (text) {
            if (text === lastText && latestAssistantTurn === lastTurn) {
                stableSamples += 1;
            } else {
                stableSamples = 1;
                lastText = text;
                lastTurn = latestAssistantTurn;
            }

            if (stableSamples >= stableSamplesRequired) {
                return {
                    text,
                    turn: latestAssistantTurn,
                    attempts,
                    stableSamples,
                    turnCount: turns.length,
                    visibility,
                    timedOut: false
                };
            }
        } else {
            stableSamples = 0;
            lastText = "";
            lastTurn = latestAssistantTurn || null;
        }

        const maxWaitMs = timeoutMs + (
            visibility.hidden || visibility.visibilityState !== "visible"
                ? hiddenExtraTimeoutMs
                : 0
        );

        if ((nowFn() - startedAt) >= maxWaitMs) {
            return {
                text: lastText,
                turn: lastTurn,
                attempts,
                stableSamples,
                turnCount: turns.length,
                visibility,
                timedOut: true
            };
        }

        await sleepFn(pollIntervalMs);
    }
}

async function automateChat(prompt) {
    // 1. Find the text area (now a ProseMirror contenteditable div)
    let textArea = null;
    let retries = 30;
    while (retries > 0) {
        textArea = document.querySelector('#prompt-textarea');
        if (textArea) break;
        textArea = document.querySelector('textarea');
        if (textArea) break;
        await sleep(500);
        retries--;
    }

    if (!textArea) {
        console.error("Wingman ChatGPT: Could not find chat text area.");
        chrome.runtime.sendMessage({ action: 'chatgpt_result', text: "Error: Could not find ChatGPT input field." });
        return;
    }

    console.log("Wingman ChatGPT: Found input element:", textArea.tagName, textArea.id);
    logVisibility("before prompt insertion");

    // 2. Insert the text in chunks using execCommand (most reliable for ProseMirror)
    textArea.focus();
    await sleep(300);

    // Clear any existing content
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    await sleep(200);

    // Insert text in chunks to avoid size limits
    const CHUNK_SIZE = 300;
    for (let i = 0; i < prompt.length; i += CHUNK_SIZE) {
        const chunk = prompt.slice(i, i + CHUNK_SIZE);
        document.execCommand('insertText', false, chunk);
        // Small delay between chunks to let ProseMirror process
        if (i + CHUNK_SIZE < prompt.length) {
            await sleep(30);
        }
    }

    await sleep(500);
    
    // Verify text was inserted
    const currentText = textArea.innerText || textArea.textContent || '';
    console.log("Wingman ChatGPT: Text area content length after insert:", currentText.length, "expected:", prompt.length);

    if (currentText.trim().length < 50) {
        console.error("Wingman ChatGPT: Text insertion failed. Trying fallback...");
        // Fallback: set innerHTML directly (won't update ProseMirror state but worth trying)
        textArea.focus();
        textArea.innerHTML = '<p>' + prompt.replace(/\n/g, '</p><p>') + '</p>';
        textArea.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(500);
    }

    // Count existing turns before we submit
    const preExistingTurns = getTurns().length;
    const previousAssistantTurn = chatGptExtraction.findLastAssistantTurn(document);
    console.log("Wingman ChatGPT: Pre-existing turns:", preExistingTurns);

    await sleep(500);

    // 3. Find and click the submit button
    let sendBtn = null;
    let sendRetries = 10;
    while (sendRetries > 0) {
        sendBtn = document.querySelector('#composer-submit-button:not([disabled])');
        if (!sendBtn) sendBtn = document.querySelector('button[aria-label="Send prompt"]:not([disabled])');
        if (!sendBtn) sendBtn = document.querySelector('button[data-testid="send-button"]:not([disabled])');
        if (sendBtn) break;
        await sleep(500);
        sendRetries--;
    }
    
    logVisibility("before submit");

    if (sendBtn) {
        console.log("Wingman ChatGPT: Clicking send button...");
        sendBtn.click();
    } else {
        console.log("Wingman ChatGPT: No enabled send button found, trying Enter key...");
        textArea.focus();
        textArea.dispatchEvent(new KeyboardEvent('keydown', {
            bubbles: true, cancelable: true, keyCode: 13, key: 'Enter'
        }));
    }

    // 4. Wait for generation to start
    console.log("Wingman ChatGPT: Waiting for generation to start...");
    let generationStarted = false;
    let startTimeout = 25;
    while (!generationStarted && startTimeout > 0) {
        await sleep(1000);
        startTimeout--;
        const stopBtn = document.querySelector('button[aria-label="Stop streaming"]') 
                      || document.querySelector('[data-testid="stop-button"]');
        const latestAssistantTurn = chatGptExtraction.findLastAssistantTurn(document);
        const hasNewAssistantTurn = Boolean(latestAssistantTurn) && latestAssistantTurn !== previousAssistantTurn;
        
        const currentTurns = getTurns();
        if (stopBtn || currentTurns.length > preExistingTurns || hasNewAssistantTurn) {
            generationStarted = true;
            console.log("Wingman ChatGPT: Generation started! (New turns detected or Stop button visible)");
        }
    }

    if (!generationStarted) {
        console.error("Wingman ChatGPT: Generation never started.");
        chrome.runtime.sendMessage({ action: 'chatgpt_result', text: "Error: ChatGPT did not start generating. Try again or check the chat popup." });
        return;
    }

    // 5. Wait for generation to finish
    console.log("Wingman ChatGPT: Waiting for generation to finish...");
    let isGenerating = true;
    let timeout = 120;
    let sawMeaningfulAssistantContent = false;
    while (isGenerating && timeout > 0) {
        await sleep(1000);
        timeout--;
        
        const stopBtn = document.querySelector('button[aria-label="Stop streaming"]') 
                      || document.querySelector('[data-testid="stop-button"]');

        const latestAssistantTurn = chatGptExtraction.findLastAssistantTurn(document);
        const hasNewAssistantTurn = Boolean(latestAssistantTurn) && latestAssistantTurn !== previousAssistantTurn;
        const latestAssistantText = hasNewAssistantTurn
            ? chatGptExtraction.extractAssistantTurnText(latestAssistantTurn)
            : "";

        if (latestAssistantText) {
            sawMeaningfulAssistantContent = true;
        }

        if (!stopBtn && hasNewAssistantTurn && sawMeaningfulAssistantContent) {
            isGenerating = false;
        }
    }

    logVisibility("before extraction");

    console.log("Wingman ChatGPT: Generation complete. Extracting result...");

    let extractedText = "";
    const stableAssistantResult = await waitForStableAssistantContent({
        documentLike: document,
        extraction: chatGptExtraction,
        previousAssistantTurn,
        minimumTurnCount: preExistingTurns + 1,
        timeoutMs: 8000,
        hiddenExtraTimeoutMs: 15000,
        pollIntervalMs: document.hidden ? 1000 : 500,
        stableSamplesRequired: 3
    });
    const allTurns = getTurns();

    console.log(`Wingman Diagnostic: Final count of turns: ${allTurns.length}`);
    console.log("Wingman ChatGPT: Recent turn summaries", allTurns.slice(-5).map((turn, index) => ({
        index: allTurns.length - Math.min(5, allTurns.length) + index,
        role: turn.getAttribute?.("data-message-author-role") || "",
        classes: turn.className || "",
        preview: (turn.innerText || turn.textContent || "").trim().slice(0, 140)
    })));

    if (stableAssistantResult.text) {
        extractedText = stableAssistantResult.text;
        console.log("Wingman ChatGPT: Stable assistant extraction succeeded.", {
            extractedLength: extractedText.length,
            attempts: stableAssistantResult.attempts,
            stableSamples: stableAssistantResult.stableSamples,
            hidden: stableAssistantResult.visibility.hidden
        });
    }

    if (!extractedText) {
        console.warn("Wingman ChatGPT: Primary extraction failed. Using last-resort turn recovery.");
        logVisibility("primary extraction failed");
        const latestAssistantTurn = chatGptExtraction.findLastAssistantTurn(document);
        extractedText = latestAssistantTurn
            ? chatGptExtraction.extractAssistantTurnText(latestAssistantTurn)
            : "";

        // textContent fallback: when the popup window is backgrounded, innerText
        // can return "" even though textContent has the full response.
        if (!extractedText && latestAssistantTurn) {
            const rawTextContent = (latestAssistantTurn.textContent || "").trim();
            if (rawTextContent.length >= 30) {
                console.warn("Wingman ChatGPT: innerText empty, using textContent fallback.", {
                    length: rawTextContent.length
                });
                extractedText = rawTextContent;
            }
        }
    }

    if (!extractedText) {
        extractedText = chatGptExtraction.extractDocumentResponseText(document);
        console.log("Wingman ChatGPT: page fallback preview", extractedText.slice(0, 300));
        if (extractedText) {
            console.log("Wingman ChatGPT: Page-level fallback recovered visible response text.", {
                extractedLength: extractedText.length,
                preview: extractedText.slice(0, 220)
            });
        }
    }

    if (extractedText) {
        chrome.runtime.sendMessage({ action: 'chatgpt_result', text: extractedText }, (response) => {
            console.log("Wingman ChatGPT: Result sent. Response from BG:", response);
        });
    } else {
        const lastTurnClass = allTurns.length > 0 ? allTurns[allTurns.length-1].className : 'No turns found.';
        chrome.runtime.sendMessage({ action: 'chatgpt_result', text: `Error: Extraction failed after generation. Last turn class: ${lastTurnClass}` });
    }
}

if (typeof globalThis !== "undefined") {
    globalThis.WingmanChatGptRuntime = {
        createFallbackChatGptExtraction,
        getVisibilityDiagnostics,
        waitForStableAssistantContent
    };
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = {
        createFallbackChatGptExtraction,
        getVisibilityDiagnostics,
        waitForStableAssistantContent
    };
}

// Start checking when loaded
if (typeof window !== "undefined") {
    window.addEventListener('load', () => {
        console.log("Wingman ChatGPT: Page loaded. Automation waiting...");
        logVisibility("after page load");
        setTimeout(checkTasks, 2500);
    });
}
