import { describe, expect, it } from "vitest";
import { isRedirect } from "../../src/fetch/redirect";

function statusResponse(status: number) {
	return { status } as Parameters<typeof isRedirect>[0];
}

describe("isRedirect", () => {
	it("only treats the HTTP redirect statuses as redirects", () => {
		for (const status of [301, 302, 303, 307, 308]) {
			expect(isRedirect(statusResponse(status)), `status ${status}`).toBe(true);
		}

		// A 304 response is a cache validation result, not a redirect, and does
		// not have a Location header to follow.
		for (const status of [200, 204, 300, 304, 305, 306, 400, 404]) {
			expect(isRedirect(statusResponse(status)), `status ${status}`).toBe(
				false,
			);
		}
	});
});
