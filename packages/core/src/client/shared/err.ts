import { ScramjetClient } from "@client/index";
import {
	Object_getOwnPropertyDescriptor,
	Reflect_apply,
	Symbol_iterator,
	Array_includes,
} from "@/shared/snapshot";

export const enabled = (client: ScramjetClient) =>
	client.config.debug.interceptHiddenErrors;
export function argdbg(arg, recurse = []) {
	switch (typeof arg) {
		case "string":
			break;
		case "object":
			if (
				arg &&
				arg[Symbol_iterator] &&
				typeof arg[Symbol_iterator] === "function"
			)
				for (const prop in arg) {
					// make sure it's not a getter
					const desc = Object_getOwnPropertyDescriptor(arg, prop);
					if (desc && desc.get) continue;

					const ar = arg[prop];
					if (Array_includes(recurse, ar)) continue;
					recurse[recurse.length] = ar;
					argdbg(ar, recurse);
				}
			break;
	}
}

export default function (client: ScramjetClient, self: GlobalThis) {
	// taken once, before page code can replace it
	// eslint-disable-next-line scramjet-core/no-globals
	const warn = console.warn;
	self.$scramerr = function scramerr(e) {
		warn("CAUGHT ERROR", e);
	};

	self.$scramdbg = function scramdbg(args, t) {
		if (args && typeof args === "object" && args.length > 0) argdbg(args);
		argdbg(t);

		return t;
	};

	client.Proxy("Promise.prototype.catch", {
		apply(ctx) {
			if (ctx.args[0])
				ctx.args[0] = new Proxy(ctx.args[0], {
					apply(target, that, args) {
						// console.warn("CAUGHT PROMISE REJECTION", args);
						return Reflect_apply(target, that, args);
					},
				});
		},
	});
}
