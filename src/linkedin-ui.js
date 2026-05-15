/* global module */

const DEFAULT_LAYOUT_CONFIG = {
    desktopMinViewport: 1180,
    minPanelWidth: 320,
    maxPanelWidth: 380,
    gap: 24,
    topOffset: 96,
    viewportMargin: 16,
    minPanelHeight: 220,
    floatingWidth: 380
};

function getNextActivePostId(currentPostId, clickedPostId) {
    return currentPostId === clickedPostId ? null : clickedPostId;
}

function getFloatingPosition(viewportWidth, viewportHeight, postRect, settings) {
    const width = Math.min(settings.floatingWidth, viewportWidth - 2 * settings.viewportMargin);
    const maxHeight = Math.max(
        settings.minPanelHeight,
        viewportHeight - settings.topOffset - settings.viewportMargin
    );

    let top, left;

    if (postRect) {
        const spaceRight = viewportWidth - postRect.right - settings.viewportMargin;
        if (spaceRight >= width + settings.gap) {
            left = postRect.right + settings.gap;
        } else {
            left = Math.max(settings.viewportMargin, viewportWidth - width - settings.viewportMargin);
        }
        top = Math.max(
            settings.topOffset,
            Math.min(postRect.top, viewportHeight - settings.minPanelHeight - settings.viewportMargin)
        );
    } else {
        left = Math.max(settings.viewportMargin, viewportWidth - width - settings.viewportMargin);
        top = settings.topOffset;
    }

    return { width, top, left, maxHeight };
}

function getCompanionLayout({ viewportWidth, viewportHeight, postRect, config = {} }) {
    const settings = { ...DEFAULT_LAYOUT_CONFIG, ...config };

    if (!postRect || viewportWidth < settings.desktopMinViewport) {
        return {
            mode: "floating",
            ...getFloatingPosition(viewportWidth, viewportHeight, postRect, settings)
        };
    }

    const availableRight = viewportWidth - postRect.right - settings.gap - settings.viewportMargin;
    if (availableRight < settings.minPanelWidth) {
        return {
            mode: "floating",
            ...getFloatingPosition(viewportWidth, viewportHeight, postRect, settings)
        };
    }

    const width = Math.min(settings.maxPanelWidth, availableRight);
    const maxTop = Math.max(settings.topOffset, viewportHeight - settings.minPanelHeight - settings.viewportMargin);
    const top = Math.max(settings.topOffset, Math.min(postRect.top, maxTop));
    const left = Math.min(
        viewportWidth - settings.viewportMargin - width,
        postRect.right + settings.gap
    );
    const maxHeight = Math.max(
        settings.minPanelHeight,
        viewportHeight - top - settings.viewportMargin
    );

    return {
        mode: "side",
        width,
        top,
        left,
        maxHeight
    };
}

const wingmanLinkedInUi = {
    DEFAULT_LAYOUT_CONFIG,
    getCompanionLayout,
    getFloatingPosition,
    getNextActivePostId
};

if (typeof globalThis !== "undefined") {
    globalThis.WingmanLinkedInUi = wingmanLinkedInUi;
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = wingmanLinkedInUi;
}
