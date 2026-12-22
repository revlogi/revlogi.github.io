import katex from "katex";
import MarkdownIt from "markdown-it";
import anchor from "markdown-it-anchor";
import footnote from "markdown-it-footnote";
import texmath from "markdown-it-texmath";
import { bundledThemes, createHighlighter } from "shiki";

async function commentItalicsOnly(name) {
	const theme = structuredClone((await bundledThemes[name]()).default);
	for (const { scope, settings } of theme.tokenColors) {
		if (settings.fontStyle !== "italic") continue;
		const scopes = Array.isArray(scope) ? scope : [scope];
		if (!scopes.some((s) => s.includes("comment"))) settings.fontStyle = "";
	}
	return theme;
}

// Async library initialization finishes before Gleam's synchronous main runs.
const themes = { light: "catppuccin-latte", dark: "catppuccin-macchiato" };
const highlighter = await createHighlighter({
	themes: await Promise.all(Object.values(themes).map(commentItalicsOnly)),
	langs: [
		"bash",
		"js",
		"ts",
		"python",
		"haskell",
		"rust",
		"c",
		"cpp",
		"css",
		"html",
		"json",
		"diff",
		"verilog",
		"scala",
		"swift",
	],
});
const md = new MarkdownIt({
	html: true,
	linkify: true,
	typographer: true,
	highlight(source, lang) {
		const code = source.replace(/\n$/, "");
		if (lang) {
			try {
				return highlighter.codeToHtml(code, { lang, themes });
			} catch {
				// Unsupported languages retain escaped, line-wrapped code.
			}
		}
		const lines = md.utils
			.escapeHtml(code)
			.split("\n")
			.map((line) => line || " ");
		return `<pre><code>${lines.map((line) => `<span class="line">${line}</span>`).join("\n")}</code></pre>`;
	},
});
md.use(footnote);
md.use(anchor, {
	level: [1, 2, 3, 4],
	slugify: (text) =>
		text
			.toLowerCase()
			.replace(/[^\w\s-]/g, "")
			.replace(/\s+/g, "-"),
});
md.use(texmath, { engine: katex, delimiters: "dollars" });

export function render(source) {
	return md.render(source);
}
