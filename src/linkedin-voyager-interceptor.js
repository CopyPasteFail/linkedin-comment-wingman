/* global module */

// Runs in the MAIN world. LinkedIn's flat feed DOM does not expose parent-comment
// relationships, so we hook fetch/XHR to sniff Voyager comment payloads and
// forward {commentUrn, parentCommentUrn} pairs to the content script via
// window.postMessage.

const WINGMAN_VOYAGER_MESSAGE_SOURCE = "wingman-voyager-parent-map";
const VOYAGER_URL_RX = /\/voyager\/api\//i;
const COMMENT_URN_RX = /^urn:li:comment:\(/;
const COMMENT_URN_KEYS = ["urn", "entityUrn", "commentUrn", "backendUrn", "preDashEntityUrn"];
const PARENT_URN_DIRECT_KEYS = ["parentCommentUrn", "parentUrn", "preDashParentCommentUrn"];
const PARENT_OBJECT_KEYS = ["parentComment", "parent"];

function extractCommentUrnFromNode(node) {
    if (!node || typeof node !== "object") return null;
    for (const key of COMMENT_URN_KEYS) {
        const value = node[key];
        if (typeof value === "string" && COMMENT_URN_RX.test(value)) return value;
    }
    return null;
}

function extractParentCommentUrnFromNode(node) {
    if (!node || typeof node !== "object") return null;
    for (const key of PARENT_URN_DIRECT_KEYS) {
        const value = node[key];
        if (typeof value === "string" && COMMENT_URN_RX.test(value)) return value;
    }
    for (const key of PARENT_OBJECT_KEYS) {
        const child = node[key];
        if (child && typeof child === "object") {
            const nested = extractCommentUrnFromNode(child);
            if (nested) return nested;
        }
    }
    return null;
}

function extractMappingsFromVoyagerPayload(payload) {
    const out = [];
    const seen = new Set();
    const stack = [payload];
    const visited = new WeakSet();

    while (stack.length > 0) {
        const node = stack.pop();
        if (!node || typeof node !== "object") continue;
        if (visited.has(node)) continue;
        visited.add(node);

        const selfUrn = extractCommentUrnFromNode(node);
        if (selfUrn && !seen.has(selfUrn)) {
            const parentUrn = extractParentCommentUrnFromNode(node);
            if (parentUrn && parentUrn !== selfUrn) {
                out.push({ commentUrn: selfUrn, parentCommentUrn: parentUrn });
                seen.add(selfUrn);
            }
        }

        if (Array.isArray(node)) {
            for (const item of node) stack.push(item);
        } else {
            for (const key in node) {
                if (Object.prototype.hasOwnProperty.call(node, key)) stack.push(node[key]);
            }
        }
    }

    return out;
}

function installVoyagerInterceptor(targetWindow) {
    const win = targetWindow || (typeof window !== "undefined" ? window : null);
    if (!win) return;
    if (win.__wingmanVoyagerInterceptorInstalled) return;
    win.__wingmanVoyagerInterceptorInstalled = true;

    const postMappings = (mappings) => {
        if (!Array.isArray(mappings) || mappings.length === 0) return;
        try {
            win.postMessage({ source: WINGMAN_VOYAGER_MESSAGE_SOURCE, mappings }, win.origin || "*");
        } catch (_error) { /* ignore */ }
    };

    const handlePayload = (payload) => {
        try {
            const mappings = extractMappingsFromVoyagerPayload(payload);
            postMappings(mappings);
        } catch (_error) { /* ignore */ }
    };

    const isVoyagerUrl = (url) => {
        if (typeof url !== "string") {
            try { url = String(url); } catch (_e) { return false; }
        }
        return VOYAGER_URL_RX.test(url);
    };

    // fetch hook
    if (typeof win.fetch === "function") {
        const originalFetch = win.fetch;
        win.fetch = function wingmanFetchHook(input, _init) {
            const result = originalFetch.apply(this, arguments);
            try {
                const url = typeof input === "string"
                    ? input
                    : (input && typeof input.url === "string" ? input.url : "");
                if (isVoyagerUrl(url)) {
                    Promise.resolve(result).then((response) => {
                        if (!response || typeof response.clone !== "function") return;
                        const contentType = (response.headers?.get?.("content-type") || "").toLowerCase();
                        if (!contentType.includes("json")) return;
                        response.clone().json().then(handlePayload).catch(() => { /* ignore */ });
                    }, () => { /* ignore */ });
                }
            } catch (_error) { /* ignore */ }
            return result;
        };
    }

    // XHR hook
    if (typeof win.XMLHttpRequest === "function") {
        const proto = win.XMLHttpRequest.prototype;
        const origOpen = proto.open;
        const origSend = proto.send;
        proto.open = function wingmanXhrOpen(method, url) {
            try { this.__wingmanVoyagerUrl = typeof url === "string" ? url : ""; } catch (_e) { /* ignore */ }
            return origOpen.apply(this, arguments);
        };
        proto.send = function wingmanXhrSend() {
            try {
                if (isVoyagerUrl(this.__wingmanVoyagerUrl)) {
                    this.addEventListener("load", () => {
                        try {
                            const ct = (this.getResponseHeader?.("content-type") || "").toLowerCase();
                            if (!ct.includes("json")) return;
                            const text = this.responseType && this.responseType !== "text" && this.responseType !== ""
                                ? null
                                : this.responseText;
                            if (typeof text !== "string" || text.length === 0) return;
                            const payload = JSON.parse(text);
                            handlePayload(payload);
                        } catch (_error) { /* ignore */ }
                    });
                }
            } catch (_error) { /* ignore */ }
            return origSend.apply(this, arguments);
        };
    }
}

// Install immediately when loaded as a content script in the MAIN world.
if (typeof window !== "undefined" && typeof document !== "undefined") {
    installVoyagerInterceptor(window);
}

const wingmanVoyagerInterceptor = {
    WINGMAN_VOYAGER_MESSAGE_SOURCE,
    VOYAGER_URL_RX,
    COMMENT_URN_RX,
    extractCommentUrnFromNode,
    extractParentCommentUrnFromNode,
    extractMappingsFromVoyagerPayload,
    installVoyagerInterceptor
};

if (typeof globalThis !== "undefined") {
    globalThis.WingmanVoyagerInterceptor = wingmanVoyagerInterceptor;
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = wingmanVoyagerInterceptor;
}
