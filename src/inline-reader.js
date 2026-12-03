/**
 * Inline reading: highlight the sentence/word in the host lesson text with the
 * CSS Custom Highlight API. No DOM mutation and no reader surface.
 *
 * The narrator speaks a normalized form of the lesson: markdown emphasis and
 * code fences are removed and LaTeX is turned into words. The rendered lesson
 * therefore rarely matches a spoken sentence character-for-character, and a
 * sentence is usually split across several text nodes (bold spans, inline
 * code, KaTeX). Anchoring searches every rendered passage by a compact
 * alphanumeric projection, then expands to whole matching blocks so a spoken
 * sentence never highlights only half of what the learner can see.
 */

const SENTENCE_HIGHLIGHT = "teto-reading-sentence";
const WORD_HIGHLIGHT = "teto-reading-word";

const SOURCE_SELECTOR = ".lh-source-passage";
const TRANSCRIPT_SELECTOR = ".lh-transcript-column";
const BLOCK_SELECTOR = "p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,figcaption";

const WORD_CHAR = /[\p{L}\p{N}]/u;
const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION"]);

const STOPWORDS = new Set([
  "the", "and", "that", "with", "for", "from", "this", "these", "those", "then", "than",
  "when", "what", "which", "while", "where", "why", "how", "into", "onto", "over", "under",
  "have", "has", "had", "are", "was", "were", "will", "would", "should", "could", "can",
  "may", "must", "not", "but", "you", "your", "yours", "our", "ours", "its", "it's",
  "they", "their", "them", "there", "here", "all", "any", "some", "one", "two", "three",
  "because", "about", "also", "just", "only", "very", "more", "most", "such", "same",
  "does", "did", "doing", "been", "being", "each", "other", "another", "between", "through",
]);

function supported() {
  return typeof CSS !== "undefined" && CSS.highlights && typeof Highlight !== "undefined";
}

function visible(element) {
  if (!element || !element.isConnected) return false;
  if (element.closest("[hidden], [aria-hidden='true']")) return false;
  return element.getClientRects().length > 0;
}

function isSkipped(element) {
  if (!element) return true;
  if (element.closest(".teto-reader, .teto-inline, .teto-dialog")) return true;
  return SKIPPED_TAGS.has(element.tagName);
}

function lower(ch) {
  const value = ch.toLowerCase();
  return value || ch;
}

/** Lowercase alphanumeric projection used for exact, formatting-insensitive matching. */
function compact(text) {
  const value = String(text ?? "").normalize("NFKC").toLowerCase();
  let output = "";
  for (const ch of value) if (WORD_CHAR.test(ch)) output += ch;
  return output;
}

/** Words plus their offsets in the compact projection. */
function compactWords(text) {
  const value = String(text ?? "").normalize("NFKC").toLowerCase();
  const words = [];
  let current = null;
  let offset = 0;
  for (const ch of value) {
    if (WORD_CHAR.test(ch)) {
      if (!current) current = { text: "", start: offset };
      for (const part of lower(ch)) {
        current.text += part;
        offset += 1;
      }
    } else if (current) {
      current.end = offset;
      words.push(current);
      current = null;
    }
  }
  if (current) {
    current.end = offset;
    words.push(current);
  }
  return words;
}

function significantWords(sentence) {
  return [...new Set(compactWords(sentence).map((word) => word.text).filter(
    (word) => word.length >= 3 && !STOPWORDS.has(word),
  ))];
}

/**
 * Flatten one rendered block into a compact string plus a map back to the DOM.
 * `tokens` keeps word offsets so a fuzzy match still produces a real Range.
 */
function scanBlock(element) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      if (isSkipped(node.parentElement)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const chars = [];
  const map = [];
  const tokens = [];
  let token = null;
  let node = walker.nextNode();
  while (node) {
    const value = node.nodeValue;
    for (let index = 0; index < value.length; index += 1) {
      const ch = value[index];
      if (WORD_CHAR.test(ch)) {
        if (!token) token = { text: "", start: chars.length };
        for (const part of lower(ch)) {
          chars.push(part);
          map.push({ node, offset: index });
          token.text += part;
        }
      } else if (token) {
        token.end = chars.length;
        tokens.push(token);
        token = null;
      }
    }
    node = walker.nextNode();
  }
  if (token) {
    token.end = chars.length;
    tokens.push(token);
  }
  return { element, chars: chars.join(""), map, tokens };
}

function candidateBlocks() {
  const passages = [...document.querySelectorAll(SOURCE_SELECTOR)]
    .filter((element) => visible(element) && element.textContent.trim());
  // The host view can lag the rendered transcript (for example while a newer
  // question card is still committing), so search every rendered passage and
  // prefer the newest one instead of assuming the last DOM node is the lesson.
  const roots = passages.length
    ? passages.reverse()
    : [...document.querySelectorAll(TRANSCRIPT_SELECTOR)].filter(visible).reverse();
  const chosen = [];
  for (const root of (roots.length ? roots : [document.body])) {
    const blocks = [...root.querySelectorAll(BLOCK_SELECTOR)]
      .filter((element) => visible(element) && element.textContent.trim());
    // Prefer leaf blocks: `li > p` would otherwise scan the same text twice.
    const leaves = blocks.filter((element) => ![...element.children].some((child) => child.matches(BLOCK_SELECTOR)));
    chosen.push(...(leaves.length ? leaves : (blocks.length ? blocks : [root])));
  }
  return chosen.map(scanBlock).filter((block) => block.chars.length > 0);
}

function rangeBetween(start, end) {
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  return range;
}

function wholeBlockRange(block) {
  if (!block.map.length) return null;
  return rangeBetween(block.map[0], block.map[block.map.length - 1]);
}

function exactLocation(block, at, needleLength, words) {
  const start = block.map[at];
  const end = block.map[at + needleLength - 1];
  if (!start || !end) return null;
  const range = rangeBetween(start, end);
  return {
    block,
    at,
    needleLength,
    words,
    exact: true,
    range,
    ranges: [range],
    element: block.element,
  };
}

function findTokenRun(block, needleTokens) {
  const size = needleTokens.length;
  for (let index = 0; index + size <= block.tokens.length; index += 1) {
    let matched = true;
    for (let offset = 0; offset < size; offset += 1) {
      if (block.tokens[index + offset].text !== needleTokens[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return { start: block.tokens[index].start, end: block.tokens[index + size - 1].end };
  }
  return null;
}

function documentOrder(a, b) {
  if (a === b) return 0;
  return a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

/**
 * Fuzzy anchoring: find the strongest word run, then include every block in
 * the same passage that clearly carries the same sentence. Whole blocks are
 * highlighted so headings, display equations and prose that the spoken form
 * paraphrases are all covered.
 */
function fuzzyLocation(sentence) {
  const words = compactWords(sentence);
  if (words.length < 2) return null;
  const texts = words.map((word) => word.text);
  const blocks = candidateBlocks();
  if (!blocks.length) return null;

  let primary = null;
  const max = Math.min(10, texts.length);
  outer:
  for (let size = max; size >= 3; size -= 1) {
    for (let offset = 0; offset + size <= texts.length; offset += 1) {
      const needle = texts.slice(offset, offset + size);
      const significant = needle.filter((word) => word.length >= 3).length;
      if (significant < 2) continue;
      if (needle.join("").length < 12) continue;
      for (const block of blocks) {
        if (findTokenRun(block, needle)) { primary = block; break outer; }
      }
    }
  }

  const scope = primary
    ? blocks.filter((block) => block.element.closest(SOURCE_SELECTOR) === primary.element.closest(SOURCE_SELECTOR))
    : blocks;
  const wanted = significantWords(sentence);
  const wantedSet = new Set(wanted);
  const scored = scope.map((block) => {
    const found = new Set(block.tokens.map((token) => token.text));
    let hits = 0;
    for (const word of wantedSet) if (found.has(word)) hits += 1;
    const coverage = wanted.length ? hits / wanted.length : 0;
    return { block, hits, coverage, score: coverage * 0.8 + Math.min(hits, 12) / 60 };
  });
  const minimumHits = Math.min(6, Math.max(3, Math.ceil(wanted.length * 0.16)));
  let selected = scored
    .filter((item) => item.coverage >= 0.34 && item.hits >= minimumHits)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  if (primary && !selected.some((item) => item.block === primary)) {
    selected.push({ block: primary, hits: 0, coverage: 0, score: 0 });
  }
  if (!selected.length) selected = scored.sort((a, b) => b.score - a.score).slice(0, 1);
  if (!selected.length) return null;
  selected.sort((a, b) => documentOrder(a.block, b.block));

  const ranges = [];
  for (const item of selected) {
    const range = wholeBlockRange(item.block);
    if (range) ranges.push(range);
  }
  if (!ranges.length) return null;
  const anchor = primary || selected[0].block;
  return {
    block: anchor,
    exact: false,
    range: ranges[0],
    ranges,
    element: anchor.element,
  };
}

function findText(sentence) {
  const needle = compact(sentence);
  if (!needle) return null;
  const blocks = candidateBlocks();
  for (const block of blocks) {
    const at = block.chars.indexOf(needle);
    if (at < 0) continue;
    const loc = exactLocation(block, at, needle.length, compactWords(sentence));
    if (loc) return loc;
  }
  return fuzzyLocation(sentence);
}

/** Rendered lesson blocks currently on screen, topmost first. */
export function visibleLessonBlocks() {
  const blocks = [...document.querySelectorAll(`${SOURCE_SELECTOR} ${BLOCK_SELECTOR}`)]
    .filter((element) => visible(element) && element.textContent.trim());
  const leaves = blocks.filter((element) => ![...element.children].some((child) => child.matches(BLOCK_SELECTOR)));
  return (leaves.length ? leaves : blocks)
    .map((element) => ({ element, rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => rect.bottom > 8 && rect.top < window.innerHeight * 0.82)
    .sort((a, b) => a.rect.top - b.rect.top)
    .map(({ element }) => element);
}

/** The topmost rendered lesson block the learner is looking at. */
export function topVisibleBlock(options) {
  return visibleLessonBlocks(options)[0] ?? null;
}

/** Best spoken sentence for a clicked/visible block, or -1 when unrelated. */
export function sentenceIndexForBlock(sentences, element) {
  const block = element?.closest?.(BLOCK_SELECTOR) ?? element;
  if (!block || !Array.isArray(sentences) || !sentences.length) return -1;
  const target = scanBlock(block);
  if (!target.tokens.length) return -1;
  const found = new Set(target.tokens.map((token) => token.text));
  let best = -1;
  let bestScore = 0;
  sentences.forEach((sentence, index) => {
    const words = significantWords(sentence);
    if (!words.length) return;
    let hits = 0;
    for (const word of words) if (found.has(word)) hits += 1;
    const coverage = hits / words.length;
    const score = coverage * 0.82 + Math.min(hits, 10) / 50;
    if (score > bestScore) { bestScore = score; best = index; }
  });
  return bestScore >= 0.28 ? best : -1;
}

export class InlineReader {
  constructor(app) {
    this.app = app;
    this.loc = null;
    this.sentence = "";
    this.words = [];
    this.wordTimer = 0;
    this.currentWord = -1;
  }

  attach() {
    if (!supported()) return false;
    return true;
  }

  highlight(sentence, { scroll = true } = {}) {
    this.sentence = sentence;
    if (!supported()) return false;
    const loc = findText(sentence);
    // A fragment such as "is equivalent to …" belongs to a display equation
    // whose spoken form has no literal prose. Keep the previous sentence
    // highlighted instead of clearing it and leaving the learner with nothing.
    if (!loc) return false;
    this.stopWords();
    this.loc = loc;
    this.words = loc.words || [];
    try {
      CSS.highlights.set(SENTENCE_HIGHLIGHT, new Highlight(...loc.ranges));
    } catch {
      this.loc = null;
      this.words = [];
      return false;
    }
    if (scroll) {
      try { loc.element.scrollIntoView({ block: "center", behavior: "smooth" }); } catch { /* ignore */ }
    }
    if (loc.exact) this.startWords();
    return true;
  }

  startWords() {
    this.stopWords();
    if (!this.loc?.exact || !this.words.length || !supported()) return;
    this.wordTimer = window.setInterval(() => this.updateWord(), 100);
  }

  updateWord() {
    const audio = this.app.audio;
    if (!this.loc?.exact || !audio || !this.words.length) return;
    const duration = Number(audio.duration) || 0;
    if (duration <= 0) return;
    const ratio = Math.max(0, Math.min(0.999, audio.currentOffset() / duration));
    const index = Math.min(this.words.length - 1, Math.floor(ratio * this.words.length));
    if (index === this.currentWord) return;
    this.currentWord = index;
    const word = this.words[index];
    const start = this.loc.block.map[this.loc.at + word.start];
    const end = this.loc.block.map[this.loc.at + word.end - 1];
    if (!start || !end) return;
    try {
      CSS.highlights.set(WORD_HIGHLIGHT, new Highlight(rangeBetween(start, end)));
    } catch { /* ignore */ }
  }

  stopWords() {
    if (this.wordTimer) window.clearInterval(this.wordTimer);
    this.wordTimer = 0;
    this.currentWord = -1;
    if (supported()) CSS.highlights.delete(WORD_HIGHLIGHT);
  }

  clear() {
    this.stopWords();
    if (supported()) {
      CSS.highlights.delete(SENTENCE_HIGHLIGHT);
      CSS.highlights.delete(WORD_HIGHLIGHT);
    }
    this.loc = null;
    this.sentence = "";
    this.words = [];
  }
}
