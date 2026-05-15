/* global module */

// Runs in the ISOLATED content-script world. Receives comment→parent mappings
// that the MAIN-world interceptor extracts from Voyager API responses, and
// exposes lookup helpers used by linkedin-comment-context.js to reconstruct
// thread ancestry when the flat feed DOM offers no parent pointer.

const WINGMAN_VOYAGER_MESSAGE_SOURCE = "wingman-voyager-parent-map";
const COMMENT_URN_RX = /^urn:li:comment:\(/;

function createParentMap() {
    const map = new Map();

    function recordMapping(commentUrn, parentCommentUrn) {
        if (typeof commentUrn !== "string" || !COMMENT_URN_RX.test(commentUrn)) return false;
        if (typeof parentCommentUrn !== "string" || !COMMENT_URN_RX.test(parentCommentUrn)) return false;
        if (parentCommentUrn === commentUrn) return false;
        map.set(commentUrn, parentCommentUrn);
        return true;
    }

    function getParentUrn(commentUrn) {
        return map.get(commentUrn) || null;
    }

    function getAncestorUrns(commentUrn) {
        const out = [];
        const visited = new Set();
        let cursor = commentUrn;
        while (cursor && !visited.has(cursor)) {
            visited.add(cursor);
            const parent = map.get(cursor);
            if (!parent) break;
            out.push(parent);
            cursor = parent;
        }
        return out;
    }

    function size() { return map.size; }

    function clear() { map.clear(); }

    return { recordMapping, getParentUrn, getAncestorUrns, size, clear };
}

function attachMessageListener(targetWindow, parentMap) {
    if (!targetWindow || typeof targetWindow.addEventListener !== "function") return () => {};
    const handler = (event) => {
        if (event.source !== targetWindow) return;
        const data = event.data;
        if (!data || data.source !== WINGMAN_VOYAGER_MESSAGE_SOURCE) return;
        if (!Array.isArray(data.mappings)) return;
        for (const mapping of data.mappings) {
            if (!mapping) continue;
            parentMap.recordMapping(mapping.commentUrn, mapping.parentCommentUrn);
        }
    };
    targetWindow.addEventListener("message", handler);
    return () => targetWindow.removeEventListener("message", handler);
}

const defaultParentMap = createParentMap();

if (typeof window !== "undefined") {
    attachMessageListener(window, defaultParentMap);
}

const wingmanLinkedInParentMap = {
    WINGMAN_VOYAGER_MESSAGE_SOURCE,
    createParentMap,
    attachMessageListener,
    recordMapping: (commentUrn, parentCommentUrn) => defaultParentMap.recordMapping(commentUrn, parentCommentUrn),
    getParentUrn: (commentUrn) => defaultParentMap.getParentUrn(commentUrn),
    getAncestorUrns: (commentUrn) => defaultParentMap.getAncestorUrns(commentUrn),
    size: () => defaultParentMap.size(),
    clear: () => defaultParentMap.clear()
};

if (typeof globalThis !== "undefined") {
    globalThis.WingmanLinkedInParentMap = wingmanLinkedInParentMap;
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = wingmanLinkedInParentMap;
}
