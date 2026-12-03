/**
 * Turn a LearnHarness session snapshot into speakable passages.
 *
 * The view context is deliberately rich: it contains reasoning, tool calls,
 * question payloads and hidden drafts. We only read committed assistant text
 * parts, because those are the lesson prose the learner sees.
 */

const GREEK = {
  alpha: "alpha", beta: "beta", gamma: "gamma", delta: "delta", epsilon: "epsilon",
  zeta: "zeta", eta: "eta", theta: "theta", iota: "iota", kappa: "kappa",
  lambda: "lambda", mu: "mu", nu: "nu", xi: "xi", omicron: "omicron", pi: "pi",
  rho: "rho", sigma: "sigma", tau: "tau", upsilon: "upsilon", phi: "phi",
  chi: "chi", psi: "psi", omega: "omega", Gamma: "Gamma", Delta: "Delta",
  Theta: "Theta", Lambda: "Lambda", Xi: "Xi", Pi: "Pi", Sigma: "Sigma",
  Phi: "Phi", Psi: "Psi", Omega: "Omega",
};

const SYMBOLS = [
  [/\\mathbb\s*\{([^{}]*)\}/g, "$1"],
  [/\\mathcal\s*\{([^{}]*)\}/g, "$1"],
  [/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1 over $2"],
  [/\\dfrac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1 over $2"],
  [/\\sqrt\s*\{([^{}]*)\}/g, "square root of $1"],
  [/\\sqrt\s*\[([^\]]*)\]\s*\{([^{}]*)\}/g, "$1 root of $2"],
  [/\\text\s*\{([^{}]*)\}/g, "$1"],
  [/\\mathrm\s*\{([^{}]*)\}/g, "$1"],
  [/\\mathbf\s*\{([^{}]*)\}/g, "$1"],
  [/\\operatorname\s*\{([^{}]*)\}/g, "$1"],
  [/\\left|\\right|\\bigl?|\\Bigl?|\\biggl?|\\Biggl?/g, ""],
  [/\\cdot|\\times/g, " times "],
  [/\\land/g, " and "],
  [/\\lor/g, " or "],
  [/\\lnot|\\neg/g, " not "],
  [/\\equiv/g, " is equivalent to "],
  [/\\iff|\\Leftrightarrow/g, " if and only if "],
  [/\\mid/g, " such that "],
  [/\\setminus/g, " minus "],
  [/\\subseteq/g, " subset or equal to "],
  [/\\emptyset|\\varnothing/g, " the empty set "],
  [/\\sim/g, " is similar to "],
  [/\\cong/g, " is congruent to "],
  [/\\propto/g, " is proportional to "],
  [/\\dots|\\ldots|\\cdots/g, " and so on "],
  [/\\div/g, " divided by "],
  [/\\pm/g, " plus or minus "],
  [/\\leq?|\\le/g, " less than or equal to "],
  [/\\geq?|\\ge/g, " greater than or equal to "],
  [/\\neq?|\\ne/g, " not equal to "],
  [/\\approx/g, " approximately "],
  [/\\infty/g, " infinity "],
  [/\\sum/g, " sum of "],
  [/\\prod/g, " product of "],
  [/\\int/g, " integral of "],
  [/\\lim/g, " limit "],
  [/\\sin/g, " sine "],
  [/\\cos/g, " cosine "],
  [/\\tan/g, " tangent "],
  [/\\ln/g, " natural log "],
  [/\\log/g, " log "],
  [/\\pi/g, " pi "],
  [/\\theta/g, " theta "],
  [/\\alpha/g, " alpha "],
  [/\\beta/g, " beta "],
  [/\\gamma/g, " gamma "],
  [/\\delta/g, " delta "],
  [/\\lambda/g, " lambda "],
  [/\\mu/g, " mu "],
  [/\\sigma/g, " sigma "],
  [/\\omega/g, " omega "],
  [/\\infty/g, " infinity "],
  [/\\partial/g, " partial "],
  [/\\nabla/g, " del "],
  [/\\to|\\rightarrow/g, " goes to "],
  [/\\Rightarrow|\\implies/g, " implies "],
  [/\\iff|\\Leftrightarrow/g, " if and only if "],
  [/\\in/g, " in "],
  [/\\notin/g, " not in "],
  [/\\subset/g, " subset of "],
  [/\\cup/g, " union "],
  [/\\cap/g, " intersection "],
  [/\\forall/g, " for all "],
  [/\\exists/g, " there exists "],
  [/\\quad|\\qquad/g, " "],
  [/\\[;,:!]/g, " "],
  [/\\ /g, " "],
  [/\\\\/g, ". "],
  [/[{}]/g, " "],
  [/&/g, " "],
];

function verbalizeMath(source) {
  let text = String(source ?? "").trim();
  if (!text) return "";
  // Repeatedly unwrap simple fractions/sqrt because the regexes are not recursive.
  for (let i = 0; i < 3; i += 1) {
    const before = text;
    for (const [pattern, replacement] of SYMBOLS) text = text.replace(pattern, replacement);
    if (text === before) break;
  }
  text = text.replace(/\^\{([^{}]+)\}/g, " to the power $1")
    .replace(/\^([0-9]+)/g, (_, n) => n === "2" ? " squared" : n === "3" ? " cubed" : ` to the power ${n}`)
    .replace(/\^([a-zA-Z])/g, " to the power $1")
    .replace(/_\{([^{}]+)\}/g, " sub $1")
    .replace(/_([a-zA-Z0-9])/g, " sub $1")
    .replace(/\\([a-zA-Z]+)/g, (_, name) => GREEK[name] ?? (/^(?:left|right|big|Big|bigg|Bigg)$/.test(name) ? " " : ` ${name} `))
    .replace(/\s+/g, " ")
    .trim();
  return text;
}

const UNICODE_MATH = [
  [/⟹|⇒/gu, " implies "],
  [/⟺|⇔|↔/gu, " if and only if "],
  [/⟶|→/gu, " goes to "],
  [/∀/gu, " for all "],
  [/∃/gu, " there exists "],
  [/¬/gu, " not "],
  [/∧/gu, " and "],
  [/∨/gu, " or "],
  [/∈/gu, " in "],
  [/∉/gu, " not in "],
  [/⊆/gu, " subset or equal to "],
  [/⊂/gu, " subset of "],
  [/∪/gu, " union "],
  [/∩/gu, " intersection "],
  [/ℝ/gu, " R "],
  [/ℕ/gu, " N "],
  [/ℤ/gu, " Z "],
  [/ℚ/gu, " Q "],
  [/ℂ/gu, " C "],
  [/≡/gu, " is equivalent to "],
  [/≤/gu, " less than or equal to "],
  [/≥/gu, " greater than or equal to "],
  [/≠/gu, " not equal to "],
  [/∞/gu, " infinity "],
  [/√/gu, " square root of "],
  [/∑/gu, " sum of "],
  [/∫/gu, " integral of "],
  [/π/gu, " pi "],
  [/θ/gu, " theta "],
  [/α/gu, " alpha "],
  [/β/gu, " beta "],
  [/γ/gu, " gamma "],
  [/δ/gu, " delta "],
  [/λ/gu, " lambda "],
  [/μ/gu, " mu "],
  [/σ/gu, " sigma "],
  [/ω/gu, " omega "],
];

function verbalizeUnicode(text) {
  let output = text;
  for (const [pattern, replacement] of UNICODE_MATH) output = output.replace(pattern, replacement);
  return output;
}

function replaceMath(text) {
  // Display math first, then inline. Keep unmatched dollar signs as words.
  let output = text.replace(/\$\$([\s\S]*?)\$\$/g, (_, formula) => ` ${verbalizeMath(formula)} `);
  output = output.replace(/(?<!\\)\$([^$\n]+?)\$/g, (_, formula) => ` ${verbalizeMath(formula)} `);
  return output;
}

/** Markdown that is good to read aloud, without code/tool noise. */
export function markdownToSpeech(markdown) {
  let text = String(markdown ?? "");
  if (!text.trim()) return "";

  text = text.replace(/```[\s\S]*?```/g, " Code block. ");
  text = text.replace(/~~~[\s\S]*?~~~/g, " Code block. ");
  text = verbalizeUnicode(text);
  text = replaceMath(text);
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/<((?:https?:\/\/|mailto:)[^>]+)>/g, "$1");
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(/^\s{0,3}#{1,6}\s*/gm, "");
  text = text.replace(/^\s{0,3}>\s?/gm, "");
  text = text.replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, "");
  text = text.replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, " ");
  text = text.replace(/\|/g, ", ");
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1");
  text = text.replace(/~~([^~]+)~~/g, "$1");
  text = text.replace(/&nbsp;|&#160;/g, " ");
  text = text.replace(/&amp;/g, "&");
  text = text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"');
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, " ");
  text = text.replace(/[ \t]+/g, " ");
  text = text.replace(/\n\s*\n+/g, "\n\n");
  return text.trim();
}

function splitLong(sentence, limit) {
  if (sentence.length <= limit) return [sentence];
  const pieces = [];
  let rest = sentence;
  while (rest.length > limit) {
    let cut = -1;
    for (const mark of ["; ", ": ", ", ", " "]) {
      const at = rest.lastIndexOf(mark, limit);
      if (at > limit * 0.45) { cut = at + mark.length; break; }
    }
    if (cut <= 0) cut = limit;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) pieces.push(rest);
  return pieces;
}

/** Sentence-ish chunks, each short enough for one TTS request. */
export function splitSentences(text, { maxLength = 260 } = {}) {
  const source = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!source) return [];
  let segments;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
    segments = [...segmenter.segment(source)].map((part) => part.segment);
  } else {
    segments = source.split(/(?<=[.!?])\s+/);
  }

  const merged = [];
  for (const raw of segments) {
    const sentence = raw.trim();
    if (!sentence) continue;
    const previous = merged[merged.length - 1];
    if (previous && (previous.length < 28 || sentence.length < 12) && previous.length + sentence.length < maxLength) {
      merged[merged.length - 1] = `${previous} ${sentence}`;
    } else {
      merged.push(sentence);
    }
  }
  return merged.flatMap((sentence) => splitLong(sentence, maxLength)).filter(Boolean);
}

/** Committed assistant prose from the host-projected transcript. */
export function extractMessages(view) {
  if (!view || !Array.isArray(view.transcript)) return [];
  const messages = [];
  for (const message of view.transcript) {
    if (!message || message.role !== "assistant" || !Array.isArray(message.parts)) continue;
    const pieces = [];
    for (const part of message.parts) {
      if (!part || part.type !== "text" || typeof part.text !== "string") continue;
      if (!part.text.trim()) continue;
      pieces.push(part.text);
    }
    if (!pieces.length) continue;
    const markdown = pieces.join("\n\n");
    const speech = markdownToSpeech(markdown);
    if (!speech) continue;
    messages.push({ id: message.id, role: message.role, markdown, speech });
  }
  return messages;
}

/**
 * Pick what to read.
 * - latest: the last substantive explanation
 * - all: every assistant passage this session
 */
export function selectPassages(view, mode = "latest") {
  const messages = extractMessages(view);
  if (!messages.length) return { title: "", messages: [], sentences: [] };
  const chosen = mode === "all"
    ? messages
    : [ [...messages].reverse().find((message) => message.speech.length >= 24) ?? messages[messages.length - 1] ];
  const text = chosen.map((message) => message.speech).join("\n\n");
  return {
    title: mode === "all" ? "Whole lesson" : "Latest explanation",
    messages: chosen,
    sentences: splitSentences(text),
  };
}

export const __test = { verbalizeMath, replaceMath, splitLong };
