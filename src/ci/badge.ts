import { escapeHtml } from "../permissions/index.js";

export interface BadgeOptions {
  pinnedCount: number;
  drifted: boolean;
}

/**
 * Generates a self-contained static SVG badge with accessible text + symbol
 * (never color-only, no external requests, no safety/certification claims).
 */
export function renderBadgeSvg(options: BadgeOptions): string {
  const count = Math.max(0, Math.floor(options.pinnedCount));
  const leftText = "pinwarden";
  const rightText = options.drifted
    ? `drift ! (${count} pinned)`
    : `pinned ✓ (${count} ${count === 1 ? "item" : "items"})`;

  const leftWidth = 74;
  const rightWidth = Math.max(118, rightText.length * 6.8 + 16);
  const totalWidth = Math.round(leftWidth + rightWidth);
  const rightColor = options.drifted ? "#991b1b" : "#166534";

  const safeLeft = escapeHtml(leftText);
  const safeRight = escapeHtml(rightText);
  const rightCenter = Math.round(leftWidth + rightWidth / 2);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${safeLeft}: ${safeRight}">
  <title>${safeLeft}: ${safeRight}</title>
  <rect width="${leftWidth}" height="20" rx="3" fill="#374151"/>
  <rect x="${leftWidth}" width="${Math.round(rightWidth)}" height="20" rx="3" fill="${rightColor}"/>
  <rect x="${leftWidth}" width="4" height="20" fill="${rightColor}"/>
  <g fill="#ffffff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${Math.round(leftWidth / 2)}" y="14">${safeLeft}</text>
    <text x="${rightCenter}" y="14">${safeRight}</text>
  </g>
</svg>
`;
}
