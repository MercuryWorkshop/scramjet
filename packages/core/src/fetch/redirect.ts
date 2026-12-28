import { BareResponse } from "@mercuryworkshop/proxy-transports";

export function isRedirect(response: BareResponse) {
	switch (response.status) {
		case 301:
		case 302:
		case 303:
		case 307:
		case 308:
			return true;
		default:
			return false;
	}
}
