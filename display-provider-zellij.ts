import { createServer, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { StringDecoder } from "node:string_decoder";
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
	getSessionStatus?(): string;
	isProcessExited?(): boolean;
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

export class ZellijTransportLaunchError extends Error {
	constructor(message: string, cause?: unknown) {
		super(message);
		this.name = "ZellijTransportLaunchError";
		if (cause !== undefined) {
			(this as Error & { cause?: unknown }).cause = cause;
		}
	}
}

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

type ZellijTransportSession = {
	attach(factory: () => ZellijSurfaceController): ZellijSurfaceController;
	close(): void;
};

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
		let transport: ZellijTransportSession | null = null;

		const finish = (result: InteractiveShellResult) => {
			if (settled) return;
			settled = true;
			transport?.close();
			controller?.dispose?.();
			resolve(result);
		};

		try {
			if (args.launchTransport) {
				controller = args.controllerFactory(finish);
				const directResult = await args.launchTransport({
					controller,
					cwd: args.cwd,
					title: args.title,
				});
				if (directResult) {
					finish(directResult);
				}
				return;
			}

			try {
				transport = await openZellijTransportSession({ cwd: args.cwd, title: args.title });
			} catch (error) {
				reject(new ZellijTransportLaunchError("Failed to launch zellij surface", error));
				return;
			}
			controller = transport.attach(() => args.controllerFactory(finish));
		} catch (error) {
			transport?.close();
			controller?.dispose?.();
			reject(error);
		}
	});
}

async function openZellijTransportSession(args: {
	cwd?: string;
	title: string;
}): Promise<ZellijTransportSession> {
	const socketDir = mkdtempSync(join(tmpdir(), "pi-zellij-surface-"));
	const socketPath = join(socketDir, "surface.sock");
	let socket: Socket | null = null;
	let closed = false;
	let renderTimeout: ReturnType<typeof setTimeout> | null = null;
	let controller: ZellijSurfaceController | null = null;
	let readyResolve: (() => void) | null = null;
	let readyReject: ((error: Error) => void) | null = null;
	const pendingMessages: HelperToProviderMessage[] = [];
	const inputDecoder = new StringDecoder("utf8");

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
		if (renderTimeout || closed || !controller) return;
		renderTimeout = setTimeout(() => {
			renderTimeout = null;
			if (!controller?.render) return;
			send({ type: "render", lines: controller.render() });
		}, RENDER_DEBOUNCE_MS);
	};

	const handleMessage = (message: HelperToProviderMessage) => {
		if (message.type === "ready") {
			readyResolve?.();
		}
		if (!controller) {
			pendingMessages.push(message);
			return;
		}
		handleHelperMessage(controller, message, scheduleRender, inputDecoder);
	};

	const readyPromise = new Promise<void>((resolve, reject) => {
		readyResolve = resolve;
		readyReject = reject;
	});

	const server = createServer((connection) => {
		socket = connection;
		let buffer = "";
		connection.setEncoding("utf8");
		connection.on("data", (chunk) => {
			buffer += chunk;
			let newline = buffer.indexOf("\n");
			while (newline !== -1) {
				const line = buffer.slice(0, newline).trim();
				buffer = buffer.slice(newline + 1);
				if (line.length > 0) {
					handleMessage(JSON.parse(line) as HelperToProviderMessage);
				}
				newline = buffer.indexOf("\n");
			}
		});
		connection.on("close", () => {
			if (closed) return;
			closed = true;
			if (controller) {
				const remainingInput = inputDecoder.end();
				if (remainingInput.length > 0) {
					controller.handleInput?.(remainingInput);
				}
			}
			if (!controller) {
				readyReject?.(new Error("zellij surface helper disconnected before the surface controller was attached"));
			} else {
				const status = controller.getSessionStatus?.();
				if (status === "exited" || status === "killed" || controller.isProcessExited?.()) {
					controller.handleInput?.("\n");
				} else {
					controller.backgroundSession?.();
				}
			}
			cleanup();
			server.close();
		});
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

	return {
		attach(factory) {
			if (closed) {
				throw new ZellijTransportLaunchError("zellij surface helper closed before the controller could attach");
			}
			controller = factory();
			controller.setRenderCallback?.(scheduleRender);
			for (const message of pendingMessages.splice(0)) {
				handleHelperMessage(controller, message, scheduleRender, inputDecoder);
			}
			if (controller.render) {
				send({ type: "render", lines: controller.render() });
			}
			return controller;
		},
		close() {
			if (!closed) {
				send({ type: "close" });
				cleanup();
			}
			server.close();
		},
	};
}

function handleHelperMessage(
	controller: ZellijSurfaceController,
	message: HelperToProviderMessage,
	scheduleRender: () => void,
	inputDecoder: StringDecoder,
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
				controller.handleInput(inputDecoder.write(Buffer.from(message.data, "base64")));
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
		getSessionStatus: () => overlay.getSessionStatus(),
		isProcessExited: () => overlay.isProcessExited(),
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
		name: args.session.name,
		reason: args.session.reason,
		startedAt: args.session.startedAt,
		existingSession: args.session.session,
		sessionId: args.session.id,
		startReadOnly: true,
		onUnfocus: undefined,
	}, args.config, args.done);
	overlay.focused = true;

	return {
		getDisplayState: () => overlay.getDisplayState(),
		getSessionStatus: () => overlay.getSessionStatus(),
		isProcessExited: () => overlay.isProcessExited(),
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
