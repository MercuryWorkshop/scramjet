import { serverTest } from "../../testcommon.ts";

// Scramjet takes a frame of its own bundle once, and tells by it which frames
// to leave out of a page's stack. It has to have it before the first statement
// of the page's code. In a worker that means when the client is created: the
// bundle, the client and the script all run without a microtask in between.

// an interceptor converts its argument, so `toString` runs on top of
// scramjet's own frames
const ownFrames = `(() => {
	let stack;
	new Request({ toString() { stack = new Error().stack; return "/x"; } });
	return stack.split("\\n").filter((line) => /scramjet|controller/.test(line)).join();
})()`;

const page = (name: string, body: string) =>
	serverTest({
		name: `own-frame-first-statement-${name}`,
		start: async (server) => {
			server.on("request", (req, res) => {
				const worker = req.url!.startsWith("/worker.js");
				res.writeHead(200, {
					"Content-Type": worker ? "text/javascript" : "text/html",
				});
				res.end(
					worker
						? `const own = ${ownFrames}; postMessage(own);`
						: `<!doctype html><script>${body}</script>`
				);
			});
		},
	});

const inWorker = (type: string) =>
	page(
		`${type}-worker`,
		`runTest(async () => {
	const own = await new Promise((resolve, reject) => {
		const worker = new Worker("/worker.js", { type: "${type}" });
		worker.onmessage = (e) => resolve(e.data);
		worker.onerror = (e) => reject(new Error(e.message));
	});
	assertConsistent("own frames", own);
}, true);`
	);

export default [
	inWorker("classic"),
	inWorker("module"),
	page(
		"document",
		`const own = ${ownFrames};
runTest(async () => { assertConsistent("own frames", own); }, true);`
	),
];
