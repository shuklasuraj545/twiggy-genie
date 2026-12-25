import { Fragment, type ReactNode } from 'react';

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let lastIndex = 0;
  let key = 0;

  for (const match of text.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      nodes.push(text.slice(lastIndex, idx));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={key++} className="rounded bg-stone-100 px-1 py-0.5 font-mono text-xs">
          {token.slice(1, -1)}
        </code>,
      );
    }
    lastIndex = idx + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = parseTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

/**
 * Renders limited markdown (bold, italic, inline code, tables, bullet/numbered lists, paragraphs)
 * purely via React nodes (no dangerouslySetInnerHTML), so any raw HTML is safely escaped.
 */
export function SafeMarkdown({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/);

  return (
    <div className="space-y-2">
      {blocks.map((block, bIdx) => {
        const lines = block.split('\n').filter((l) => l.length > 0);
        const isTable =
          lines.length >= 2 &&
          lines[0]!.includes('|') &&
          isTableSeparator(lines[1]!);

        if (isTable) {
          const headers = parseTableRow(lines[0]!);
          const rows = lines.slice(2).map(parseTableRow);
          return (
            <div key={bIdx} className="overflow-x-auto">
              <table className="min-w-full border-collapse text-xs border border-stone-200">
                <thead>
                  <tr className="bg-stone-100">
                    {headers.map((h, hIdx) => (
                      <th
                        key={hIdx}
                        className="border border-stone-200 px-2 py-1 text-left font-semibold text-stone-800"
                      >
                        {renderInline(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, rIdx) => (
                    <tr key={rIdx} className="odd:bg-white even:bg-stone-50/50">
                      {headers.map((_, cIdx) => (
                        <td key={cIdx} className="border border-stone-200 px-2 py-1 text-stone-700">
                          {renderInline(row[cIdx] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        const isBulletList = lines.length > 0 && lines.every((l) => /^\s*[-*]\s+/.test(l));
        const isOrderedList = lines.length > 0 && lines.every((l) => /^\s*\d+\.\s+/.test(l));

        if (isBulletList) {
          return (
            <ul key={bIdx} className="list-disc pl-5 space-y-1">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{renderInline(line.replace(/^\s*[-*]\s+/, ''))}</li>
              ))}
            </ul>
          );
        }

        if (isOrderedList) {
          return (
            <ol key={bIdx} className="list-decimal pl-5 space-y-1">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{renderInline(line.replace(/^\s*\d+\.\s+/, ''))}</li>
              ))}
            </ol>
          );
        }

        return (
          <p key={bIdx}>
            {lines.map((line, lIdx) => (
              <Fragment key={lIdx}>
                {lIdx > 0 && <br />}
                {renderInline(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
