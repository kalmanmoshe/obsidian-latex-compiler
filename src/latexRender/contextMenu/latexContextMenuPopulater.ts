import { Menu, Notice, TFile, Platform } from 'obsidian';
import { shell } from 'electron';
import LatexCompilerPlugin from 'src/main';
import { LogDisplayModal } from '../logs/logDisplayModal';
import { LatexTask, LatexTaskPriority } from '../task/latexTask';
import {
	findTaskSectionInfoFromHashInFile,
	TaskSectionInformation,
} from '../resolvers/taskSectionInformation';
import ResultFileCache, { splitCacheId } from '../cache/resultFileCache';
import { LATEX_RENDER_ID_KEY } from '../pdfConversion/pdfToSVG';
import { ResultFileFormat, CompilePipeline } from 'src/settings/settings';
import { LatexRenderChild } from '../task/latexRenderChild';
import { getLatexCodeBlockDefinition, LatexCodeBlockLanguage } from '../codeBlockTypes';
import { codeBlockToContent } from '../resolvers/latexSourceFromFile';

interface NodeRequire {
    (moduleName: string): unknown;
}

interface ChildProcessModule {
    execFile(
        this: void,
        file: string,
        args: string[],
        callback?: (error: Error | null) => void,
    ): void;
}

function revealFileWithFocus(path: string): void {
    if (!Platform.isDesktopApp) {
        new Notice('Reveal in file explorer is only available on desktop.');
        return;
    }

    if (Platform.isWin || Platform.isMacOS) {
        const win = window as Window & {
            require?: NodeRequire;
        };

        if (typeof win.require !== 'function') {
            new Notice('Node.js is unavailable.');
            return;
        }

        const { execFile } = win.require('child_process') as ChildProcessModule;

        if (Platform.isWin) {
            execFile('explorer.exe', [`/select,${path}`]);
        } else {
            execFile('open', ['-R', path], (error) => {
                if (!error) {
                    execFile('osascript', [
                        '-e',
                        'tell application "Finder" to activate',
                    ]);
                }
            });
        }
    } else {
        shell.showItemInFolder(path);
    }
}

type RenderOutput =
	| {
		type: 'svg';
		element: SVGElement;
	}
	| {
		type: 'pdf';
		element: HTMLElement;
	}
	| {
		type: 'error';
		element: HTMLElement;
	};

/**add:
 * - show logs (soch as \print{} \message{"hello world"} and more)
 * - properties (such as size, dependencies, hash, date created, )
 */
export class LatexContextMenuPopulater {

	private readonly plugin: LatexCompilerPlugin;
	private readonly menu: Menu;
	private readonly sourcePath: string;
	private readonly resultFileCache: ResultFileCache;

	/**
	 * The parent el of the code block
	 */
	private readonly blockEl: HTMLElement;
	private readonly renderChild: LatexRenderChild;
	private readonly codeBlockLanguage: LatexCodeBlockLanguage;
	private readonly output: RenderOutput;
	private readonly compilePipeline: CompilePipeline;

	private sourceAssignmentPromise: Promise<boolean> | null = null;

	private content!: string;
	private stem!: string;
	private rawHash!: string;

	constructor(
		plugin: LatexCompilerPlugin,
		menu: Menu,
		renderChild: LatexRenderChild,
		sourcePath: string,
		codeBlockLanguage: LatexCodeBlockLanguage,
	) {
		this.plugin = plugin;
		this.menu = menu;
		this.sourcePath = sourcePath;
		this.renderChild = renderChild;
		this.codeBlockLanguage = codeBlockLanguage;
		this.compilePipeline = getLatexCodeBlockDefinition(this.codeBlockLanguage).compilePipeline;

		this.resultFileCache = this.plugin.latexRenderer.cache.resultFileCache;

		this.blockEl = findLatexContainer(this.renderChild.containerEl);
		// A loader has no context-menu items.
		if (this.checkIsLoader()) {
			return;
		}

		this.output = this.findOutput();
		this.assignStem();

		this.addCommonItems();
		this.addFormatSpecificItems();
		if (!__PRODUCTION__) {
			this.addDebugDisplayItems();
		}
	}

	private findOutput(): RenderOutput {
		//Important: the order of these checks matters. PDF must be checked before SVG, because the PDF is rendered with a container that contains an SVG.
		const pdfWrapper = this.blockEl.querySelector<HTMLElement>(
			'.latex-pdf-wrapper',
		);

		if (
			pdfWrapper && pdfWrapper.querySelector(
				'object.latex-pdf-object, .latex-pdf-js-viewer',
			)
		) {
			return {
				type: 'pdf',
				element: pdfWrapper,
			};
		}

		const svg = this.blockEl.querySelector<SVGElement>('svg');

		if (svg) {
			return {
				type: 'svg',
				element: svg,
			};
		}

		const error = this.blockEl.querySelector<HTMLElement>(
			`.latex-compiler-error-container`,
		);

		if (error) {
			return {
				type: 'error',
				element: error,
			};
		}

		throw new Error('No LaTeX output element found');
	}


	private checkIsLoader(): boolean {
		return findChildEl(this.blockEl, isLoader) !== undefined
	}

	private assignStem(): void {
		const stem = this.output.element.getAttribute(LATEX_RENDER_ID_KEY);

		if (!stem) {
			console.error(
				'No stem found for rendered LaTeX output',
				this.output,
			);

			throw new Error('No stem found for rendered LaTeX output');
		}

		this.stem = stem;
		this.rawHash = splitCacheId(this.stem).rawHash;
	}

	private addCommonItems(): void {
		this.addItem('remove & re-render', 'trash', async () => await this.removeAndReRender(), {
			requiresCompiler: true,
		});

		this.addItem(
			'Show logs',
			'info',
			async () => {
				void this.showLogs();
			},
			{ requiresCompiler: true },
		);

		this.addItem(
			'Save render as attachment',
			'file-plus',
			async () => {
				await this.saveRenderAsAttachment();
			},
			{ hiddenOnError: true },
		);

		this.addItem(
			'Reveal in file explorer',
			'folder',
			async () => {
				this.revealFileInExplorer();
			},
			{ hiddenOnError: true, hiddenOnMobile: true },
		);
	}

	private addFormatSpecificItems(): void {
		switch (this.output.type) {
			case 'svg':
				this.addSvgItems(this.output.element);
				break;

			case 'pdf':
				//placeholder for future pdf context menu items
				//this.addPdfItems(this.output.element);
				break;

			case 'error':
				break;
		}
	}

	private addSvgItems(svg: SVGElement): void {
		this.addItem(
			'Copy SVG',
			'copy',
			async () => {
				if (svg) {
					const svgString = new XMLSerializer().serializeToString(svg);
					await navigator.clipboard.writeText(svgString);
				}
			},
			{ hiddenOnError: true },
		);
	}

	// place holder for when i get around to adding pdf context menu items
	// private addPdfItems(pdfObject: HTMLObjectElement): void {}

	private addDebugDisplayItems() {
		this.addItem('Copy parsed source', 'copy', async () => {
			const source = (await this.getProcessedTask())?.getProcessedContent();
			if (!source) return;
			await navigator.clipboard.writeText(source);
		});
	}

	private addItem(
		title: string,
		icon: string,
		onClick: () => void | Promise<void>,
		options?: {
			hiddenOnError?: boolean;
			hiddenOnMobile?: boolean;
			requiresCompiler?: boolean
		},
	) {
		if (options?.hiddenOnError && this.isError) return;
		if (options?.hiddenOnMobile && Platform.isMobile) return;
		if (options?.requiresCompiler && !this.plugin.latexRenderer.isCompilerEnabled()) return;

		this.menu.addItem((item) => {
			item.setTitle(title);
			item.setIcon(icon);
			item.onClick(onClick);
		});
	}

	private async saveRenderAsAttachment() {
		if (this.isError) return;

		const format: ResultFileFormat =
			this.output.type === 'svg' ? 'svg' : 'pdf';

		const resultFile = await this.resultFileCache.getResultFile(
			this.rawHash,
			this.sourcePath,
			this.compilePipeline,
			format
		);

		if (resultFile === undefined) {
			new Notice('Rendered file is no longer available.');
			return;
		}

		const fileName = `latex-render.${format}`;

		const attachmentPath =
			await this.plugin.app.fileManager.getAvailablePathForAttachment(
				fileName,
				this.sourcePath,
			);

		if (typeof resultFile.data === 'string') {
			await this.plugin.app.vault.create(
				attachmentPath,
				resultFile.data,
			);
		} else {
			await this.plugin.app.vault.createBinary(
				attachmentPath,
				resultFile.data.buffer.slice(
					resultFile.data.byteOffset,
					resultFile.data.byteOffset + resultFile.data.byteLength,
				) as ArrayBuffer,
			);
		}
		const embed = `![[${attachmentPath}]]`;
		await navigator.clipboard.writeText(embed);

		new Notice(`Saved render to ${attachmentPath} and copied embed to clipboard.`);
	}

	private revealFileInExplorer() {
		if (this.isError) {
			throw new Error("Can't reveal file in explorer, this is an error display. no file to reveal.");
		}
		try {
			if (!this.resultFileCache.isPhysicalCache()) {
				new Notice("Result file cache is not physical, can't open file in explorer.");
				return;
			}
			if (!this.resultFileCache.hasRawHash(this.rawHash)) {
				new Notice("File not found in cache, can't open file in explorer.");
				return;
			}
			let format: ResultFileFormat = this.output.type === 'svg' ? 'svg' : 'pdf';
			const filePath = this.resultFileCache.getAbsolutePathFromStem(this.stem, format);
			void revealFileWithFocus(filePath);
		} catch (err) {
			new Notice('Failed to open file in explorer. See console for details.');
			console.error('Failed to open file in explorer:', err);
		}
	}

	private async showLogs() {
		try {
			let logInfo = this.plugin.latexRenderer.cache.getLog(this.stem);
			if (!logInfo) {
				await this.assignLatexContent();
				logInfo = await this.plugin.latexRenderer.cache.forceGetLog(this.stem, {
					source: this.content,
					sourcePath: this.sourcePath,
					language: this.codeBlockLanguage,
				});
			}
			const modal = new LogDisplayModal(logInfo, this.plugin.app);
			modal.open();
		} catch (err) {
			new Notice('Failed to open compilation logs. See console for details.');
			console.error('Failed to open compilation logs:', err);
		}
	}

	assignLatexContent(): Promise<boolean> {
		if (this.content !== undefined) return Promise.resolve(true);
		if (!this.sourceAssignmentPromise) {
			this.sourceAssignmentPromise = (async () => {
				const info = (await this.getSectionInfos())[0];
				this.content = codeBlockToContent(info.codeBlock);
				return true;
			})();
		}
		return this.sourceAssignmentPromise;
	}

	private async getFile() {
		const file = this.plugin.app.vault.getAbstractFileByPath(this.sourcePath);
		if (!file) throw new Error('File not found');
		if (!(file instanceof TFile)) throw new Error('File is not a TFile');
		return file;
	}

	async getTask(): Promise<LatexTask> {
		await this.assignLatexContent();
		const sectionInfos = await this.getSectionInfos();
		const task = LatexTask.fromSectionInfos(
			this.plugin,
			this.sourcePath,
			sectionInfos,
			this.renderChild,
		);
		return task;
	}

	private async getSectionInfos(): Promise<TaskSectionInformation[]> {
		const file = await this.getFile();
		const sectionInfos = await findTaskSectionInfoFromHashInFile(
			file, 
			this.rawHash, 
			this.codeBlockLanguage, 
			this.plugin.app
		);
		if (!sectionInfos)
			throw new Error(
				`No section info found for hash: ${this.rawHash} and language: ${this.codeBlockLanguage} in file: ${file.path}`,
			);
		return sectionInfos;
	}

	/**
	 * Cleans the block element by removing all its children.
	 */
	private cleanBlockEl() {
		while (this.blockEl.firstChild) {
			this.blockEl.removeChild(this.blockEl.firstChild);
		}
	}
	/**
	 * Can't be saved as contains dynamic content.
	 */
	private async removeAndReRender() {
		if (!this.isError) {
			const success = await this.resultFileCache.removeResultFileFromCache(
				this.rawHash,
				this.sourcePath,
				this.compilePipeline,
				this.output.type as ResultFileFormat
			);
			if (!success) {
				console.error('Failed to remove result file from cache:', this.stem);
			}
		}
		
		try {
			const task = await this.getTask();
			this.cleanBlockEl();
			void this.plugin.latexRenderer.queue!.push(task, LatexTaskPriority.Regular);
			new Notice('Result file removed from cache. Re-rendering...');
		} catch(e) {
			new Notice("Failed to re-render")
			console.error("Failed to re-render", e)
		}
		
	}

	private async getProcessedTask(): Promise<LatexTask | undefined> {
		const task = await this.getTask();
		try {
			await task.process();
		} catch (err) {
			new Notice('Failed to process task');
			console.error('Failed to process task:', err);
			return undefined;
		}
		return task;
	}

	private get isError(): boolean {
		return this.output.type === 'error';
	}
}

function findLatexContainer(el: HTMLElement): HTMLElement {
	const container = climbToEl(el, isRenderContainer) ?? findChildEl(el, isRenderContainer);

	if (!container) {
		throw new Error('No SVG container found');
	}

	return container;
}

function climbToEl(el: HTMLElement, predicate: (el: HTMLElement) => boolean): HTMLElement | undefined {
	let current: HTMLElement | null = el;

	while (current) {
		if (predicate(current)) {
			return current;
		}

		const childContainer = findChildEl(current, isRenderContainer);
		if (childContainer) {
			return childContainer;
		}

		current = current.parentElement;
	}

	return undefined;
}

function findChildEl(el: HTMLElement, predicate: (el: HTMLElement) => boolean): HTMLElement | undefined {
	return Array.from(el.children).find(
		(child): child is HTMLElement => child.instanceOf(HTMLElement) && predicate(child),
	);
}

function isRenderContainer(el: HTMLElement) {
	return el.classList.contains('latex-compiler-render');
}

function isLoader(el: HTMLElement) {
	return el.classList.contains('latex-compiler-loader-parent-container');
}
