import type { NewsletterDraft } from './types.ts';

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizePublicHref(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '#';
    }
    return parsed.toString();
  } catch {
    return '#';
  }
}

export function renderNewsletterMarkdown(draft: NewsletterDraft): string {
  const lines: string[] = [];
  lines.push(`Subject: ${draft.subject}`);
  lines.push('');
  lines.push(`# ${draft.title}`);
  if (draft.subtitle) {
    lines.push(`*${draft.subtitle}*`);
  }
  lines.push('');
  lines.push(draft.introduction);
  lines.push('');

  if (draft.limitationNote) {
    lines.push(`> **Research Coverage Note:** ${draft.limitationNote}`);
    lines.push('');
  }

  lines.push('---');
  lines.push('');

  draft.articles.forEach((article, idx) => {
    const safeUrl = sanitizePublicHref(article.url);
    const dateMeta = article.publishedAt ? ` · ${article.publishedAt}` : '';
    lines.push(`## ${idx + 1}. ${article.title}`);
    lines.push(`*Source: ${article.sourceName}${dateMeta}*`);
    lines.push('');
    lines.push(article.summary);
    lines.push('');
    lines.push(`**Key takeaway:** ${article.keyTakeaway}`);
    lines.push('');
    lines.push(`[Read original article](${safeUrl})`);
    lines.push('');
  });

  lines.push('---');
  lines.push('');
  lines.push(draft.closing);
  lines.push('');
  return lines.join('\n');
}

export function renderNewsletterHtml(draft: NewsletterDraft): string {
  const articleCards = draft.articles
    .map((article, idx) => {
      const safeUrl = escapeHtml(sanitizePublicHref(article.url));
      const published = article.publishedAt ? ` &middot; ${escapeHtml(article.publishedAt)}` : '';
      return `
        <article style="padding: 24px 0; border-bottom: 1px solid #e2e8f0;">
          <div style="font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif; font-size: 12px; color: #64748b; margin-bottom: 6px;">
            ${String(idx + 1).padStart(2, '0')} &middot; ${escapeHtml(article.sourceName)}${published}
          </div>
          <h2 style="margin: 0 0 10px 0; font-family: 'Source Serif 4', Georgia, serif; font-size: 20px; line-height: 1.35; color: #0f172a;">
            <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="color: #0f172a; text-decoration: none;">
              ${escapeHtml(article.title)}
            </a>
          </h2>
          <p style="margin: 0 0 12px 0; font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif; font-size: 15px; line-height: 1.65; color: #334155;">
            ${escapeHtml(article.summary)}
          </p>
          <p style="margin: 0 0 12px 0; font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif; font-size: 14px; line-height: 1.55; color: #0f172a;">
            <strong>Key takeaway:</strong> ${escapeHtml(article.keyTakeaway)}
          </p>
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif; font-size: 13px; font-weight: 600; color: #0f766e; text-decoration: underline;">
            Read full report at ${escapeHtml(article.sourceName)} &rarr;
          </a>
        </article>`;
    })
    .join('\n');

  const limitationBanner = draft.limitationNote
    ? `
      <div style="margin: 20px 0; padding: 14px 16px; background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 6px; font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif; font-size: 13px; line-height: 1.55; color: #92400e;">
        <strong>Research Coverage Note:</strong> ${escapeHtml(draft.limitationNote)}
      </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(draft.subject)}</title>
</head>
<body style="margin: 0; padding: 32px 16px; background-color: #f8fafc; color: #0f172a;">
  <div style="max-width: 680px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 40px 36px;">
    <header style="padding-bottom: 24px; border-bottom: 2px solid #0f172a;">
      <div style="font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif; font-size: 12px; color: #64748b; margin-bottom: 8px;">
        Subject: ${escapeHtml(draft.subject)}
      </div>
      <h1 style="margin: 0 0 8px 0; font-family: 'Source Serif 4', Georgia, serif; font-size: 30px; line-height: 1.2; color: #0f172a;">
        ${escapeHtml(draft.title)}
      </h1>
      ${
        draft.subtitle
          ? `<p style="margin: 0; font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif; font-size: 15px; color: #475569;">${escapeHtml(draft.subtitle)}</p>`
          : ''
      }
    </header>

    <section style="padding: 24px 0 8px 0; font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif; font-size: 16px; line-height: 1.7; color: #1e293b;">
      <p style="margin: 0;">${escapeHtml(draft.introduction)}</p>
      ${limitationBanner}
    </section>

    <main>
      ${articleCards}
    </main>

    <footer style="padding-top: 24px; font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif; font-size: 14px; line-height: 1.65; color: #475569;">
      <p style="margin: 0 0 12px 0;">${escapeHtml(draft.closing)}</p>
      <p style="margin: 0; font-size: 12px; color: #94a3b8;">
        Generated on ${escapeHtml(new Date(draft.generatedAt).toUTCString())} &middot; All links attributed to original publishers.
      </p>
    </footer>
  </div>
</body>
</html>`;
}
