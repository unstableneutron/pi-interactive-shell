import { createServer, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { InteractiveShellConfig } from "./config.js";
import type { DisplayProvider, ReattachDisplaySession } from "./display-provider.js";
import { InteractiveShellOverlay } from "./overlay-component.js";
import type {
	DisplayControlState,
	DisplayVisibilityState,
	InteractiveShellOptions,
	InteractiveShellResult,
} from "./types.js";

const HELPER_SCRIPT_PATH = fileURLToPath(new URL("./scripts/zellij-surface.cjs", import.meta.url));
const RENDER_DEBOUNCE_MS = 16;
const READY_TIMEOUT_MS = 5000;

type HeadlessTheme = {
	fg: (_color: string, text: string) => string;
	bg: (_color: string, text: string) => string;
	bold: (text: string) => string;
};

type ControllerDisplayState = {
	controlState: DisplayControlState;
	visibilityState: DisplayVisibilityState;
};

export interface ZellijSurfaceController {
	getDisplayState(): ControllerDisplayState;
	handleInput?(data: string): void;
	render?(width?: number): string[];
	resize?(cols: number, rows: number): void;
	invalidate?(): void;
	backgroundSession?(): void;
	dispose?(): void;
	finish?(result: InteractiveShellResult): Promise<InteractiveShellResult> | InteractiveShellResult;
	setRenderCallback?(callback: () => void): void;
}

type HelperToProviderMessage =
	| { type: "ready" }
	| { type: "resize"; cols: number; rows: number }
	| { type: "input"; data: string };

type ProviderToHelperMessage =
	| { type: "render"; lines: string[] }
	| { type: "close" };

export interface ZellijProviderDeps {
	launchTransport?: (args: {
		controller: ZellijSurfaceController;
		cwd?: string;
		title: string;
	}) => Promise<InteractiveShellResult | void>;
	createInteractiveController?: (args: {
		config: InteractiveShellConfig;
		options: InteractiveShellOptions;
		done: (result: InteractiveShellResult) => void;
	}) => ZellijSurfaceController;
	createReattachController?: (args: {
		config: InteractiveShellConfig;
		session: ReattachDisplaySession;
		done: (result: InteractiveShellResult) => void;
	}) => ZellijSurfaceController;
}

const HEADLESS_THEME: HeadlessTheme = {
	fg: (_color, text) => text,
	bg: (_color, text) => text,
	bold: (text) => text,
};

export function canActivateZellijDisplayProvider(): boolean {
	return Boolean(process.env.ZELLIJ);
}

export function createZellijDisplayProvider(
	config: InteractiveShellConfig,
	deps: ZellijProviderDeps = {},
): DisplayProvider & { canActivate(): boolean } {
	return {
		name: "zellij",
		canActivate: () => canActivateZellijDisplayProvider(),
		openInteractive: (options) => runSurface({
			cwd: options.cwd,
			title: options.name ?? options.command,
			launchTransport: deps.launchTransport,
			controllerFactory: (done) => (deps.createInteractiveController ?? createInteractiveController)({
				config,
				options: {
					...options,
					startReadOnly: options.startReadOnly ?? (options.mode !== "hands-free" && options.mode !== "dispatch"),
				},
				done,
			}),
		}),
		openReattach: (session) => runSurface({
			cwd: undefined,
			title: session.id,
			launchTransport: deps.launchTransport,
			controllerFactory: (done) => (deps.createReattachController ?? createReattachController)({
				config,
				session,
				done,
			}),
		}),
	};
}

async function runSurface(args: {
	cwd?: string;
	title: string;
	launchTransport?: ZellijProviderDeps["launchTransport"];
	controllerFactory: (done: (result: InteractiveShellResult) => void) => ZellijSurfaceController;
}): Promise<InteractiveShellResult> {
	if (!canActivateZellijDisplayProvider()) {
		throw new Error("zellij display provider requires running inside zellij");
	}

	return new Promise(async (resolve, reject) => {
		let settled = false;
		let controller: ZellijSurfaceController | null = null;
		let cleanup: (() => void) | undefined;

		const finish = (result: InteractiveShellResult) => {
			if (settled) return;
			settled = true;
			cleanup?.();
			controller?.dispose?.();
			resolve(result);
		};

		try {
			controller = args.controllerFactory(finish);
			const directResult = await (args.launchTransport ?? launchZellijTransport)({
				controller,
				cwd: args.cwd,
				title: args.title,
			});
			if (directResult) {
				finish(directResult);
				return;
			}
			cleanup = () => {};
		} catch (error) {
			cleanup?.();
			controller?.dispose?.();
			reject(error);
		}
	});
}

async function launchZellijTransport(args: {
	controller: ZellijSurfaceController;
	cwd?: string;
	title: string;
}): Promise<void> {
	const socketDir = mkdtempSync(join(tmpdir(), "pi-zellij-surface-"));
	const socketPath = join(socketDir, "surface.sock");
	let socket: Socket | null = null;
	let closed = false;
	let renderTimeout: ReturnType<typeof setTimeout> | null = null;

	const cleanup = () => {
		if (renderTimeout) {
			clearTimeout(renderTimeout);
			renderTimeout = null;
		}
		closed = true;
		socket?.destroy();
		rmSync(socketDir, { recursive: true, force: true });
	};

	const send = (message: ProviderToHelperMessage) => {
		if (!socket || socket.destroyed || closed) return;
		socket.write(`${JSON.stringify(message)}\n`);
	};

	const scheduleRender = () => {
		if (renderTimeout || closed) return;
		renderTimeout = setTimeout(() => {
			renderTimeout = null;
			if (!args.controller.render) return;
			send({ type: "render", lines: args.controller.render() });
		}, RENDER_DEBOUNCE_MS);
	};

	args.controller.setRenderCallback?.(scheduleRender);

	let readyResolve: (() => void) | null = null;
	const readyPromise = new Promise<void>((resolve) => {
		readyResolve = resolve;
	});

	const server = createServer((connection) => {
		socket = connection;
		readyResolve?.();
		let buffer = "";
		connection.setEncoding("utf8");
		connection.on("data", (chunk) => {
			buffer += chunk;
			let newline = buffer.indexOf("\n");
			while (newline !== -1) {
				const line = buffer.slice(0, newline).trim();
				buffer = buffer.slice(newline + 1);
				if (line.length > 0) {
					const message = JSON.parse(line) as HelperToProviderMessage;
					handleHelperMessage(args.controller, message, scheduleRender);
				}
				newline = buffer.indexOf("\n");
			}
		});
		connection.on("close", () => {
			if (closed) return;
			closed = true;
			args.controller.backgroundSession?.();
			cleanup();
		});
		scheduleRender();
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(socketPath, () => {
			server.off("error", reject);
			resolve();
		});
	});

	try {
		await spawnZellijPane(socketPath, args.cwd, args.title);
		await waitForReady(readyPromise);
	} catch (error) {
		cleanup();
		server.close();
		throw error;
	}

	const originalDispose = args.controller.dispose?.bind(args.controller);
	args.controller.dispose = () => {
		send({ type: "close" });
		cleanup();
		server.close();
		originalDispose?.();
	};

	if (args.controller.render) {
		send({ type: "render", lines: args.controller.render() });
	}
}

function handleHelperMessage(
	controller: ZellijSurfaceController,
	message: HelperToProviderMessage,
	scheduleRender: () => void,
): void {
	switch (message.type) {
		case "ready":
			scheduleRender();
			return;
		case "resize":
			controller.resize?.(message.cols, message.rows);
			scheduleRender();
			return;
		case "input":
			if (controller.handleInput) {
				controller.handleInput(Buffer.from(message.data, "base64").toString("latin1"));
				scheduleRender();
			}
			return;
	}
}

async function waitForReady(readyPromise: Promise<void>): Promise<void> {
	await Promise.race([
		readyPromise,
		new Promise<never>((_, reject) => {
			setTimeout(() => reject(new Error("Timed out waiting for zellij surface helper to connect")), READY_TIMEOUT_MS);
		}),
	]);
}

async function spawnZellijPane(socketPath: string, cwd: string | undefined, title: string): Promise<void> {
	const args = ["action", "new-pane", "--floating", "--close-on-exit", "--name", title];
	if (cwd) {
		args.push("--cwd", cwd);
	}
	args.push("--", process.execPath, HELPER_SCRIPT_PATH, socketPath);

	await new Promise<void>((resolve, reject) => {
		const child = spawn("zellij", args, {
			stdio: ["ignore", "pipe", "pipe"],
			env: process.env,
		});
		let stderr = "";
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString("utf8");
		});
		child.on("error", reject);
		child.on("exit", (code) => {
			if (code === 0) {
				resolve();
				return;
			}
			reject(new Error(stderr.trim() || `zellij action new-pane exited with code ${code}`));
		});
	});
}

function createInteractiveController(args: {
	config: InteractiveShellConfig;
	options: InteractiveShellOptions;
	done: (result: InteractiveShellResult) => void;
}): ZellijSurfaceController {
	let requestRender = () => {};
	const tui = {
		terminal: { columns: 120, rows: 40 },
		requestRender: () => requestRender(),
	};
	const overlay = new InteractiveShellOverlay(tui as any, HEADLESS_THEME as any, {
		...args.options,
		startReadOnly: args.options.startReadOnly ?? (args.options.mode !== "hands-free" && args.options.mode !== "dispatch"),
		onUnfocus: undefined,
	}, args.config, args.done);
	overlay.focused = true;

	return {
		getDisplayState: () => overlay.getDisplayState(),
		handleInput: (data) => overlay.handleInput(data),
		render: () => overlay.render(tui.terminal.columns),
		resize: (cols, rows) => {
			tui.terminal.columns = cols;
			tui.terminal.rows = rows;
			overlay.invalidate();
			requestRender();
		},
		invalidate: () => overlay.invalidate(),
		backgroundSession: () => overlay.backgroundSession(),
		dispose: () => overlay.dispose(),
		setRenderCallback: (callback: () => void) => {
			requestRender = callback;
		},
	} as ZellijSurfaceController;
}

function createReattachController(args: {
	config: InteractiveShellConfig;
	session: ReattachDisplaySession;
	done: (result: InteractiveShellResult) => void;
}): ZellijSurfaceController {
	let requestRender = () => {};
	const tui = {
		terminal: { columns: 120, rows: 40 },
		requestRender: () => requestRender(),
	};
	const overlay = new InteractiveShellOverlay(tui as any, HEADLESS_THEME as any, {
		command: args.session.command,
		reason: args.session.reason,
		existingSession: args.session.session,
		sessionId: args.session.id,
		startReadOnly: true,
		onUnfocus: undefined,
	}, args.config, args.done);
	overlay.focused = true;

	return {
		getDisplayState: () => overlay.getDisplayState(),
		handleInput: (data) => overlay.handleInput(data),
		render: () => overlay.render(tui.terminal.columns),
		resize: (cols, rows) => {
			tui.terminal.columns = cols;
			tui.terminal.rows = rows;
			overlay.invalidate();
			requestRender();
		},
		invalidate: () => overlay.invalidate(),
		backgroundSession: () => overlay.backgroundSession(),
		dispose: () => overlay.dispose(),
		setRenderCallback: (callback: () => void) => {
			requestRender = callback;
		},
	} as ZellijSurfaceController;
}
