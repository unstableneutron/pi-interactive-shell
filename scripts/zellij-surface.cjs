#!/usr/bin/env node
const net = require("node:net");

const socketPath = process.argv[2];
if (!socketPath) {
	console.error("Usage: zellij-surface.cjs <socket-path>");
	process.exit(1);
}

const stdin = process.stdin;
const stdout = process.stdout;

let buffer = "";
let closing = false;

function send(message) {
	if (socket.destroyed || closing) return;
	socket.write(`${JSON.stringify(message)}\n`);
}

function restoreStdin() {
	if (stdin.isTTY) {
		stdin.setRawMode(false);
	}
	stdin.pause();
}

function shutdown(code = 0) {
	if (closing) return;
	closing = true;
	restoreStdin();
	socket.end();
	process.exit(code);
}

const socket = net.createConnection(socketPath, () => {
	send({ type: "ready" });
	send({ type: "resize", cols: stdout.columns || 120, rows: stdout.rows || 40 });
	if (stdin.isTTY) {
		stdin.setRawMode(true);
	}
	stdin.resume();
});

stdin.on("data", (chunk) => {
	send({ type: "input", data: chunk.toString("base64") });
});

stdout.on("resize", () => {
	send({ type: "resize", cols: stdout.columns || 120, rows: stdout.rows || 40 });
});

socket.setEncoding("utf8");
socket.on("data", (chunk) => {
	buffer += chunk;
	let newline = buffer.indexOf("\n");
	while (newline !== -1) {
		const line = buffer.slice(0, newline).trim();
		buffer = buffer.slice(newline + 1);
		if (line.length > 0) {
			const message = JSON.parse(line);
			handleMessage(message);
		}
		newline = buffer.indexOf("\n");
	}
});

socket.on("error", (error) => {
	console.error(`zellij surface socket error: ${error.message}`);
	shutdown(1);
});

socket.on("close", () => {
	shutdown(0);
});

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

function handleMessage(message) {
	switch (message.type) {
		case "render": {
			const lines = Array.isArray(message.lines) ? message.lines : [];
			stdout.write("\x1b[2J\x1b[H");
			stdout.write(lines.join("\n"));
			if (lines.length > 0) {
				stdout.write("\n");
			}
			return;
		}
		case "close":
			shutdown(0);
			return;
		default:
			return;
	}
}
