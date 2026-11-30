import { Macro, Environment, Argument, Node, DependencyMacro, Whitespace } from './typs/astNodes';
import { LatexAbstractSyntaxTree } from './latexAbstractSyntaxTree';
import { findMatchingBracket } from './latexParser';

//TODO: make this usable
/**
 *
 * @param ast
 * @returns undefined if no changes were made, otherwise the new content array with the document environment wrap.
 */
export function verifyEnvironmentWrap(ast: LatexAbstractSyntaxTree): Node[] | undefined {
	const content = ast.getClonedContent();
	const envs = getEnvironments(content);
	if (envs.some((env) => env.env === 'document')) return content;

	const firstBodyIndex = content.findIndex((node) => {
		if (node.isWhitespaceLike()) return false;

		if (node instanceof Macro) {
			if (node.content === 'documentclass') {
				return false;
			}
			if (node instanceof DependencyMacro) {
				if (node.autoUse) return false;
			}
		}

		return true; // first real content
	});

	if (firstBodyIndex === -1) return undefined; // No content to wrap

	return createDocEnvironment(content, envs, firstBodyIndex);
}

function getEnvironments(nodes: Node[]): Environment[] {
	const envs: Environment[] = [];
	for (const node of nodes) {
		if (node instanceof Environment) {
			envs.push(node);
		} else if (node.hasChildren()) {
			envs.push(...getEnvironments(node.getNodeChildren()));
		}
	}
	return envs;
}

function createDocEnvironment(
	content: Node[],
	envNodes: Environment[],
	firstBodyIndex: number,
): Node[] {
	const preamble = content.slice(0, firstBodyIndex);
	const envContent = content.slice(firstBodyIndex);
	const sortedEnvs = getEnvironmentStructure(envNodes).filter((env) => !env.inAst);
	const root = new Environment('environment', 'dummy', []);
	let current = root;
	for (const env of sortedEnvs) {
		const options = env.value === 'tikzpicture' ? findEnvironmentArgs(envContent) : undefined;
		const arg: [Argument] | undefined = options ? [options] : undefined;
		const newEnv = new Environment('environment', env.value, [], arg);
		current.content.push(newEnv);
		current = newEnv;
	}
	current.content.push(...envContent);
	return [...preamble, ...root.content];
}

function findEnvironmentArgs(body: Node[]): Argument | undefined {
	const first = body[0];
	if (!first?.isString() || first.content !== '[') return undefined;

	const closeIndex = findMatchingBracket(body, 0);
	if (closeIndex === -1) return undefined;

	const options = new Argument('[', ']', body.slice(1, closeIndex));
	// The generated environment already inserts a line break after its options.
	const bodyStart = body[closeIndex + 1] instanceof Whitespace ? closeIndex + 2 : closeIndex + 1;
	body.splice(0, bodyStart);
	return options;
}

function getEnvironmentStructure(envNodes: Environment[]) {
	const envs = envNodes.map((env) => env.env);
	const sortedEnvs: {
		parent: string | null;
		value: string;
		inAst: boolean;
	}[] = [];
	for (const env of envs) {
		let parent = envDepthStructure[env];
		if (parent === undefined) {
			console.warn(`Environment ${env} not found in envDepthStructure, assuming root level`);
		}
		parent = !parent && env != 'document' ? 'document' : parent || null;

		sortedEnvs.push({ parent, value: env, inAst: true });
	}
	if (sortedEnvs.length === 0) {
		sortedEnvs.push({
			parent: 'document',
			value: 'tikzpicture',
			inAst: false,
		}); // Default environment if none found
	}
	let unknownEnv: string | null = null;
	do {
		unknownEnv =
			sortedEnvs.find(
				(env) => env.parent !== null && !sortedEnvs.some((e) => e.value === env.parent),
			)?.parent || null;
		if (unknownEnv) {
			const parentEnv = envDepthStructure[unknownEnv] || null;
			if (parentEnv === undefined) {
				console.warn(
					`Environment ${unknownEnv} not found in envDepthStructure, assuming root level`,
				);
			}
			sortedEnvs.push({
				parent: parentEnv,
				value: unknownEnv,
				inAst: false,
			});
		}
	} while (unknownEnv !== null);
	sortedEnvs.sort((a, b) => {
		if (a.parent === null && b.parent !== null) return -1;
		if (a.parent !== null && b.parent === null) return 1;
		if (a.parent === b.parent) return 0;
		return a.value.localeCompare(b.value);
	});
	return sortedEnvs;
}

/**
 * Maps LaTeX environment names to their required parent environments.
 * Null if root level.
 */
const envDepthStructure: Record<string, null | string> = {
	document: null,
	tikzpicture: 'document',
	axis: 'tikzpicture',
	scope: 'tikzpicture',
};
