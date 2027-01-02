import { ScramjetHeaders } from "@/shared";
import { isHtmlMimeType, parseMimeType } from "@/shared/mime";

/**
 * Whether every browser saves what comes with this Content-Disposition. An
 * unknown type is saved by Chromium and Firefox, and shown by Safari.
 */
function isAttachment(disposition: string): boolean {
	return /^[\t ]*attachment[\t ]*(;|$)/i.test(disposition);
}

/** A `filename` or `filename*` with anything in it, readable or not. */
const FILE_NAME = /filename\*?\s*=\s*("[^"]|[^\s";])/i;

/**
 * Have a document's headers name the file it would be saved as. Without a name
 * the browser takes the last part of the URL, and the proxy's has the whole
 * address of the site's in it.
 *
 * Only where the browser would take the last part of the site's URL as it
 * stands. Elsewhere it picks an extension by the type, which it doesn't do for a
 * name from a header: `/get.php?id=5` would be saved as get.php and not get.zip.
 */
export function nameFile(headers: ScramjetHeaders, url: URL) {
	const disposition = headers.get("content-disposition") || "inline";
	const type = headers.get("content-type") ?? "";
	// a page that a browser may show, and not save
	if (isHtmlMimeType(type) && !isAttachment(disposition)) return;
	if (FILE_NAME.test(disposition)) return;

	// Chromium ends the name at a `;`, and strips dots from both ends
	const name = url.pathname.split("/").pop()!.split(";")[0];
	const hasExtension = /[^.]\..*[^.]/.test(name);
	// "some bytes", for which there is no extension. The second is S3's default
	const isUntyped = /^(application|binary)\/octet-stream$/.test(
		parseMimeType(type)?.essence ?? ""
	);
	const keepsName = isUntyped || (hasExtension && !url.search);
	if (!name || !keepsName) return;

	// it is percent-encoded already, except for what only a URL may hold as it is
	const value = name.replace(
		/[^\w!#$%&+.^`|~-]/g,
		(c) => "%" + c.charCodeAt(0).toString(16)
	);
	headers.set(
		"content-disposition",
		`${disposition.split(";")[0]}; filename*=UTF-8''${value}`
	);
}
