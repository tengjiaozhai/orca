import { splitMarkdownDocLinkText } from '../../markdown/documents/markdown-doc-links'
import type { MarkdownTocItem } from '../../markdown/navigation/markdown-table-of-contents'
import { ASCII_PUNCTUATION_ESCAPE } from '../../markdown/source-scanning/markdown-link-destination'
import { foldWhitespace } from '../../../../../../shared/text/whitespace-folding'

// Match all TOC levels, including h4/h5, so every listed heading can resolve.
const RICH_MARKDOWN_TOC_HEADING_SELECTOR = 'h1, h2, h3, h4, h5'

// Image node views render alt text as an attribute, but the TOC title includes it.
function headingText(root: Node): string {
  const parts: string[] = []
  let underlinedRun = ''

  // The saved Markdown moves edge whitespace outside the underline delimiters.
  function flushUnderlinedRun(): void {
    if (!underlinedRun) {
      return
    }
    const core = underlinedRun.trim()
    if (core) {
      const lead = underlinedRun.slice(0, underlinedRun.length - underlinedRun.trimStart().length)
      const tail = underlinedRun.slice(underlinedRun.trimEnd().length)
      parts.push(lead, '++', core, '++', tail)
    } else {
      parts.push(underlinedRun)
    }
    underlinedRun = ''
  }

  // Coalesce adjacent underlined text across nested marks, but not across an unmarked image.
  function append(value: string, underline: boolean): void {
    if (underline) {
      underlinedRun += value
      return
    }
    flushUnderlinedRun()
    parts.push(value)
  }

  function visit(node: Node, inheritedUnderline: boolean): void {
    if (node.nodeType === Node.TEXT_NODE) {
      append(node.textContent ?? '', inheritedUnderline)
      return
    }
    if (!(node instanceof Element)) {
      return
    }
    const underline = inheritedUnderline || node.tagName === 'U'
    if (node.tagName === 'IMG') {
      append(node.getAttribute('alt') ?? '', underline)
      return
    }
    // KaTeX renders multiple text copies; keep the outline's original formula text.
    if (node.matches('[data-type="inline-math"][data-latex]')) {
      const latex = node.getAttribute('data-latex') ?? ''
      append(`$${latex.replace(ASCII_PUNCTUATION_ESCAPE, '$1')}$`, underline)
      return
    }
    node.childNodes.forEach((child) => visit(child, underline))
  }

  visit(root, false)
  flushUnderlinedRun()
  return parts.join('')
}

function matchingTitle(value: string): string {
  return foldWhitespace(
    splitMarkdownDocLinkText(value)
      .map((part) => (part.type === 'text' ? part.value : part.label))
      .join('')
  )
}

export function findRichMarkdownTocHeadingTarget(
  container: ParentNode,
  items: readonly MarkdownTocItem[],
  id: string
): HTMLElement | undefined {
  const target = items.find((item) => item.id === id)
  if (!target) {
    return undefined
  }

  const title = matchingTitle(target.title)
  const sameTitleIndex = items
    .filter((item) => matchingTitle(item.title) === title)
    .findIndex((item) => item.id === target.id)
  let remaining = Math.max(0, sameTitleIndex)
  for (const candidate of container.querySelectorAll<HTMLElement>(
    RICH_MARKDOWN_TOC_HEADING_SELECTOR
  )) {
    if (matchingTitle(headingText(candidate)) === title) {
      if (remaining === 0) {
        return candidate
      }
      remaining -= 1
    }
  }
  return undefined
}
