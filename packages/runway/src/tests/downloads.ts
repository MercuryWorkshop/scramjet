import http from "http";
import { readFileSync } from "node:fs";
import { listen, playwrightTest } from "../testcommon.ts";

type SiteFile = {
	/** where the link goes: the file, or a redirect to it */
	path: string;
	headers: Record<string, string>;
	savedAs: string | RegExp;
};

const BYTES = Buffer.from("PK\x03\x04 caf\xe9", "latin1");
const ZIP = { "Content-Type": "application/zip" };
const UNTYPED = { "Content-Type": "application/octet-stream" };
const ATTACHMENT = { "Content-Disposition": "attachment" };

/** Clicks a link to each file, and compares what is saved with what the site sent. */
function downloadTest(name: string, files: SiteFile[], bytes = BYTES) {
	return playwrightTest({
		name: `download-${name}`,
		timeoutMs: 60000,
		fn: async ({ page, frame, navigate }) => {
			const server = http.createServer((req, res) => {
				const file = files[parseInt(req.url!.slice(1))];
				if (!file) {
					res.writeHead(200, { "Content-Type": "text/html" });
					res.end(
						files.map((f, i) => `<a href="/${i}${f.path}">${i}</a>`).join(" ")
					);
				} else if (req.url!.includes("/to/")) {
					res.writeHead(302, { Location: req.url!.replace("/to/", "/") });
					res.end();
				} else {
					res.writeHead(200, file.headers);
					res.end(bytes);
				}
			});
			try {
				await navigate(`http://localhost:${await listen(server)}/`);
				const wrong: string[] = [];
				for (const [i, file] of files.entries()) {
					const saving = page.waitForEvent("download", { timeout: 5000 });
					await frame.getByText(String(i), { exact: true }).click();
					const download = await saving;
					const savedAs = download.suggestedFilename();
					const isRight =
						typeof file.savedAs === "string"
							? savedAs === file.savedAs
							: file.savedAs.test(savedAs);
					if (!isRight) wrong.push(`${file.path}: ${savedAs}`);
					const saved = readFileSync(await download.path());
					if (!saved.equals(bytes)) {
						wrong.push(`${file.path}: ${saved.length} other bytes`);
					}
				}
				if (wrong.length) throw new Error(wrong.join("\n"));
			} finally {
				server.closeAllConnections();
				server.close();
			}
		},
	});
}

export default [
	downloadTest("names", [
		{ path: "/plain.zip", headers: ZIP, savedAs: "plain.zip" },
		{
			path: "/sent.zip",
			headers: { ...ZIP, ...ATTACHMENT },
			savedAs: "sent.zip",
		},
		{
			path: "/empty.zip",
			headers: { ...ZIP, "Content-Disposition": 'attachment; filename=""' },
			savedAs: "empty.zip",
		},
		{
			path: "/unclosed.zip",
			headers: { ...ZIP, "Content-Disposition": 'attachment; filename="' },
			savedAs: "unclosed.zip",
		},
		{ path: "/to/last.zip", headers: ZIP, savedAs: "last.zip" },
		{
			path: "/it's,%20%E6%97%A5.zip;v=2",
			headers: ZIP,
			savedAs: "it's, 日.zip",
		},
		{ path: "/a%2Fb%5Cc.zip", headers: ZIP, savedAs: "a_b_c.zip" },
		{ path: "/signed.zip?token=a", headers: UNTYPED, savedAs: "signed.zip" },
		// a name from us would keep the browser from picking the extension
		{ path: "/get.php?id=5", headers: ZIP, savedAs: /_get\.zip$/ },
		{ path: "/export", headers: ZIP, savedAs: /^http_.*\.zip$/ },
		{
			path: "/x.zip",
			headers: {
				...ZIP,
				"Content-Disposition": "attachment; filename=own.zip",
			},
			savedAs: "own.zip",
		},
		{
			path: "/y.zip",
			headers: { ...ZIP, "Content-Disposition": 'inline; filename="in.zip"' },
			savedAs: "in.zip",
		},
	]),
];
