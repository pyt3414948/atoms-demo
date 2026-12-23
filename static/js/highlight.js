/* Small dependency-free syntax highlighter for previewing generated files. */

function escapeCode(code) {
  return String(code == null ? "" : code)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function highlightMarkup(code) {
  return code.replace(
    /(&lt;!--[\s\S]*?--&gt;)|(&lt;!DOCTYPE[^&]*?&gt;)|(&lt;\/?)([A-Za-z][\w:-]*)((?:[^&]|&(?!gt;))*?)(\/?&gt;)/gi,
    (match, comment, doctype, open, tag, attrs, close) => {
      if (comment) return `<span class="tok-comment">${comment}</span>`;
      if (doctype) return `<span class="tok-meta">${doctype}</span>`;
      const attrHtml = attrs.replace(
        /([\w:@.\-]+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s"'>]+)|([\w:@.\-]+)/g,
        (whole, name, eq, value, boolName) => {
          if (boolName) return `<span class="tok-attr">${boolName}</span>`;
          return `<span class="tok-attr">${name}</span>${eq}<span class="tok-string">${value}</span>`;
        }
      );
      return `${open}<span class="tok-tag">${tag}</span>${attrHtml}${close}`;
    }
  );
}

function highlightJs(code) {
  const re = /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`)|\b(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|super|this|typeof|instanceof|in|of|try|catch|finally|throw|async|await|yield|import|export|from|default|delete|void|null|undefined|true|false|NaN|Infinity)\b|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_$][\w$]*)(?=\s*\()/g;
  return code.replace(re, (match, comment, string, keyword, number, fn) => {
    if (comment) return `<span class="tok-comment">${comment}</span>`;
    if (string) return `<span class="tok-string">${string}</span>`;
    if (keyword) return `<span class="tok-keyword">${keyword}</span>`;
    if (number) return `<span class="tok-number">${number}</span>`;
    if (fn) return `<span class="tok-fn">${fn}</span>`;
    return match;
  });
}

function highlightCss(code) {
  const re = /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(@[\w-]+)|((?:^|[;{])\s*--?[a-zA-Z-]+|[a-zA-Z-]+)(?=[ \t]*:)|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|dvh|svh|s|ms|deg|fr|ch|ex)?\b)/gm;
  return code.replace(re, (match, comment, string, atRule, propFull, number) => {
    if (comment) return `<span class="tok-comment">${comment}</span>`;
    if (string) return `<span class="tok-string">${string}</span>`;
    if (atRule) return `<span class="tok-at">${atRule}</span>`;
    if (propFull) {
      const parts = propFull.match(/^([;{]?\s*)(.*)$/) || ["", "", propFull];
      return `${parts[1]}<span class="tok-property">${parts[2]}</span>`;
    }
    if (number) return `<span class="tok-number">${number}</span>`;
    return match;
  });
}

function highlightJson(code) {
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  return code.replace(re, (match, string, colon, keyword, number) => {
    if (string) {
      if (colon) return `<span class="tok-key">${string}</span>${colon}`;
      return `<span class="tok-string">${string}</span>`;
    }
    if (keyword) return `<span class="tok-keyword">${keyword}</span>`;
    if (number) return `<span class="tok-number">${number}</span>`;
    return match;
  });
}

function inlineMarkdown(escaped) {
  return escaped
    .replace(/`([^`\n]+)`/g, '<span class="tok-string">`$1`</span>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<span class="tok-keyword">**$1**</span>')
    .replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, '<span class="tok-link">[$1]($2)</span>');
}

function highlightMarkdown(code) {
  return code
    .split("\n")
    .map((line) => {
      if (/^#{1,6} /.test(line)) return `<span class="tok-heading">${line}</span>`;
      if (/^```/.test(line)) return `<span class="tok-meta">${line}</span>`;
      const bullet = line.match(/^(\s*)([-*+]|\d+\.)\s(.*)$/);
      if (bullet) {
        return `${bullet[1]}<span class="tok-bullet">${bullet[2]}</span> ${inlineMarkdown(bullet[3])}`;
      }
      if (/^---+$/.test(line.trim())) return `<span class="tok-comment">${line}</span>`;
      return inlineMarkdown(line);
    })
    .join("\n");
}

export function highlightCode(code, language = "text") {
  const escaped = escapeCode(code);
  switch (language) {
    case "html":
    case "xml":
    case "svg":
      return highlightMarkup(escaped);
    case "javascript":
      return highlightJs(escaped);
    case "css":
      return highlightCss(escaped);
    case "json":
      return highlightJson(escaped);
    case "markdown":
      return highlightMarkdown(escaped);
    default:
      return escaped;
  }
}

export function languageLabel(language) {
  return (
    {
      html: "HTML",
      xml: "XML",
      svg: "SVG",
      css: "CSS",
      javascript: "JavaScript",
      json: "JSON",
      markdown: "Markdown",
      text: "Text"
    }[language] || "Text"
  );
}

export function lineCount(code) {
  if (!code) return 1;
  return String(code).split("\n").length;
}
