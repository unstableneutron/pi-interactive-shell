import { beforeEach, describe, expect, it, vi } from "vitest";

async function loadModule(options: {
	zigHasNative: boolean;
	zigSpawn?: ReturnType<typeof vi.fn>;
	nodeSpawn?: ReturnType<typeof vi.fn>;
}) {
	vi.resetModules();

	const zigSpawn = options.zigSpawn ?? vi.fn(() => ({
		pid: 200,
		onData: vi.fn(() => ({ dispose() {} })),
		onExit: vi.fn(() => ({ dispose() {} })),
		write: vi.fn(),
		resize: vi.fn(),
		kill: vi.fn(),
	}));
	const nodeSpawn = options.nodeSpawn ?? vi.fn(() => ({
		pid: 100,
		onData: vi.fn(() => ({ dispose() {} })),
		onExit: vi.fn(() => ({ dispose() {} })),
		write: vi.fn(),
		resize: vi.fn(),
		kill: vi.fn(),
	}));
	const ensureSpawnHelperExec = vi.fn();

	vi.doMock("zigpty", () => ({
		hasNative: options.zigHasNative,
		spawn: zigSpawn,
	}));
	vi.doMock("node-pty", () => ({
		spawn: nodeSpawn,
	}));
	vi.doMock("../spawn-helper.js", () => ({
		ensureSpawnHelperExec,
	}));

	const mod = await import("../pty-backend.js");
	return { ...mod, zigSpawn, nodeSpawn, ensureSpawnHelperExec };
}

describe("pty backend selection", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it("prefers zigpty in auto mode when native bindings are available", async () => {
		const { createPtyProcess, zigSpawn, nodeSpawn } = await loadModule({ zigHasNative: true });
		createPtyProcess({
			provider: "auto",
			file: "/bin/sh",
			args: ["-c", "echo hi"],
			cols: 80,
			rows: 24,
			cwd: "/tmp/project",
			env: { TERM: "xterm-256color" },
		});

		expect(zigSpawn).toHaveBeenCalledTimes(1);
		expect(nodeSpawn).not.toHaveBeenCalled();
	});

	it("falls back to node-pty in auto mode when zigpty native bindings are unavailable", async () => {
		const { createPtyProcess, nodeSpawn, ensureSpawnHelperExec } = await loadModule({ zigHasNative: false });
		createPtyProcess({
			provider: "auto",
			file: "/bin/sh",
			args: ["-c", "echo hi"],
			cols: 80,
			rows: 24,
			cwd: "/tmp/project",
			env: { TERM: "xterm-256color" },
		});

		expect(ensureSpawnHelperExec).toHaveBeenCalledTimes(1);
		expect(nodeSpawn).toHaveBeenCalledTimes(1);
	});

	it("uses node-pty when explicitly requested even if zigpty native bindings are available", async () => {
		const { createPtyProcess, zigSpawn, nodeSpawn, ensureSpawnHelperExec } = await loadModule({ zigHasNative: true });
		createPtyProcess({
			provider: "node-pty",
			file: "/bin/sh",
			args: ["-c", "echo hi"],
			cols: 80,
			rows: 24,
			cwd: "/tmp/project",
			env: { TERM: "xterm-256color" },
		});

		expect(ensureSpawnHelperExec).toHaveBeenCalledTimes(1);
		expect(nodeSpawn).toHaveBeenCalledTimes(1);
		expect(zigSpawn).not.toHaveBeenCalled();
	});

	it("rejects explicit zigpty mode when only the pipe fallback is available", async () => {
		const { createPtyProcess } = await loadModule({ zigHasNative: false });
		expect(() =>
			createPtyProcess({
				provider: "zigpty",
				file: "/bin/sh",
				args: ["-c", "echo hi"],
				cols: 80,
				rows: 24,
				cwd: "/tmp/project",
				env: { TERM: "xterm-256color" },
			}),
		).toThrow("zigpty native PTY is unavailable");
	});
});
