/* global module */

// Matches both the legacy class-based markup and the new obfuscated-class
// LinkedIn UI, which only exposes a stable `componentkey` on comment wrappers.
// In the new UI multiple ancestors share the same componentkey — callers must
// dedupe to the outermost one (see `isOutermostCommentEntity`).
const COMMENT_ENTITY_SELECTOR = ".comments-comment-entity, [componentkey^=\"replaceableComment_urn:li:comment:\"]";
const COMMENT_SOCIAL_BAR_SELECTOR = ".comment-social-activity, .comments-comment-social-bar, .comments-comment-social-bar--cr";

function isCommentEntity(node) {
    if (!node) return false;
    if (node.classList?.contains?.("comments-comment-entity")) return true;
    const componentKey = node.getAttribute?.("componentkey");
    if (typeof componentKey === "string" && componentKey.startsWith("replaceableComment_urn:li:comment:")) {
        return true;
    }
    if (typeof node.matches === "function") {
        try { return node.matches(COMMENT_ENTITY_SELECTOR); } catch (_e) { /* ignore */ }
    }
    return false;
}

function findCommentEntityAncestor(node) {
    let current = node?.parentElement || null;
    while (current) {
        if (isCommentEntity(current)) return current;
        current = current.parentElement;
    }
    return null;
}

function isOutermostCommentEntity(node) {
    if (!isCommentEntity(node)) return false;
    // The new LinkedIn UI nests several wrappers that all carry the same
    // `componentkey` for one logical comment — treat only the topmost as the
    // canonical entity. Legacy class-based entities are never duplicates of
    // their ancestors (replies are distinct comments), so they always pass.
    const componentKey = node.getAttribute?.("componentkey");
    if (typeof componentKey !== "string" || !componentKey.startsWith("replaceableComment_urn:li:comment:")) {
        return true;
    }
    let parent = node.parentElement;
    while (parent) {
        if (parent.getAttribute?.("componentkey") === componentKey) return false;
        parent = parent.parentElement;
    }
    return true;
}
const POST_CONTAINER_SELECTORS_FOR_COMMENT = [
    // The injection pipeline already tags canonical post roots with wingman-post-N;
    // prefer that so comment-context reuses the same container as regular extraction.
    "[id^=\"wingman-post-\"]",
    ".feed-shared-update-v2",
    ".fie-impression-container",
    ".update-components-article",
    "article:not(.comments-comment-entity)",
    ".occludable-update",
    "[data-urn]:not(.comments-comment-entity)"
];
const EXPAND_BUTTON_TEXT_RX = /see previous|load more|show previous|load previous|view previous|see more repl/i;
const DEFAULT_EXPAND_TIMEOUT_MS = 2000;

function getCommentBodyText(commentEntity) {
    if (!commentEntity) return "";

    const bodySelectors = [
        ".comments-comment-item__main-content",
        ".update-components-text",
        ".feed-shared-main-content",
        ".comments-comment-item-content-body"
    ];

    for (const selector of bodySelectors) {
        const node = commentEntity.querySelector?.(selector);
        const text = (node?.textContent || node?.innerText || "").trim();
        if (text.length > 0) {
            return text;
        }
    }

    const clone = commentEntity.cloneNode(true);
    clone.querySelectorAll([
        ".comment-social-activity",
        ".comments-comment-social-bar",
        ".comments-comment-social-bar--cr",
        ".comments-thread-entity",
        ".comments-thread-item",
        ".comments-replies-list",
        ".wingman-btn",
        ".wingman-split",
        ".wingman-instructions",
        "button",
        "[aria-hidden='true']"
    ].join(",")).forEach((element) => element.remove());
    return (clone.textContent || clone.innerText || "").trim();
}

function findAncestorCommentEntity(node) {
    let current = node?.parentElement || null;
    while (current) {
        if (isCommentEntity(current)) {
            return current;
        }
        current = current.parentElement;
    }
    return null;
}

function findThreadRoot(commentEntity) {
    let root = commentEntity;
    let next = findAncestorCommentEntity(root);
    while (next) {
        root = next;
        next = findAncestorCommentEntity(root);
    }
    return root;
}

function findPostContainerForComment(commentEntity) {
    let current = commentEntity?.parentElement || null;
    while (current) {
        if (isCommentEntity(current)) {
            current = current.parentElement;
            continue;
        }
        for (const selector of POST_CONTAINER_SELECTORS_FOR_COMMENT) {
            if (current.matches?.(selector)) {
                return current;
            }
        }
        current = current.parentElement;
    }
    return null;
}

function findExpandButtons(scope) {
    if (!scope?.querySelectorAll) return [];
    return Array.from(scope.querySelectorAll("button, [role='button']"))
        .filter((button) => {
            const text = (button.innerText || button.textContent || "").trim();
            return EXPAND_BUTTON_TEXT_RX.test(text);
        });
}

function expandHiddenThreadReplies(scope, { timeoutMs = DEFAULT_EXPAND_TIMEOUT_MS } = {}) {
    if (!scope) return Promise.resolve({ success: true, timedOut: false, remainingExpandButtons: 0 });

    return new Promise((resolve) => {
        const start = Date.now();

        const attempt = () => {
            const buttons = findExpandButtons(scope);
            if (buttons.length === 0) {
                resolve({ success: true, timedOut: false, remainingExpandButtons: 0 });
                return;
            }

            buttons.forEach((button) => {
                try { button.click(); } catch (_error) { /* ignore */ }
            });

            const elapsed = Date.now() - start;
            if (elapsed >= timeoutMs) {
                const remaining = findExpandButtons(scope);
                resolve({
                    success: remaining.length === 0,
                    timedOut: true,
                    remainingExpandButtons: remaining.length
                });
                return;
            }

            setTimeout(attempt, 300);
        };

        attempt();
    });
}

function collectPriorCommentsInThread(commentEntity) {
    const threadRoot = findThreadRoot(commentEntity);
    if (!threadRoot) return [];

    const allComments = Array.from(threadRoot.querySelectorAll(COMMENT_ENTITY_SELECTOR))
        .filter(isOutermostCommentEntity);
    if (!isCommentEntity(threadRoot)) {
        // unexpected — threadRoot should itself be a comment entity
        return [];
    }

    const pool = threadRoot === commentEntity ? [] : [threadRoot, ...allComments];

    return pool.filter((candidate) => {
        if (candidate === commentEntity) return false;
        if (candidate.contains?.(commentEntity)) {
            if (candidate === threadRoot && threadRoot !== commentEntity) {
                return true;
            }
            // direct ancestor chain between threadRoot and commentEntity
            return true;
        }
        if (commentEntity.contains?.(candidate)) return false;
        const pos = commentEntity.compareDocumentPosition(candidate);
        // DOCUMENT_POSITION_PRECEDING === 2; constant inlined because Node is unavailable outside the browser.
        return Boolean(pos & 2);
    });
}

async function extractCommentContext(commentEntity, {
    extractPostText,
    expandTimeoutMs = DEFAULT_EXPAND_TIMEOUT_MS
} = {}) {
    const parentComment = findAncestorCommentEntity(commentEntity);
    const isThreadReply = Boolean(parentComment);
    const threadRoot = findThreadRoot(commentEntity);

    let expandOutcome = { success: true, timedOut: false, remainingExpandButtons: 0 };
    if (isThreadReply && threadRoot) {
        expandOutcome = await expandHiddenThreadReplies(threadRoot, { timeoutMs: expandTimeoutMs });
    }

    const priorCommentNodes = collectPriorCommentsInThread(commentEntity);
    const priorComments = priorCommentNodes
        .map(getCommentBodyText)
        .map((text) => (text || "").trim())
        .filter((text) => text.length > 0);

    const postContainer = findPostContainerForComment(commentEntity);
    const postText = postContainer && typeof extractPostText === "function"
        ? extractPostText(postContainer)
        : "";

    if (!postText && postContainer) {
        console.warn("Wingman: extractPostText returned empty for comment context", {
            postContainerTag: postContainer?.tagName,
            postContainerClass: (postContainer?.className || "").slice(0, 120),
            postContainerId: postContainer?.id || ""
        });
    }

    if (!postContainer) {
        const chain = [];
        let cursor = commentEntity?.parentElement || null;
        let depth = 0;
        while (cursor && depth < 30) {
            chain.push({
                tag: cursor.tagName,
                id: cursor.id || "",
                classSnip: (typeof cursor.className === "string" ? cursor.className : "").slice(0, 140),
                dataUrn: cursor.getAttribute?.("data-urn") || null,
                dataId: cursor.getAttribute?.("data-id") || null,
                componentkey: cursor.getAttribute?.("componentkey") || null
            });
            cursor = cursor.parentElement;
            depth += 1;
        }
        console.warn("Wingman: findPostContainerForComment returned null — ancestor chain:", chain);
    }

    const commentText = getCommentBodyText(commentEntity);

    return {
        postContainer,
        postText,
        commentText,
        priorComments,
        isThreadReply,
        expand: expandOutcome
    };
}

const wingmanLinkedInCommentContext = {
    COMMENT_ENTITY_SELECTOR,
    COMMENT_SOCIAL_BAR_SELECTOR,
    isCommentEntity,
    isOutermostCommentEntity,
    getCommentBodyText,
    findAncestorCommentEntity,
    findThreadRoot,
    findPostContainerForComment,
    findExpandButtons,
    expandHiddenThreadReplies,
    collectPriorCommentsInThread,
    extractCommentContext
};

if (typeof globalThis !== "undefined") {
    globalThis.WingmanLinkedInCommentContext = wingmanLinkedInCommentContext;
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = wingmanLinkedInCommentContext;
}
