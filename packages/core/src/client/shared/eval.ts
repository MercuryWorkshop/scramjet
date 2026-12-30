import { ScramjetClient } from "@client/index";
import { Object_defineProperty } from "@/shared/snapshot";
import { isTrustedScript, trustedEvalString } from "@client/trustedtypes";
import { assertEvalAllowed } from "@client/csp";
import { globals } from "@/shared/globals";

export default function (client: ScramjetClient, self: Self) {
	// used for proxying *direct eval*
	// eval("...") -> eval($scramjet$rewrite("..."))
	Object_defineProperty(self, globals.rewritefn, {
		value: function (js: any) {
			// if eval is called on anything other than a string, we should just return it unchanged
			// the one exception is TrustedScript, which can just be stringified and rewritten
			if (typeof js !== "string" && !isTrustedScript(client, js)) return js;
			js = trustedEvalString(client, js);
			assertEvalAllowed(client);

			return client.rewriteEvaluated(js, "(direct eval proxy)");
		},
		writable: false,
		configurable: false,
	});
}

export function createIndirectEval(client: ScramjetClient) {
	const indirection = client.global.eval;
	const proxy = new Proxy(client.global.eval, {
		apply(_target, _thisArg, args) {
			let js = args[0];
			// > If the argument of eval() is not a string, eval() returns the argument unchanged
			// the one exception is TrustedScript, which can just be stringified and rewritten
			if (typeof js !== "string" && !isTrustedScript(client, js)) return js;
			js = trustedEvalString(client, js);
			assertEvalAllowed(client);

			return indirection(client.rewriteEvaluated(js, "(indirect eval proxy)"));
		},
	});
	client.box.unproxy.set(proxy, client.global.eval);

	return proxy;
}
