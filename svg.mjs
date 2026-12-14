// Adapted from upstream score-artifacts.ts (MIT, see LICENSE)
import {Settings,rendering} from '@coderline/alphatab'
import {readFileSync} from 'node:fs'
function combineSvgParts(parts, totalWidth, totalHeight, fontBase64) {
    const width = Math.max(1, Math.ceil(totalWidth));
    const height = Math.max(1, Math.ceil(totalHeight));
    const content = parts.map((part) => part.svg.replace(/^<svg\b/, `<svg x="${part.x}" y="${part.y}"`)).join("");
    return `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
        `<style>@font-face{font-family:alphaTab;src:url(data:font/woff2;base64,${fontBase64}) format('woff2')} .at{font:34px alphaTab;dominant-baseline:middle}</style>` +
        `<rect width="100%" height="100%" fill="white"/>${content}</svg>`;
}
export function render(score, width=1200) {
    const settings = new Settings();
    settings.core.engine = "svg";
    settings.core.useWorkers = false;
    settings.core.enableLazyLoading = false;
    settings.display.scale = 1;
    const renderer = new rendering.ScoreRenderer(settings);
    renderer.width = width;
    const parts = [];
    let totalWidth = width;
    let totalHeight = 1;
    let renderingError;
    renderer.partialRenderFinished.on((event) => {
        if (typeof event.renderResult !== "string")
            return;
        parts.push({
            x: event.x,
            y: event.y,
            width: event.width,
            height: event.height,
            svg: event.renderResult
        });
        totalWidth = Math.max(totalWidth, event.totalWidth, event.x + event.width);
        totalHeight = Math.max(totalHeight, event.totalHeight, event.y + event.height);
    });
    renderer.error.on((error) => {
        renderingError = error;
    });
    try {
        renderer.renderScore(score, score.tracks.map((track) => track.index));
    }
    finally {
        renderer.destroy();
    }
    if (renderingError)
        throw renderingError;
    if (parts.length === 0)
        throw new Error("alphaTab did not produce SVG notation.");
    return combineSvgParts(parts, totalWidth, totalHeight, readFileSync(new URL('./node_modules/@coderline/alphatab/dist/font/Bravura.woff2',import.meta.url)).toString('base64'));
}
