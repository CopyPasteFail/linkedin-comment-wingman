const test = require("node:test");
const assert = require("node:assert/strict");

const {
    findAncestorCommentEntity,
    findThreadRoot,
    findExpandButtons,
    collectPriorCommentsInThread,
    expandHiddenThreadReplies
} = require("../src/linkedin-comment-context.js");

// Minimal DOM-like node factory sufficient for the module under test.
// Supports: parentElement, classList.contains, matches, querySelectorAll, contains, compareDocumentPosition, innerText, click.
function makeNode({ classes = [], matchesSelectors = [], innerText = "", textContent = "", children = [], onClick = null } = {}) {
    const node = {
        parentElement: null,
        classList: {
            contains(cls) { return classes.includes(cls); }
        },
        _classes: classes,
        _matchesSelectors: matchesSelectors,
        matches(selector) { return matchesSelectors.includes(selector); },
        innerText,
        textContent: textContent || innerText,
        children,
        _descendants: [],
        querySelectorAll(selector) {
            const selectors = selector.split(",").map((s) => s.trim());
            return node._descendants.filter((d) => selectors.some((s) => d.matches(s) || d._matchesSelectors?.includes(s)));
        },
        contains(other) {
            if (other === node) return true;
            return node._descendants.includes(other);
        },
        compareDocumentPosition(other) {
            const selfIdx = node._order;
            const otherIdx = other._order;
            if (selfIdx == null || otherIdx == null) return 0;
            if (otherIdx < selfIdx) return 2; // DOCUMENT_POSITION_PRECEDING
            if (otherIdx > selfIdx) return 4; // DOCUMENT_POSITION_FOLLOWING
            return 0;
        },
        click() {
            if (typeof onClick === "function") onClick();
        },
        _onClick: onClick
    };
    return node;
}

function linkParent(parent, child) {
    child.parentElement = parent;
}

test("findAncestorCommentEntity returns the nearest comment-entity ancestor", () => {
    const commentParent = makeNode({ classes: ["comments-comment-entity"] });
    const inner = makeNode({ classes: ["comments-thread-item"] });
    const leaf = makeNode({});
    linkParent(commentParent, inner);
    linkParent(inner, leaf);

    assert.equal(findAncestorCommentEntity(leaf), commentParent);
});

test("findAncestorCommentEntity returns null when no ancestor is a comment entity", () => {
    const parent = makeNode({});
    const leaf = makeNode({});
    linkParent(parent, leaf);

    assert.equal(findAncestorCommentEntity(leaf), null);
});

test("findThreadRoot climbs to the topmost comment-entity ancestor", () => {
    const topLevelComment = makeNode({ classes: ["comments-comment-entity"] });
    const nestedWrapper = makeNode({ classes: ["comments-thread-item"] });
    const reply = makeNode({ classes: ["comments-comment-entity"] });
    const repliesWrapper = makeNode({ classes: ["comments-thread-entity"] });
    linkParent(topLevelComment, repliesWrapper);
    linkParent(repliesWrapper, nestedWrapper);
    linkParent(nestedWrapper, reply);

    assert.equal(findThreadRoot(reply), topLevelComment);
});

test("findThreadRoot returns the entity itself when it has no comment ancestors", () => {
    const comment = makeNode({ classes: ["comments-comment-entity"] });
    assert.equal(findThreadRoot(comment), comment);
});

test("findExpandButtons matches buttons whose text signals collapsed replies", () => {
    const btnSeePrev = makeNode({ matchesSelectors: ["button"], innerText: "See previous replies" });
    const btnLoadMore = makeNode({ matchesSelectors: ["button"], innerText: "Load more replies" });
    const btnUnrelated = makeNode({ matchesSelectors: ["button"], innerText: "Like" });
    const scope = makeNode({});
    scope._descendants = [btnSeePrev, btnLoadMore, btnUnrelated];

    const buttons = findExpandButtons(scope);
    assert.equal(buttons.length, 2);
    assert.ok(buttons.includes(btnSeePrev));
    assert.ok(buttons.includes(btnLoadMore));
});

test("findExpandButtons returns an empty list when scope is missing", () => {
    assert.deepEqual(findExpandButtons(null), []);
});

test("collectPriorCommentsInThread returns preceding comments within the thread root", () => {
    // Thread: topLevel → reply1 → reply2 (target) → reply3
    const topLevel = makeNode({ classes: ["comments-comment-entity"], matchesSelectors: [".comments-comment-entity"] });
    topLevel._order = 0;
    const reply1 = makeNode({ classes: ["comments-comment-entity"], matchesSelectors: [".comments-comment-entity"] });
    reply1._order = 1;
    const reply2 = makeNode({ classes: ["comments-comment-entity"], matchesSelectors: [".comments-comment-entity"] });
    reply2._order = 2;
    const reply3 = makeNode({ classes: ["comments-comment-entity"], matchesSelectors: [".comments-comment-entity"] });
    reply3._order = 3;

    // Topology so findThreadRoot(reply2) lands on topLevel
    linkParent(topLevel, reply1);
    linkParent(reply1, reply2);
    linkParent(reply2, reply3);

    topLevel._descendants = [reply1, reply2, reply3];

    const priors = collectPriorCommentsInThread(reply2);
    assert.ok(priors.includes(topLevel), "topLevel parent should be included");
    assert.ok(priors.includes(reply1), "reply1 (preceding) should be included");
    assert.ok(!priors.includes(reply2), "target comment should be excluded");
    assert.ok(!priors.includes(reply3), "reply3 (following) should be excluded");
});

test("collectPriorCommentsInThread returns an empty list for a standalone top-level comment", () => {
    const comment = makeNode({ classes: ["comments-comment-entity"], matchesSelectors: [".comments-comment-entity"] });
    comment._order = 0;
    comment._descendants = [];
    assert.deepEqual(collectPriorCommentsInThread(comment), []);
});

test("expandHiddenThreadReplies clicks matching buttons and resolves when no more remain", async () => {
    let seePrevClicked = 0;
    const scope = makeNode({});
    const btn = makeNode({ matchesSelectors: ["button"], innerText: "See previous replies", onClick: () => {
        seePrevClicked++;
        // Simulate LinkedIn removing the button after click
        scope._descendants = [];
    } });
    scope._descendants = [btn];

    const outcome = await expandHiddenThreadReplies(scope, { timeoutMs: 1500 });

    assert.equal(seePrevClicked, 1);
    assert.equal(outcome.success, true);
    assert.equal(outcome.timedOut, false);
    assert.equal(outcome.remainingExpandButtons, 0);
});

test("expandHiddenThreadReplies reports timeout when expand buttons persist", async () => {
    const scope = makeNode({});
    let clicks = 0;
    const stubborn = makeNode({ matchesSelectors: ["button"], innerText: "Load more replies", onClick: () => { clicks++; } });
    scope._descendants = [stubborn];

    const outcome = await expandHiddenThreadReplies(scope, { timeoutMs: 400 });

    assert.equal(outcome.timedOut, true);
    assert.equal(outcome.success, false);
    assert.ok(outcome.remainingExpandButtons >= 1);
    assert.ok(clicks >= 1, "should have attempted at least one click");
});
