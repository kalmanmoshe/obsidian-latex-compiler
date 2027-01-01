import { App, MarkdownView, TFile } from 'obsidian';
import { hashLatexContent } from '../cache/compilerCache';
import { codeBlockDelimiterRegex } from '../codeBlockTypes';
import { codeBlockToContent, extractCodeBlockLanguage } from './latexSourceFromFile';

const quoteMarker = /^ {0,3}>[ \t]?/;
export interface TaskSectionInformation {
	/**
	 * The line start of the source in the file. (zero-based index)
	 */
	lineStart: number;
	/**
	 * The line end of the source in the file. (zero-based index)
	 */
	lineEnd: number;
	/**
	 * the source code of the task (the code block) including the delimiters.
	 */
	codeBlock: string;

	language: string;
}

/**
 * extracts all latex code blocks from a file.
 * @param plugin
 * @param file
 * @returns
 */
export async function getLatexTaskSectionInfosFromFile(file: TFile, app: App) {
	for (const { view } of app.workspace.getLeavesOfType('markdown')) {
		if (view instanceof MarkdownView && view.file?.path === file.path) {
			return parseLatexSections(view.editor.getValue());
		}
	}
	return parseLatexSections(await app.vault.read(file));
}

export function parseLatexSections(
	text: string,
	start = 0,
	end?: number,
): TaskSectionInformation[] {
	const lines = text.split(/\r\n|\n|\r/);
	if (lines.at(-1) === '') lines.pop();
	const sections: TaskSectionInformation[] = [];
	collectLatexSections(lines, start, Math.min(end ?? lines.length, lines.length), sections);
	return sections;
}

function collectLatexSections(
	lines: string[],
	start: number,
	end: number,
	sections: TaskSectionInformation[],
) {
	for (let index = start; index < end;) {
		let opening = lines[index];
		let quoteDepth = 0;
		let marker: RegExpMatchArray | null;
		while ((marker = opening.match(quoteMarker))) {
			opening = opening.slice(marker[0].length);
			quoteDepth++;
		}
		const fence = opening.match(codeBlockDelimiterRegex)?.[0].trimStart();
		if (!fence) {
			index++;
			continue;
		}

		const indent = opening.length - opening.trimStart().length;
		const closingFence = new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`);
		const body = [opening];
		let next = index + 1;
		for (; next < end; next++) {
			const line = stripQuoteMarkers(lines[next], quoteDepth);
			if (line === undefined || closingFence.test(line)) break;
			const leadingSpaces = line.length - line.replace(/^ +/, '').length;
			body.push(line.slice(Math.min(indent, leadingSpaces)));
		}
		const closing = next < end ? stripQuoteMarkers(lines[next], quoteDepth) : undefined;
		const hasClosingFence = closing !== undefined && closingFence.test(closing);
		const language = extractCodeBlockLanguage(opening);
		if (language) {
			body.push(hasClosingFence ? closing : fence);
			sections.push({
				lineStart: index,
				lineEnd: hasClosingFence ? next : next - 1,
				codeBlock: body.join('\n'),
				language,
			});
		}
		// Longer Markdown fences can contain LaTeX blocks used by embeds.
		collectLatexSections(lines, index + 1, next, sections);
		index = hasClosingFence ? next + 1 : next;
	}
}

function stripQuoteMarkers(line: string, depth: number): string | undefined {
	for (let index = 0; index < depth; index++) {
		const marker = line.match(quoteMarker);
		if (!marker) return undefined;
		line = line.slice(marker[0].length);
	}
	return line;
}

export async function findTaskSectionsByContent(
	path: string,
	content: string,
	language: string,
	app: App,
): Promise<TaskSectionInformation[]> {
	const file = app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) return [];
	const sections = await getLatexTaskSectionInfosFromFile(file, app);
	return sections.filter((section) => matchesTaskSection(section, content, language));
}

export function matchesTaskSection(section: TaskSectionInformation, content: string, language: string) {
	return section.language.toLowerCase() === language.toLowerCase()
		&& codeBlockToContent(section.codeBlock) === content;
}

export async function findTaskSectionInfoFromHashInFile(
	file: TFile, 
	hash: string, 
	language: string, 
	app: App
) {
	const blockSections = await getLatexTaskSectionInfosFromFile(file, app);
	const matchedSections = blockSections.filter(
		(section) => hashLatexContent(codeBlockToContent(section.codeBlock)) === hash 
		&& section.language.toLowerCase() === language.toLowerCase(),
	);
	if (matchedSections.length === 0) {
		return undefined;
	}
	return matchedSections;
}
