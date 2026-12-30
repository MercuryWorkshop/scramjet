import {
	BareRequestInit,
	BareResponse,
	RawHeaders,
} from "@mercuryworkshop/proxy-transports";
import {
	BodyType,
	CookieSyncEntry,
	ScramjetFetchHandler,
	ScramjetFetchParsed,
	ScramjetFetchRequest,
	ScramjetFetchResponse,
} from ".";
import {
	rewriteUrl,
	splitFragment,
	unrewriteBlob,
	unrewriteUrl,
} from "@rewriters/url";
import {
	QP,
	type QueryParamKey,
	parseQueryParams,
	parseRequest,
} from "./parse";
import { isHtmlMimeType, ScramjetHeaders } from "@/shared";
import {
	HTML_REWRITTEN_HEADER,
	isDocument,
	isDocumentDestination,
	isRedirect,
	normalizeContentType,
} from "./util";
import { rewriteBody } from "./body";
import { Tap } from "@/Tap";
import {
	computeFetchSite,
	determineReferrer,
	resolveFetchInitiatorUrl,
	rewriteRequestHeaders,
	attachCarriedHeaders,
	PERMISSIONS_POLICY,
	rewriteResponseHeaders,
	worstFetchSite,
	registrableDomain,
} from "./headers";
import { Object_keys, _URL, URL_revokeObjectURL } from "@/shared/snapshot";
import {
	acceptClientHints,
	hintsReachable,
	isTopLevelNavigation,
	needsCriticalRestart,
	readyClientHints,
} from "./clienthints";

export async function doHandleFetch(
	handler: ScramjetFetchHandler,
	request: ScramjetFetchRequest
): Promise<ScramjetFetchResponse> {
	const parsed = parseRequest(request, handler);
	parsed.referrer = determineReferrer(handler, request, parsed);

	if (isBlobOrDataUrl(parsed.url)) {
		return handleBlobOrDataUrlFetch(handler, request, parsed);
	}

	const interceptCtx: typeof handler.hooks.fetch.intercept.context = {
		request,
		parsed,
	};
	const interceptProps: typeof handler.hooks.fetch.intercept.props = {};
	await Tap.dispatch(
		handler.hooks.fetch.intercept,
		interceptCtx,
		interceptProps
	);
	if (interceptProps.response) {
		return interceptProps.response;
	}

	if (parsed.hadExtraParams && isDocument(parsed)) {
		// the same navigation over again, with the form's fields folded into the
		// URL. its parameters are the ones it came with, not ones worked out
		// from this document, which is only the destination; and the browser
		// follows it with the referrer it sent here, which this hop has already
		// made sense of and the next could not - the fields took the place of
		// whatever the page stamped on the form's URL
		const location = new _URL(
			rewriteUrl(parsed.url, handler.context, parsed.meta)
		);
		location.search = "";
		const { params } = parseQueryParams(request.rawUrl.searchParams);
		for (const key of Object_keys(params) as QueryParamKey[]) {
			location.searchParams.set(QP[key], params[key]!);
		}
		location.searchParams.set(QP.referrerSource, parsed.referrer ?? "");

		if (location.href !== request.rawUrl.href) {
			const responseHeaders = new ScramjetHeaders();
			responseHeaders.set("location", location.href);
			return {
				body: "",
				headers: responseHeaders,
				status: 307,
				statusText: "Temporary Redirect",
			};
		}
	}

	// Before the headers are composed, not after: a hint that is not resolved
	// yet is a hint that silently does not get sent, on whichever request
	// happens to be first -- which on a challenge page is the one that decides
	// what the rest of the journey looks like.
	await readyClientHints();
	let newheaders = rewriteRequestHeaders(request, handler, parsed);

	let responseBody: BodyType = null;
	let response = await doNetworkFetch(handler, request, parsed, newheaders);

	// Only a top-level navigation's `Accept-CH` is kept, and only one fetched
	// with GET or HEAD is restarted over `Critical-CH` - Chrome restarts
	// nothing else, and a body could not be sent again anyway: its stream has
	// been read. Once, and only once: the server is saying it cannot act on
	// the request it was given, so the response is dropped and the request
	// reissued with the hints it named. A Cloudflare managed challenge answers
	// its first navigation this way.
	if (isTopLevelNavigation(parsed) && hintsReachable(parsed.url)) {
		const first = ScramjetHeaders.fromRawHeaders(response.rawHeaders);
		acceptClientHints(parsed.url, first);
		if (
			(request.method === "GET" || request.method === "HEAD") &&
			needsCriticalRestart(first, newheaders)
		) {
			// what the dropped response set is sent with its retry
			await handleCookies(handler, request, parsed, response.rawHeaders);
			newheaders = rewriteRequestHeaders(request, handler, parsed);
			response = await doNetworkFetch(handler, request, parsed, newheaders);
			acceptClientHints(
				parsed.url,
				ScramjetHeaders.fromRawHeaders(response.rawHeaders)
			);
		}
	}

	// set-cookie needs to take the raw headers. after this, we can flatten the headers into a ScramjetHeaders object
	await handleCookies(handler, request, parsed, response.rawHeaders);

	const responseHeaders = await rewriteResponseHeaders(
		handler,
		request,
		parsed,
		response.rawHeaders
	);

	if (isRedirect(response)) {
		const location = new _URL(responseHeaders.get("location")!);

		// the initiator never changes through a redirect chain, and is handed on
		// as `$io` for the hops where the browser no longer says who it was
		const initiatorOriginUrl = resolveFetchInitiatorUrl(
			request,
			parsed,
			handler
		);

		// Cross-site redirect poisoning (SameSite): if this hop was cross-site, or a
		// previous hop already was, propagate the flag so the final destination
		// enforces cross-site SameSite restrictions.
		const crossSiteRedirect =
			parsed.crossSiteRedirect ||
			(!!initiatorOriginUrl &&
				registrableDomain(initiatorOriginUrl.hostname) !==
					registrableDomain(parsed.url.hostname));

		// Sec-Fetch-Site chain state: combine the worst classification seen so
		// far with the relation between the initiator and *this* hop's URL.
		// Once "cross-site" appears, it sticks for the rest of the chain.
		let propagatedFetchSite: "same-site" | "cross-site" | undefined;
		if (initiatorOriginUrl) {
			const hopSite = computeFetchSite(initiatorOriginUrl, parsed.url);
			const propagated = parsed.fetchSiteState
				? worstFetchSite(parsed.fetchSiteState, hopSite)
				: hopSite;
			if (propagated !== "same-origin" && propagated !== "none") {
				propagatedFetchSite = propagated;
			}
		}

		// the browser follows the redirect with the whole referrer, since in the
		// proxy's URL space it has not left the origin. hand on the one this hop
		// actually sent, which is all the next hop may start from
		location.searchParams.set(QP.referrerSource, parsed.referrer ?? "");
		if (isDocument(parsed)) {
			location.searchParams.set(
				QP.referrerPolicy,
				parsed.initialReferrerPolicy ?? request.rawReferrerPolicy ?? ""
			);
		}
		if (crossSiteRedirect) location.searchParams.set(QP.crossSiteRedirect, "1");

		if (propagatedFetchSite)
			location.searchParams.set(QP.fetchSite, propagatedFetchSite);
		if (initiatorOriginUrl)
			location.searchParams.set(QP.initiatorOrigin, initiatorOriginUrl.origin);
		if (parsed.isModule) location.searchParams.set(QP.isModule, "module");
		// a frame is still a frame after its redirect
		if (parsed.isIframe) location.searchParams.set(QP.isIframe, "1");

		responseHeaders.set("location", location.href);
	}

	if (response.body && !isRedirect(response)) {
		const htmlRewritten =
			isDocumentDestination(parsed.destination) &&
			isHtmlMimeType(response.headers.get("content-type") ?? "");
		responseBody = await rewriteBody(handler, request, parsed, response);

		// After rewriting HTML, the body is a JS string which will be encoded as
		// UTF-8 by the Response constructor. Normalize the Content-Type charset so
		// the browser doesn't try to decode UTF-8 bytes with the original encoding.
		normalizeContentType(parsed, responseHeaders);
		if (htmlRewritten) {
			responseHeaders.set(HTML_REWRITTEN_HEADER, "1");
		}
	}

	const respcontext: typeof handler.hooks.fetch.response.context = {
		request,
		parsed,
	};
	const respprops: typeof handler.hooks.fetch.response.props = {
		response: {
			body: responseBody,
			headers: responseHeaders,
			status: response.status,
			statusText: response.statusText,
		},
	};

	await Tap.dispatch(handler.hooks.fetch.response, respcontext, respprops);

	return respprops.response;
}

export async function doNetworkFetch(
	handler: ScramjetFetchHandler,
	request: ScramjetFetchRequest,
	parsed: ScramjetFetchParsed,
	newheaders: ScramjetHeaders
): Promise<BareResponse> {
	const init = {
		body: request.body,
		headers: newheaders.toRawHeaders(),
		method: request.method,
		redirect: "manual",
	} as BareRequestInit;

	const reqcontext: typeof handler.hooks.fetch.request.context = {
		client: handler.client,
		request,
		parsed,
	};
	const reqprops: typeof handler.hooks.fetch.request.props = {
		init,
		url: parsed.url,
	};
	await Tap.dispatch(handler.hooks.fetch.request, reqcontext, reqprops);
	let earlyResponse: BareResponse;
	let dropHeadBody = false;

	if (reqprops.earlyResponse) {
		const resp = reqprops.earlyResponse;
		if ("rawHeaders" in resp) {
			// it's a bare response
			earlyResponse = resp;
		} else {
			// it's a native response, convert it
			earlyResponse = BareResponse.fromNativeResponse(resp);
		}
	} else if (request.method.toUpperCase() === "HEAD") {
		dropHeadBody = true;
		earlyResponse = await handler.client.fetch(reqprops.url, {
			...reqprops.init,
			method: "GET",
		});
	} else {
		earlyResponse = await handler.client.fetch(reqprops.url, reqprops.init);
	}

	if (dropHeadBody && earlyResponse.body) {
		try {
			await earlyResponse.body.cancel();
		} catch {}
		const empty = new BareResponse(null, {
			status: earlyResponse.status,
			statusText: earlyResponse.statusText,
			headers: earlyResponse.headers,
		});
		empty.url = earlyResponse.url;
		empty.rawHeaders = earlyResponse.rawHeaders;
		empty.redirected = earlyResponse.redirected;
		earlyResponse = empty;
	}

	const prerespcontext: typeof handler.hooks.fetch.preresponse.context = {
		request,
		parsed,
	};

	const prerespprops: typeof handler.hooks.fetch.preresponse.props = {
		response: earlyResponse,
	};

	await Tap.dispatch(
		handler.hooks.fetch.preresponse,
		prerespcontext,
		prerespprops
	);

	return prerespprops.response;
}

function isBlobOrDataUrl(url: _URL): boolean {
	return url.protocol === "blob:" || url.protocol === "data:";
}

async function handleBlobOrDataUrlFetch(
	handler: ScramjetFetchHandler,
	request: ScramjetFetchRequest,
	parsed: ScramjetFetchParsed
): Promise<ScramjetFetchResponse> {
	let [dataUrl] = splitFragment(unrewriteUrl(request.rawUrl, handler.context));
	let response: BareResponse;

	if (dataUrl.startsWith("blob:")) {
		dataUrl = unrewriteBlob(dataUrl, handler.context, parsed.meta);
		response = BareResponse.fromNativeResponse(
			await handler.fetchBlobUrl(dataUrl)
		);
	} else {
		response = BareResponse.fromNativeResponse(
			await handler.fetchDataUrl(dataUrl)
		);
	}

	let body: BodyType = null;
	const htmlRewritten =
		!!response.body &&
		isDocumentDestination(parsed.destination) &&
		isHtmlMimeType(response.headers.get("content-type") ?? "");
	if (response.body) {
		body = await rewriteBody(
			handler,
			request,
			parsed,
			response as BareResponse
		);
	}
	const headers = ScramjetHeaders.fromRawHeaders(response.rawHeaders);
	headers.delete(HTML_REWRITTEN_HEADER);
	// carried before the normalisation and the isolation headers below, so the
	// page reads back what the blob or data URL actually declared
	attachCarriedHeaders(headers, response.rawHeaders);

	// blob urls actually *can* set charsets, so we need to normalize them if it goes down the html path
	normalizeContentType(parsed, headers);
	if (htmlRewritten) {
		headers.set(HTML_REWRITTEN_HEADER, "1");
	}
	if (isDocument(parsed)) headers.set("permissions-policy", PERMISSIONS_POLICY);

	if (handler.crossOriginIsolated) {
		headers.set("Cross-Origin-Opener-Policy", "same-origin");
		headers.set("Cross-Origin-Embedder-Policy", "require-corp");
	}

	if (parsed.isFakeDataURL) URL_revokeObjectURL(dataUrl);

	return {
		body,
		status: response.status,
		statusText: response.statusText,
		headers: headers,
	};
}

async function handleCookies(
	handler: ScramjetFetchHandler,
	request: ScramjetFetchRequest,
	parsed: ScramjetFetchParsed,
	rawHeaders: RawHeaders
) {
	const cookies: CookieSyncEntry[] = [];

	for (const [key, value] of rawHeaders) {
		if (key.toLowerCase() !== "set-cookie") continue;

		handler.context.cookieJar.setCookies(value, parsed.url);
		cookies.push({
			url: parsed.url,
			cookie: value,
		});
	}

	if (cookies.length === 0) {
		return;
	}

	await handler.sendSetCookie(cookies, {
		destination: parsed.destination,
	});
}
