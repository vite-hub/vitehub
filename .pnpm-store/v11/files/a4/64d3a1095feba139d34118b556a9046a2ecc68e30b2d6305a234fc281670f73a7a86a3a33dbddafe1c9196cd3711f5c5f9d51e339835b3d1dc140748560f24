import { inspect, styleText as styleText$1 } from "node:util";
// src/utils/style-text.ts
/**
* Cross-platform styleText utility that works in both Node.js and browser environments
* In Node.js, it uses the native `styleText` from `node:util`
* In browser, it provides empty styling functions for compatibility
*/
function styleText(...args) {
	{
		const [format, text, options] = args;
		if (Array.isArray(format)) return format.reduceRight((styled, item) => styleText$1(item, styled, options), text);
		return styleText$1(format, text, options);
	}
}
// src/cli/logger.ts
/**
* Console logger
*/
const logger = process.env.ROLLDOWN_TEST ? createTestingLogger() : createLogger();
function createLogger() {
	const stdout = process.stdout;
	const stderr = process.stderr;
	return {
		log: (message) => console.log(format(message, stdout)),
		success: (message) => console.log(`${paint("green", "✔", stdout)} ${format(message, stdout)}`),
		warn: (message) => console.warn(`\n${paint(["bgYellow", "black"], " WARN ", stderr)} ${format(message, stderr)}\n`),
		error: (message) => console.error(`\n${paint(["bgRed", "black"], " ERROR ", stderr)} ${format(message, stderr)}\n`)
	};
}
function paint(style, text, stream) {
	return styleText(style, text, { stream });
}
function format(message, stream) {
	return (isError(message) ? formatError(message, stream) : toText(message)).replace(/`([^`\n]+)`/g, (code, inner) => {
		const colored = paint("cyan", inner, stream);
		return colored === inner ? code : colored;
	});
}
function isError(value) {
	return typeof value?.stack === "string";
}
function toText(value) {
	if (typeof value === "string") return value;
	return inspect(value);
}
function formatError(error, stream) {
	const parts = [];
	const seen = /* @__PURE__ */ new Set();
	let current = error;
	while (current && !seen.has(current)) {
		seen.add(current);
		const { message, cause } = current;
		const level = parts.length;
		const prefix = level > 0 ? `${"  ".repeat(level)}[cause]: ` : "";
		const indent = "  ".repeat(level + 1);
		let part = `${prefix}${toText(message ?? current)}\n`;
		for (const frame of stackFrames(current)) part += `\n${indent}  ${formatFrame(frame.trim(), stream)}`;
		parts.push(part);
		current = cause;
	}
	return parts.join("\n\n");
}
function stackFrames(error) {
	const { stack } = error;
	if (typeof stack !== "string") return [];
	const header = Error.prototype.toString.call(error);
	if (stack === header) return [];
	return (stack.startsWith(`${header}\n`) ? stack.slice(header.length + 1) : stack).split("\n");
}
function formatFrame(frame, stream) {
	return frame.replace(/^at +/, (at) => paint("gray", at, stream)).replace(/\((.+)\)/, (_, location) => `(${paint("cyan", location, stream)})`);
}
function createTestingLogger() {
	const ret = Object.create(null);
	for (const type of [
		"log",
		"success",
		"warn",
		"error"
	]) ret[type] = (...args) => console.log(...args);
	return ret;
}
export { styleText as n, logger as t };
