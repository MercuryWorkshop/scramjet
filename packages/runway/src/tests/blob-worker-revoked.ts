import { basicTest } from "../testcommon.ts";

// Natively a worker's blob URL is resolved when the constructor runs, so a page
// may revoke it right after, and many do. Under scramjet the script is fetched
// later, through the service worker, so the worker has to keep its own hold on
// the blob.

const ran = `
	const got = await new Promise((res) => {
		w.onmessage = (e) => res(e.data);
		w.onerror = () => res("error event");
		setTimeout(() => res("timed out"), 5000);
	});
	assertEqual(got, "ran", "the worker ran from its revoked blob URL");
`;

// A worker that starts a worker of its own and revokes its URL at once, so the
// revoke runs on the worker's thread while the page keeps the main thread busy
// for a second and a half, longer than the delay client/shared/blob.ts puts
// on the revoke: the script is fetched after the URL is gone.
const starter = `
	onmessage = () => {
		const u = URL.createObjectURL(
			new Blob(["postMessage('ran')"], { type: "text/javascript" })
		);
		const w = new Worker(u);
		URL.revokeObjectURL(u);
		w.onmessage = (e) => postMessage(e.data);
		w.onerror = () => postMessage("error event");
	};
`;

export default [
	basicTest({
		name: "blob-worker-revoked-right-after",
		js: `
			const u = URL.createObjectURL(
				new Blob(["postMessage('ran')"], { type: "text/javascript" })
			);
			const w = new Worker(u);
			URL.revokeObjectURL(u);
			${ran}
		`,
	}),
	basicTest({
		name: "blob-worker-revoked-while-main-thread-busy",
		js: `
			const w = new Worker(
				URL.createObjectURL(
					new Blob([${JSON.stringify(starter)}], { type: "text/javascript" })
				)
			);
			// let the starter load before the main thread gets busy
			await new Promise((res) => setTimeout(res, 500));
			w.postMessage("go");
			const end = Date.now() + 1500;
			while (Date.now() < end);
			${ran}
		`,
	}),
];
