import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadModule } from '../support/load-module.mjs';
import { createVault } from '../support/vault.mjs';

const { findTaskSectionInfoFromHashInFile, getLatexTaskSectionInfosFromFile } = await loadModule(
	'src/latexRender/resolvers/taskSectionInformation.ts',
);
const { extractCodeBlockMetadata, codeBlockToContent } = await loadModule(
	'src/latexRender/resolvers/latexSourceFromFile.ts',
);
const { getLatexCodeBlockDefinition } = await loadModule('src/latexRender/codeBlockTypes.ts');
const { LatexTask } = await loadModule('src/latexRender/task/latexTask.ts');

test('recognizes all supported block types without accepting language prefixes', async () => {
	const source = [
		'```latex-file name: macros\nMacros\n```',
		'```latexsvg\nVector\n```',
		'```LaTeX\nDocument\n```',
		'~~~tikz\nPicture\n~~~',
		'```latex-other\nIgnored\n```',
	].join('\n\n');
	const { app } = createVault({ 'note.md': source });
	const sections = await getLatexTaskSectionInfosFromFile(
		app.vault.getAbstractFileByPath('note.md'),
		app,
	);
	assert.deepEqual(
		sections.map((section) => section.language),
		['latex-file', 'latexsvg', 'LaTeX', 'tikz'],
	);
	assert.deepEqual(
		sections.map((section) => codeBlockToContent(section.codeBlock)),
		['Macros', 'Vector', 'Document', 'Picture'],
	);
	assert.equal(sections[0].lineStart, 0);
	assert.equal(sections[0].lineEnd, 2);
});

test('extracts names and content from code blocks inside a longer Markdown fence', async () => {
	const source =
		'````markdown\n```latex-file name: shared_macros\n\\newcommand{\\answer}{42}\n```\n````';
	const { app } = createVault({ 'note.md': source });
	const sections = await getLatexTaskSectionInfosFromFile(
		app.vault.getAbstractFileByPath('note.md'),
		app,
	);
	assert.equal(sections.length, 1);
	assert.deepEqual(extractCodeBlockMetadata(sections[0].codeBlock), {
		language: 'latex-file',
		name: 'shared_macros',
	});
	assert.equal(codeBlockToContent(sections[0].codeBlock), '\\newcommand{\\answer}{42}');
});

test('resolves and re-verifies TikZ callouts using the rendered source and original line numbers', async () => {
	const content = ['\\begin{tikzpicture}', '', '  \\draw (0,0) -- (1,1);', '> literal', '\\end{tikzpicture}'].join('\n');
	const path = 'note.md';
	const lines = [
		'> [!example]',
		'> ```tikz name: mapping',
		...content.split('\n').map((line) => line ? `> ${line}` : '>'),
		'> ```',
		'',
		'```latex',
		content,
		'```',
	];
	const source = lines.join('\r\n');
	const { app, write } = createVault({ [path]: source });
	const file = app.vault.getAbstractFileByPath(path);
	const definition = getLatexCodeBlockDefinition('tikz');
	const ctx = { sourcePath: path, addChild() {}, getSectionInfo: () => null };
	const { isError, result: task } = await LatexTask.createAsync({ app }, 'tikz', definition, content, {}, ctx);
	assert.equal(isError, false);
	assert.deepEqual(task.getPossibleNames(), ['mapping']);
	assert.equal(task.getBlockId(), 'note.md||1');
	assert.equal(await task.verifySource(), true);
	assert.equal(await task.verifySource(), true);
	assert.equal(task.getBlockId(), 'note.md||1');

	const [match] = await findTaskSectionInfoFromHashInFile(file, task.rawHash, 'tikz', app);
	assert.equal(match.lineStart, 1);
	assert.equal(match.lineEnd, 7);
	assert.equal(codeBlockToContent(match.codeBlock), content);

	ctx.getSectionInfo = () => ({ text: source, lineStart: 0, lineEnd: 7 });
	const fromContext = await LatexTask.createAsync({ app }, 'tikz', definition, content, {}, ctx);
	assert.equal(fromContext.isError, false);
	assert.equal(fromContext.result.getBlockId(), 'note.md||1');

	write(path, `Heading\n\n${source}`);
	assert.equal(await task.verifySource(), true);
	assert.equal(task.getBlockId(), 'note.md||3');
	write(path, source.replace('> > literal', '> > edited'));
	assert.equal(await task.verifySource(), false);
});

test('removes only the enclosing quote markers and fence indentation in nested callouts', async () => {
	const source = [
		'> [!note]',
		'> > [!example]',
		'>>  ~~~tikz',
		'> >   \\draw (0,0);',
		'>>',
		'>>  > literal',
		'>> ~~~',
		'```tikz',
		'> unquoted source',
		'```',
	].join('\n');
	const { app } = createVault({ 'note.md': source });
	const sections = await getLatexTaskSectionInfosFromFile(app.vault.getAbstractFileByPath('note.md'), app);
	assert.deepEqual(sections.map(({ lineStart, lineEnd, codeBlock }) => [lineStart, lineEnd, codeBlockToContent(codeBlock)]), [
		[2, 6, ' \\draw (0,0);\n\n> literal'],
		[7, 9, '> unquoted source'],
	]);
});

test('selects the output format and preprocessing pipeline for each block type', () => {
	assert.deepEqual(getLatexCodeBlockDefinition('latex'), {
		compilePipeline: 'plain',
		resultFormat: 'pdf',
		render: true,
	});
	assert.deepEqual(getLatexCodeBlockDefinition('latexsvg'), {
		compilePipeline: 'plain',
		resultFormat: 'svg',
		render: true,
	});
	assert.deepEqual(getLatexCodeBlockDefinition('TIKZ'), {
		compilePipeline: 'process',
		resultFormat: 'svg',
		render: true,
	});
	assert.deepEqual(getLatexCodeBlockDefinition('latex-file'), {
		compilePipeline: 'plain',
		render: false,
	});
	assert.throws(
		() => getLatexCodeBlockDefinition('unsupported'),
		/Unsupported LaTeX code block language/,
	);
});
