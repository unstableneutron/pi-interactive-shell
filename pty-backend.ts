import * as nodePty from "node-pty";
import { hasNative as zigHasNative, spawn as spawnZigPty } from "zigpty";
import { ensureSpawnHelperExec } from "./spawn-helper.js";

export type PtyProvider = "auto" | "zigpty" | "node-pty";

export interface PtyProcess {
	pid: number;
	onData(cb: (data: string) => void): { dispose(): void };
	onExit(cb: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
	write(data: string): void;
	resize(cols: number, rows: number): void;
	kill(signal?: string): void;
}

export interface CreatePtyProcessOptions {
	provider: PtyProvider;
	file: string;
	args: string[];
	cols: number;
	rows: number;
	cwd: string;
	env: Record<string, string | undefined>;
	name?: string;
}

export function createPtyProcess(options: CreatePtyProcessOptions): PtyProcess {
	if (shouldUseZigpty(options.provider)) {
		return createZigptyProcess(options);
	}
	return createNodePtyProcess(options);
}

function shouldUseZigpty(provider: PtyProvider): boolean {
	if (provider === "zigpty") {
		if (!zigHasNative) {
			throw new Error("zigpty native PTY is unavailable; refusing pipe fallback");
		}
		return true;
	}

	return provider === "auto" && zigHasNative;
}

function createZigptyProcess(options: CreatePtyProcessOptions): PtyProcess {
	const env = filterDefinedEnv(options.env);
	return spawnZigPty(options.file, options.args, {
		name: options.name,
		cols: options.cols,
		rows: options.rows,
		cwd: options.cwd,
		env,
		encoding: "utf8",
	});
}

function createNodePtyProcess(options: CreatePtyProcessOptions): PtyProcess {
	ensureSpawnHelperExec();
	return nodePty.spawn(options.file, options.args, {
		name: options.name,
		cols: options.cols,
		rows: options.rows,
		cwd: options.cwd,
		env: options.env,
	});
}

function filterDefinedEnv(env: Record<string, string | undefined>): Record<string, string> {
	const filtered: Record<string, string> = {};

	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined) {
			filtered[key] = value;
		}
	}

	return filtered;
}
